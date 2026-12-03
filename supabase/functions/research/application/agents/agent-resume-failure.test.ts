import { beforeAll, describe, expect, it } from "vitest";
import { RESEARCH_STAGES } from "../../domain/lifecycle.ts";
import { canonicalizeUrl } from "../../domain/url-canonicalizer.ts";
import {
  analysisFixtures,
  extractedContents,
  indicatorObservations,
  searchResults,
} from "../../testing/agent-fixtures.ts";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryAgentRunRepository } from "../../testing/in-memory-agent-run-repository.ts";
import { InMemoryCheckpointStore } from "../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../testing/in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "../../testing/in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "../../testing/in-memory-findings-store.ts";
import { InMemoryJobRepository } from "../../testing/in-memory-job-repository.ts";
import { makeTestHarness } from "../../testing/test-harness.ts";
import { makeHandlerRegistry } from "../handler-registry.ts";
import type { PoolSource, ResearchPool } from "../ports/research-pool.ts";
import type { SearchResult } from "../ports/search-provider.ts";
import type { StageContext, StageServices } from "../ports/stage-handler.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import { ProviderError } from "../provider-error.ts";
import { makeRunStageJob } from "../use-cases/run-stage-job.ts";
import { makeAgentHandlers } from "./agent-handlers.ts";
import type { AgentSettings } from "./agent-settings.ts";

// Feature: evidence-and-opportunities, Property 12: A resumed stage repeats no completed
// operation and never completes a failed stage
// **Validates: Requirements 3.4, 3.5, 3.7, 3.8, 21.10, 28.8**

const STAGES = RESEARCH_STAGES as readonly ResearchStage[];

const settings: AgentSettings = {
  painPointsMax: 7,
  competitorsPerPainPointMax: 4,
  opportunitiesPerPainPointMax: 3,
  evidenceExcerptMaxChars: 600,
  agentTimeMarginMs: 1000,
  resultsPageSizeMax: 50,
  stageMaxAttempts: 3,
  workerBudgetMs: 600_000,
  providerTimeoutsMs: { llm: 1000, search: 1000, extraction: 1000, economicData: 1000 },
  llmMaxInputChars: 20_000,
};

const scopeLimits = {
  maxSources: 40,
  maxQueries: 24,
  maxExtractions: 20,
  maxAnalyses: 16,
  maxConcurrency: 3,
};

const configuration = {
  audience: "Freelance designers",
  region: "Mexico",
  languages: ["en"],
} as const;

type OperationKind = "search" | "extraction" | "analysis" | "economicData";
const USAGE_KEY = { search: "queries", extraction: "extractions", analysis: "analyses" } as const;

interface Operation {
  readonly stage: ResearchStage;
  readonly kind: OperationKind;
  readonly key: string;
}

/** Thrown by the doubles to simulate a worker that dies after a step has completed. */
class SimulatedCrash extends Error {
  constructor() {
    super("simulated crash");
    this.name = "SimulatedCrash";
  }
}

type Interrupt =
  | { readonly type: "operation"; readonly kind: "search" | "extraction" | "analysis" }
  | { readonly type: "commit"; readonly afterCommit: number }
  | { readonly type: "provider-failure" };

const UNIT_COMMIT = /^(persist|applyAuditBatch)/;

const analysisByPromptVersion = new Map<string, unknown>(
  Object.values(analysisFixtures).map((fixture) => [fixture.promptVersion, fixture.valid]),
);

const extractedByUrl = new Map(Object.values(extractedContents).map((c) => [c.url, c]));

/** Pool backed by the evidence tables, so Pool_Source ids are the ids the evidence store resolves. */
class DataBackedPool implements ResearchPool {
  readonly #sources = new Map<string, PoolSource>();
  constructor(
    private readonly data: InMemoryEvidenceData,
    private readonly sessionId: string,
  ) {}
  addSource(_sessionId: string, input: Omit<PoolSource, "id">) {
    const existing = this.#sources.get(input.canonicalUrl);
    if (existing !== undefined) return Promise.resolve({ source: existing, isNew: false });
    const id = this.data.seedSource(this.sessionId, {
      sourceType: input.sourceType,
      url: input.originalUrl,
      canonicalUrl: input.canonicalUrl,
    });
    const source: PoolSource = { ...input, id };
    this.#sources.set(input.canonicalUrl, source);
    return Promise.resolve({ source, isNew: true });
  }
  getByCanonicalUrl(_sessionId: string, canonicalUrl: string) {
    return Promise.resolve(this.#sources.get(canonicalUrl) ?? null);
  }
  listSources() {
    return Promise.resolve([...this.#sources.values()]);
  }
  attachContent(
    _sessionId: string,
    canonicalUrl: string,
    content: { text: string; contentHash: string; truncated: boolean },
  ) {
    const current = this.#sources.get(canonicalUrl);
    if (current !== undefined && current.extractedContent === null) {
      this.#sources.set(canonicalUrl, {
        ...current,
        extractedContent: content.text,
        contentHash: content.contentHash,
        contentTruncated: content.truncated,
      });
    }
    return Promise.resolve();
  }
}

/** The state that outlives one handler execution: tables, pool, and the log of provider calls. */
function makeWorld(sessionId?: string) {
  const state = {
    stage: "audience_research" as ResearchStage,
    onCommit: null as ((operation: string) => void) | null,
    commits: new Map<ResearchStage, number>(),
  };
  const data = new InMemoryEvidenceData({
    before: () => {},
    after: (operation) => {
      if (!UNIT_COMMIT.test(operation)) return;
      state.commits.set(state.stage, (state.commits.get(state.stage) ?? 0) + 1);
      state.onCommit?.(operation);
    },
  });
  const id = data.createSession(sessionId);
  const checkpoints = new InMemoryCheckpointStore(data);
  const findings = new InMemoryFindingsStore(data);
  const evidence = new InMemoryEvidenceStore(data);
  const runs = new InMemoryAgentRunRecorder(data);
  const pool = new DataBackedPool(data, id);
  const operations: Operation[] = [];
  return { id, state, data, checkpoints, findings, evidence, runs, pool, operations };
}
type World = ReturnType<typeof makeWorld>;

/**
 * The handle of a source depends on which sources a stage sent, so the scripted model points each
 * evidence item at the part that carries its excerpt, as a real model reading the request would.
 */
function retargetHandles(value: unknown, parts: readonly string[]): unknown {
  if (Array.isArray(value)) return value.map((entry) => retargetHandles(entry, parts));
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const copy: Record<string, unknown> = Object.fromEntries(
    Object.entries(record).map(([key, entry]) => [key, retargetHandles(entry, parts)]),
  );
  if (typeof record.handle === "string" && typeof record.excerpt === "string") {
    for (const part of parts) {
      const label = /^\[(S\d+) (?:text|snippet)\] /.exec(part);
      if (label !== null && part.includes(record.excerpt)) copy.handle = label[1];
    }
  }
  return copy;
}

function resultsFor(sourceType: string): readonly SearchResult[] {
  return sourceType === "reviews" ? searchResults.reviews : searchResults.community;
}

interface Probe {
  /** Called when an operation has completed; may throw to simulate a crash. */
  done(kind: OperationKind): void;
  /** Called before a provider call; may throw a provider failure. */
  start(kind: OperationKind): void;
}

function servicesFor(world: World, stage: ResearchStage, probe: Probe): StageServices {
  const record = (kind: OperationKind, key: string) => {
    world.operations.push({ stage, kind, key });
    probe.done(kind);
  };
  return {
    search: {
      async search(request) {
        probe.start("search");
        const results = [...resultsFor(request.sourceType)].slice(0, request.maxResults);
        for (const result of results) {
          const canonical = canonicalizeUrl(result.url);
          if (!canonical.ok) continue;
          await world.pool.addSource(world.id, {
            canonicalUrl: canonical.url,
            originalUrl: result.url,
            sourceType: result.sourceType,
            origin: "search",
            provider: "tavily",
            discoveredByStage: stage,
            discoveryQuery: request.query,
            reusedFromCache: false,
            extractedContent: null,
            contentHash: null,
            contentTruncated: false,
          });
        }
        record("search", `${request.sourceType}|${request.query}`);
        return results;
      },
    },
    extraction: {
      async extract(request) {
        probe.start("extraction");
        const content = extractedByUrl.get(request.url);
        if (content === undefined) {
          throw new ProviderError({
            code: "CONTENT_BLOCKED",
            provider: "tavily",
            operation: "extract",
          });
        }
        const canonical = canonicalizeUrl(request.url);
        if (canonical.ok) {
          await world.pool.attachContent(world.id, canonical.url, {
            text: content.text,
            contentHash: content.contentHash,
            truncated: content.truncated,
          });
        }
        record("extraction", request.url);
        return content;
      },
    },
    analyze: ((request, descriptor) => {
      probe.start("analysis");
      const fixture = analysisByPromptVersion.get(descriptor.promptVersion);
      if (fixture === undefined) throw new Error(`no fixture for ${descriptor.promptVersion}`);
      const value = request.outputSchema.parse(retargetHandles(fixture, request.untrustedContent));
      record("analysis", descriptor.promptVersion);
      return Promise.resolve({ value, model: "test-model" });
    }) as StageServices["analyze"],
    economicData: {
      async getIndicator(request) {
        probe.start("economicData");
        const rows = [...indicatorObservations.complete];
        for (const row of rows) {
          const canonical = canonicalizeUrl(row.sourceUrl);
          if (!canonical.ok) continue;
          await world.pool.addSource(world.id, {
            canonicalUrl: canonical.url,
            originalUrl: row.sourceUrl,
            sourceType: "official_statistics",
            origin: "economic_data",
            provider: "world_bank",
            discoveredByStage: stage,
            discoveryQuery: request.indicatorCode,
            reusedFromCache: false,
            extractedContent: null,
            contentHash: null,
            contentTruncated: false,
          });
        }
        record("economicData", request.indicatorCode);
        return rows;
      },
    },
    researchPool: world.pool,
    concurrencyLimiter: { run: (fn) => fn() },
    progress: { reportCountersChanged: () => Promise.resolve() },
  };
}

function probeFor(interrupt: Interrupt | undefined): Probe {
  let crashed = false;
  return {
    start(kind) {
      // The failure hits the analysis: stages tolerate a blocked page or an unavailable
      // statistic, but a failed analysis must fail the stage.
      if (interrupt?.type === "provider-failure" && kind === "analysis" && !crashed) {
        crashed = true;
        throw new ProviderError({
          code: "AUTHENTICATION_FAILED",
          provider: "gemini",
          operation: "generate",
        });
      }
    },
    done(kind) {
      if (interrupt?.type !== "operation" || crashed || kind !== interrupt.kind) return;
      crashed = true;
      throw new SimulatedCrash();
    },
  };
}

function handlerDeps(world: World) {
  return {
    settings,
    checkpoints: world.checkpoints,
    findings: world.findings,
    evidence: world.evidence,
    runs: world.runs,
    clock: new FixedClock(),
  };
}

function makeContext(world: World, stage: ResearchStage, attempt: number, interrupt?: Interrupt) {
  const probe = probeFor(interrupt);
  const context: StageContext = {
    sessionId: world.id,
    configuration: { ...configuration, languages: [...configuration.languages] },
    scopeLimits,
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt,
    services: servicesFor(world, stage, probe),
  };
  return context;
}

async function execute(
  world: World,
  stage: ResearchStage,
  attempt: number,
  interrupt?: Interrupt,
): Promise<string> {
  const handler = makeAgentHandlers(handlerDeps(world)).find((h) => h.stage === stage);
  if (handler === undefined) throw new Error(`no handler for ${stage}`);
  world.state.stage = stage;
  let seenCommits = 0;
  world.state.onCommit =
    interrupt?.type === "commit"
      ? () => {
          seenCommits += 1;
          if (seenCommits === interrupt.afterCommit) throw new SimulatedCrash();
        }
      : null;
  world.runs.start(world.id, stage);
  try {
    return await handler.execute(makeContext(world, stage, attempt, interrupt));
  } finally {
    world.state.onCommit = null;
  }
}

const IGNORED_KEYS = /(^id$|Id$|Ids$|^seq$|^left$|^right$|At$|^sessionId$)/;

function strip(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(strip);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([key]) => !IGNORED_KEYS.test(key))
        .map(([key, entry]) => [key, strip(entry)]),
    );
  }
  return value;
}

/** Content of every result table with generated identifiers removed, ready for equality checks. */
function project(world: World): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [name, table] of Object.entries(world.data.tables)) {
    // Limitation counts are tallied in memory and lost with a crashed attempt, so they are not
    // part of the row comparison.
    if (name === "runs" || name === "checkpoints" || name === "limitations") continue;
    out[name] = [...(table as Map<string, unknown>).values()]
      .map((row) => JSON.stringify(strip(row)))
      .sort();
  }
  return out;
}

interface Baseline {
  readonly after: Record<ResearchStage, Record<string, string[]>>;
  readonly operations: Record<ResearchStage, Operation[]>;
  readonly commits: Record<ResearchStage, number>;
  readonly used: Record<ResearchStage, Record<string, number>>;
  readonly final: Record<string, string[]>;
}

async function runBaseline(): Promise<Baseline> {
  const world = makeWorld();
  const after = {} as Baseline["after"];
  const operations = {} as Baseline["operations"];
  const commits = {} as Baseline["commits"];
  const used = {} as Baseline["used"];
  for (const stage of STAGES) {
    const before = world.operations.length;
    expect(await execute(world, stage, 1)).toBe("completed");
    after[stage] = project(world);
    operations[stage] = world.operations.slice(before);
    commits[stage] = world.state.commits.get(stage) ?? 0;
    used[stage] = {
      ...(world.data.tables.checkpoints.get(`${world.id}|${stage}`)?.checkpoint.used ?? {}),
    };
  }
  return { after, operations, commits, used, final: project(world) };
}

const countKind = (operations: readonly Operation[], kind: OperationKind) =>
  operations.filter((operation) => operation.kind === kind).length;

let baseline: Baseline;
beforeAll(async () => {
  baseline = await runBaseline();
});

/** The table each stage must fill, so a scenario cannot pass by persisting nothing. */
const STAGE_OUTPUT: Readonly<Record<ResearchStage, string>> = {
  audience_research: "audiences",
  pain_discovery: "painPoints",
  pain_validation: "painPointClaims",
  market_research: "competitors",
  market_gap_analysis: "marketGaps",
  opportunity_generation: "opportunities",
  opportunity_evaluation: "scores",
  evidence_audit: "audits",
};

describe("uninterrupted run (reference for the resume scenarios)", () => {
  it.each(STAGES.map((stage) => [stage] as const))("%s persists its output", (stage) => {
    const table = baseline.after[stage][STAGE_OUTPUT[stage]];
    expect(table?.length ?? 0).toBeGreaterThan(0);
    expect(baseline.operations[stage].length).toBeGreaterThan(0);
  });
});

const OPERATION_INTERRUPTS = ["search", "extraction", "analysis"] as const;

describe("Property 12: a resumed stage repeats no completed operation", () => {
  for (const stage of STAGES) {
    describe(stage, () => {
      for (const kind of OPERATION_INTERRUPTS) {
        it(`resumes after a crash that follows the first ${kind}`, async (context) => {
          if (countKind(baseline.operations[stage], kind) === 0) {
            // The stage makes no call of this kind, so there is nothing to interrupt.
            context.skip();
          }
          await assertResume(stage, { type: "operation", kind });
        });
      }

      it("resumes after a crash that follows the first committed unit", async () => {
        await assertResume(stage, { type: "commit", afterCommit: 1 });
      });

      it("resumes after a crash that follows the last committed unit", async () => {
        const last = baseline.commits[stage];
        expect(last).toBeGreaterThan(0);
        await assertResume(stage, { type: "commit", afterCommit: last });
      });
    });
  }
});

async function assertResume(
  stage: ResearchStage,
  interrupt: Exclude<Interrupt, { type: "provider-failure" }>,
): Promise<void> {
  const world = makeWorld();
  const index = STAGES.indexOf(stage);
  for (const earlier of STAGES.slice(0, index)) {
    expect(await execute(world, earlier, 1)).toBe("completed");
  }

  await expect(execute(world, stage, 1, interrupt)).rejects.toBeInstanceOf(SimulatedCrash);

  // A crashed stage is never completed.
  expect(world.checkpoints.isComplete(world.id, stage)).toBe(false);
  const checkpoint = await world.checkpoints.load(world.id, stage);
  const used: Record<string, number> = { ...(checkpoint?.used ?? {}) };
  const operationsAfterCrash = world.operations.length;

  expect(await execute(world, stage, 2)).toBe("completed");
  const resumed = world.operations.slice(operationsAfterCrash);

  // Nothing the checkpoint already counts is done again.
  for (const kind of OPERATION_INTERRUPTS) {
    const allowed = Math.max(
      0,
      countKind(baseline.operations[stage], kind) - (used[USAGE_KEY[kind]] ?? 0),
    );
    expect(countKind(resumed, kind)).toBeLessThanOrEqual(allowed);
  }
  // `completed` came only after every output was persisted: the rows equal an uninterrupted run.
  expect(world.checkpoints.isComplete(world.id, stage)).toBe(true);
  expect(project(world)).toEqual(baseline.after[stage]);

  // The later stages build on the resumed rows and reach the same final state.
  for (const later of STAGES.slice(index + 1)) {
    expect(await execute(world, later, 1)).toBe("completed");
  }
  expect(project(world)).toEqual(baseline.final);
}

describe("a repeated execution of a completed stage", () => {
  it.each(STAGES.map((stage) => [stage] as const))(
    "%s makes no provider call and adds no row",
    async (stage) => {
      const world = makeWorld();
      for (const each of STAGES.slice(0, STAGES.indexOf(stage) + 1)) {
        await execute(world, each, 1);
      }
      const before = project(world);
      const callsBefore = world.operations.length;
      expect(await execute(world, stage, 2)).toBe("completed");
      expect(world.operations.length).toBe(callsBefore);
      expect(project(world)).toEqual(before);
    },
  );
});

describe("a provider failure never completes a stage", () => {
  const settingsForJob = {
    scopeLimits,
    job: {
      leaseSeconds: 60,
      workerBudgetMs: 50_000,
      maxAttempts: 3,
      retryBaseDelaySeconds: 10,
      retryMaxDelaySeconds: 100,
      workerBatchSize: 3,
      sessionStallTimeoutSeconds: 600,
      recoverySweepBatchSize: 50,
    },
  };

  it.each(STAGES.map((stage) => [stage] as const))(
    "fails the session at %s and never completes it",
    async (stage) => {
      const harness = makeTestHarness();
      const session = await harness.seedSession({
        status: stage,
        configuration: { ...configuration, languages: [...configuration.languages] },
      });
      const world = makeWorld(session.id);
      for (const earlier of STAGES.slice(0, STAGES.indexOf(stage))) {
        expect(await execute(world, earlier, 1)).toBe("completed");
      }
      // Pool sources are written by the search facade as calls return, not by the handler.
      const withoutPool = (rows: Record<string, string[]>) => ({ ...rows, sources: [] });
      const earlierRows = withoutPool(project(world));

      const jobs = new InMemoryJobRepository();
      jobs.seedJob({
        id: "job-1",
        researchSessionId: session.id,
        stage,
        messageId: "7",
        state: "queued",
        attempts: 0,
        maxAttempts: settingsForJob.job.maxAttempts,
        leaseOwner: null,
        leaseExpiresAt: null,
        finishedAt: null,
        failureCode: null,
      });
      const claim = await jobs.claimJob({
        sessionId: session.id,
        stage,
        leaseOwner: "worker-a",
        leaseSeconds: 60,
        maxAttempts: settingsForJob.job.maxAttempts,
        now: harness.clock.now(),
      });
      if (!claim.applied) throw new Error("claim not applied");

      world.state.stage = stage;
      const run = makeRunStageJob({
        sessionRepo: harness.repo,
        jobs,
        agentRuns: new InMemoryAgentRunRepository(),
        handlers: makeHandlerRegistry(makeAgentHandlers(handlerDeps(world))),
        servicesFactory: (_sessionId, requested) =>
          servicesFor(world, requested, probeFor({ type: "provider-failure" })),
        advance: harness.advanceResearchSession,
        fail: harness.failResearchSession,
        clock: harness.clock,
        settings: settingsForJob,
      });

      const result = await run({
        jobId: "job-1",
        sessionId: session.id,
        stage,
        messageId: "7",
        leaseOwner: "worker-a",
        attempt: claim.job.attempts,
        abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
      });

      expect(result).toBe("failed");
      const stored = await harness.repo.findById(session.id);
      expect(stored?.status).toBe("failed");
      expect(stored?.status).not.toBe("completed");
      expect((await jobs.findById("job-1"))?.state).toBe("failed");
      expect(world.checkpoints.isComplete(world.id, stage)).toBe(false);
      // The failed stage persisted nothing and earlier committed rows are intact.
      expect(withoutPool(project(world))).toEqual(earlierRows);
    },
  );
});
