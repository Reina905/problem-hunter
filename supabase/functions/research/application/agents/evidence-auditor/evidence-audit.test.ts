import { describe, expect, it } from "vitest";
import { analysisFixtures, INSTRUCTION_LIKE_TEXT } from "../../../testing/agent-fixtures.ts";
import type { ResearchConfiguration } from "../../../domain/configuration.ts";
import { FixedClock } from "../../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEvidenceData } from "../../../testing/in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "../../../testing/in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "../../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../../testing/in-memory-llm-provider.ts";
import type { PoolSource } from "../../ports/research-pool.ts";
import type { StageContext } from "../../ports/stage-handler.ts";
import { ProviderError } from "../../provider-error.ts";
import type { AgentSettings } from "../agent-settings.ts";
import type { StageCheckpoint } from "../shared/checkpoint-schemas.ts";
import { makeEvidenceAuditHandler } from "./evidence-audit.ts";
import { CLAIM_JUDGMENTS_PROMPT_VERSION } from "./prompts.ts";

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
interface DigestRuntime {
  readonly crypto: {
    readonly subtle: { digest(algorithm: "SHA-256", data: Uint8Array): Promise<ArrayBuffer> };
  };
  readonly TextEncoder: new () => { encode(text: string): Uint8Array };
}
async function sha(text: string): Promise<string> {
  const runtime = globalThis as unknown as DigestRuntime;
  const digest = await runtime.crypto.subtle.digest(
    "SHA-256",
    new runtime.TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
const CONTENT_A = "Freelancers report that clients pay invoices six weeks late on average.";
const CONTENT_B = "Many agencies confirm that invoices are paid six weeks late by clients.";
const CONTENT_C = "A blog states that clients always pay on the day the invoice is sent.";

function judgments(items: { claim: string; evidence: string; judgment: string }[]) {
  return { schemaVersion: 1, insufficientEvidence: false, judgments: items };
}

async function setup() {
  const data = new InMemoryEvidenceData();
  const evidence = new InMemoryEvidenceStore(data);
  const findings = new InMemoryFindingsStore(data);
  const checkpoints = new InMemoryCheckpointStore(data);
  const runs = new InMemoryAgentRunRecorder(data);
  const sessionId = data.createSession();
  runs.start(sessionId, "evidence_audit");
  const llm = new InMemoryLLMProvider();
  const pool = new Map<string, PoolSource>();
  const extractCalls: string[] = [];
  const extractFailures = new Map<string, ProviderError>();

  const addSource = async (name: string, content: string | null, hash: string | null = null) => {
    const resolvedHash = hash ?? (content === null ? null : await sha(content));
    const url = `https://${name}.example.com/post`;
    const id = data.seedSource(sessionId, {
      sourceType: "community",
      url,
      canonicalUrl: url,
      extractedContent: content,
      contentHash: resolvedHash,
    });
    pool.set(url, {
      id,
      canonicalUrl: url,
      originalUrl: url,
      sourceType: "community",
      origin: "search",
      provider: "tavily",
      discoveredByStage: "pain_discovery",
      discoveryQuery: null,
      reusedFromCache: false,
      extractedContent: content,
      contentHash: resolvedHash,
      contentTruncated: false,
    });
    return { id, url };
  };

  const addClaim = (
    statement: string,
    sources: { id: string; excerpt: string }[],
    claimType: "fact" | "interpretation" = "fact",
    minIndependentSources = 1,
    excerptOrigin: "extracted_content" | "search_snippet" = "extracted_content",
  ) => {
    const evidenceIds = data.upsertEvidenceRows(
      sessionId,
      sources.map((source) => ({
        sourceId: source.id,
        excerpt: source.excerpt,
        excerptOrigin,
        evidenceClass: "direct" as const,
      })),
    );
    data.upsertClaimRows(sessionId, [{ statement, claimType, minIndependentSources, evidenceIds }]);
  };

  const configuration: ResearchConfiguration = {
    audience: "Freelance designers",
    region: "Mexico",
    languages: ["en"],
  };
  const context = (attempt = 1): StageContext => ({
    sessionId,
    configuration,
    scopeLimits,
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt,
    services: {
      search: { search: () => Promise.reject(new Error("unused")) },
      extraction: {
        extract: async (request) => {
          extractCalls.push(request.url);
          const failure = extractFailures.get(request.url);
          if (failure !== undefined) throw failure;
          const source = pool.get(request.url);
          const text = source?.extractedContent ?? "";
          return {
            url: request.url,
            host: "example.com",
            text,
            contentHash: await sha(text),
            truncated: false,
            provider: "tavily" as const,
            extractedAt: "2025-01-01T00:00:00.000Z",
          };
        },
      },
      analyze: (request) => llm.generate(request),
      economicData: { getIndicator: () => Promise.resolve([]) },
      researchPool: {
        getByCanonicalUrl: (_session, url) => Promise.resolve(pool.get(url) ?? null),
        listSources: () => Promise.resolve([...pool.values()]),
      },
      concurrencyLimiter: { run: (fn) => fn() },
      progress: { reportCountersChanged: () => Promise.resolve() },
    },
  });
  const run = (attempt = 1) =>
    makeEvidenceAuditHandler(
      { checkpoints, findings, evidence, runs, clock: new FixedClock() },
      settings,
    ).execute(context(attempt));
  const blocked = (url: string) =>
    extractFailures.set(
      url,
      new ProviderError({ code: "CONTENT_BLOCKED", provider: "tavily", operation: "extract" }),
    );
  const failed = (url: string) =>
    extractFailures.set(
      url,
      new ProviderError({ code: "TIMEOUT", provider: "tavily", operation: "extract" }),
    );
  /** Changes only what a re-extraction returns, so stored content can differ from the live page. */
  const setPoolContent = (url: string, content: string) => {
    const source = pool.get(url);
    if (source !== undefined) pool.set(url, { ...source, extractedContent: content });
  };
  const statusOf = (statement: string) =>
    [...data.tables.claims.values()].find((claim) => claim.statement === statement)?.auditStatus;
  return {
    data,
    llm,
    sessionId,
    extractCalls,
    addSource,
    addClaim,
    run,
    blocked,
    failed,
    statusOf,
    setPoolContent,
    checkpoints,
  };
}

describe("evidence audit, claims phase", () => {
  it("verifies a fact backed by two independent sources and marks duplicates", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A);
    const b = await s.addSource("b", CONTENT_B);
    const copy = await s.addSource("copy", CONTENT_A);
    s.addClaim(
      "Clients pay invoices six weeks late.",
      [
        { id: a.id, excerpt: "clients pay invoices six weeks late" },
        { id: b.id, excerpt: "invoices are paid six weeks late" },
        { id: copy.id, excerpt: "clients pay invoices six weeks late on average" },
      ],
      "fact",
      2,
    );
    s.addClaim(
      "Clients may adopt reminders.",
      [{ id: a.id, excerpt: "clients pay invoices six weeks late" }],
      "interpretation",
    );
    s.llm.script(
      judgments([
        // Claims are ordered by dedupe key: K01 is the reminders claim, K02 the invoice claim.
        { claim: "K01", evidence: "E01", judgment: "entails" },
        { claim: "K02", evidence: "E01", judgment: "entails" },
        { claim: "K02", evidence: "E02", judgment: "entails" },
        { claim: "K02", evidence: "E03", judgment: "entails" },
      ]),
    );
    await expect(s.run()).resolves.toBe("completed");
    expect(s.statusOf("Clients pay invoices six weeks late.")).toBe("verified");
    // Only a fact reaches `verified`.
    expect(s.statusOf("Clients may adopt reminders.")).toBe("partially_supported");
    const sources = s.data.tables.sources;
    expect(sources.get(a.id)?.accessibility).toBe("accessible");
    expect(sources.get(copy.id)?.duplicateOfSourceId).toBe(a.id);
    expect(sources.get(a.id)?.duplicateOfSourceId).toBeNull();
    expect(s.extractCalls).toEqual([]);
  });

  it("drops a fabricated excerpt, so the claim is unsupported", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A);
    s.addClaim("Clients pay on time.", [{ id: a.id, excerpt: "clients always pay on time" }]);
    await expect(s.run()).resolves.toBe("completed");
    expect(s.statusOf("Clients pay on time.")).toBe("unsupported");
    expect(s.llm.calls).toHaveLength(0);
  });

  it("marks a claim contradicted by a verifying excerpt", async () => {
    const s = await setup();
    const c = await s.addSource("c", CONTENT_C);
    s.addClaim("Clients pay invoices late.", [
      { id: c.id, excerpt: "clients always pay on the day the invoice is sent" },
    ]);
    s.llm.script(judgments([{ claim: "K01", evidence: "E01", judgment: "contradicts" }]));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.statusOf("Clients pay invoices late.")).toBe("contradicted");
  });

  it("re-extracts content whose hash does not match and never trusts the altered text", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A, "0".repeat(64));
    s.addClaim("Clients pay invoices six weeks late.", [
      { id: a.id, excerpt: "clients pay invoices six weeks late" },
    ]);
    s.llm.script(judgments([{ claim: "K01", evidence: "E01", judgment: "entails" }]));
    await expect(s.run()).resolves.toBe("completed");
    // The re-extraction returns content with a valid hash, so the source is accessible.
    expect(s.extractCalls).toHaveLength(1);
    expect(s.data.tables.sources.get(a.id)?.accessibility).toBe("accessible");
    expect(s.statusOf("Clients pay invoices six weeks late.")).toBe("verified");
  });

  it("records inaccessible on CONTENT_BLOCKED and leaves unchecked on another error", async () => {
    const s = await setup();
    const blocked = await s.addSource("blocked", null);
    const flaky = await s.addSource("flaky", null);
    s.blocked(blocked.url);
    s.failed(flaky.url);
    s.addClaim("Blocked statement.", [{ id: blocked.id, excerpt: "anything" }]);
    s.addClaim("Flaky statement.", [{ id: flaky.id, excerpt: "anything" }]);
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.sources.get(blocked.id)?.accessibility).toBe("inaccessible");
    expect(s.data.tables.sources.get(flaky.id)?.accessibility).toBe("unchecked");
    // Without content the excerpt cannot be verified, so neither claim reaches verified.
    expect(s.statusOf("Blocked statement.")).toBe("needs_review");
    expect(s.statusOf("Flaky statement.")).toBe("needs_review");
  });

  it("sets unjudged claims to needs_review and records audit_incomplete when analyses run out", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A);
    s.addClaim("Clients pay invoices six weeks late.", [
      { id: a.id, excerpt: "clients pay invoices six weeks late" },
    ]);
    // The evidence_audit allotment holds 2 analyses at the reference limits; none are left.
    const tight = { ...scopeLimits, maxAnalyses: 0 };
    const handler = makeEvidenceAuditHandler(
      {
        checkpoints: new InMemoryCheckpointStore(s.data),
        findings: new InMemoryFindingsStore(s.data),
        evidence: new InMemoryEvidenceStore(s.data),
        runs: new InMemoryAgentRunRecorder(s.data),
        clock: new FixedClock(),
      },
      settings,
    );
    const base = {
      sessionId: s.sessionId,
      configuration: {
        audience: "x",
        region: "Mexico",
        languages: ["en"],
      } as ResearchConfiguration,
      scopeLimits: tight,
      abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
      attempt: 1,
      services: {
        extraction: { extract: () => Promise.reject(new Error("unused")) },
        analyze: () => Promise.reject(new Error("must not analyze")),
        researchPool: {
          getByCanonicalUrl: (_session: string, url: string) =>
            Promise.resolve(
              url === a.url
                ? ({
                    id: a.id,
                    canonicalUrl: a.url,
                    originalUrl: a.url,
                  } as PoolSource)
                : null,
            ),
          listSources: () => Promise.resolve([]),
        },
        concurrencyLimiter: { run: <T>(fn: () => Promise<T>) => fn() },
      },
    } as unknown as StageContext;
    await expect(handler.execute(base)).resolves.toBe("completed");
    expect(s.statusOf("Clients pay invoices six weeks late.")).toBe("needs_review");
    const limitation = [...s.data.tables.limitations.values()].find(
      (row) => row.code === "audit_incomplete",
    );
    expect(limitation?.count).toBe(1);
  });
});

const FACT = "Clients pay invoices six weeks late.";
const FACT_EXCERPT = "clients pay invoices six weeks late";

describe("evidence audit, Audit_Status table over the judgment of one verified excerpt", () => {
  it.each([
    ["entails", "verified"],
    ["partially_supports", "partially_supported"],
    ["does_not_support", "unsupported"],
    ["contradicts", "contradicted"],
  ] as const)("judgment %s on an accessible fact yields %s", async (judgment, expected) => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A);
    s.addClaim(FACT, [{ id: a.id, excerpt: FACT_EXCERPT }]);
    s.llm.script(judgments([{ claim: "K01", evidence: "E01", judgment }]));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.statusOf(FACT)).toBe(expected);
  });

  it("yields needs_review when the only support sits behind a source that cannot be checked", async () => {
    const s = await setup();
    const blocked = await s.addSource("blocked", null);
    s.blocked(blocked.url);
    s.addClaim(FACT, [{ id: blocked.id, excerpt: FACT_EXCERPT }]);
    await expect(s.run()).resolves.toBe("completed");
    expect(s.statusOf(FACT)).toBe("needs_review");
    expect(s.llm.calls).toHaveLength(0);
  });
});

describe("evidence audit, verification limits", () => {
  it("never yields verified when stored content fails its hash and the page is blocked", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A, "0".repeat(64));
    s.blocked(a.url);
    s.addClaim(FACT, [{ id: a.id, excerpt: FACT_EXCERPT }]);
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.sources.get(a.id)?.accessibility).toBe("inaccessible");
    expect(s.statusOf(FACT)).toBe("needs_review");
    expect(s.llm.calls).toHaveLength(0);
  });

  it("leaves a source unchecked after another provider error and never yields verified", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A, "0".repeat(64));
    s.failed(a.url);
    s.addClaim(FACT, [{ id: a.id, excerpt: FACT_EXCERPT }]);
    await expect(s.run()).resolves.toBe("completed");
    expect(s.data.tables.sources.get(a.id)?.accessibility).toBe("unchecked");
    expect(s.statusOf(FACT)).toBe("needs_review");
  });

  it("stops a snippet-only fact at partially_supported even when the snippet entails it", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A);
    s.addClaim(FACT, [{ id: a.id, excerpt: FACT_EXCERPT }], "fact", 1, "search_snippet");
    s.llm.script(judgments([{ claim: "K01", evidence: "E01", judgment: "entails" }]));
    await expect(s.run()).resolves.toBe("completed");
    expect(s.statusOf(FACT)).toBe("partially_supported");
  });

  it("never trusts altered stored text: the re-extracted page decides the excerpt", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A, "0".repeat(64));
    s.setPoolContent(a.url, CONTENT_C);
    s.addClaim(FACT, [{ id: a.id, excerpt: FACT_EXCERPT }]);
    await expect(s.run()).resolves.toBe("completed");
    expect(s.extractCalls).toEqual([a.url]);
    // The excerpt is absent from the live page, so it is not verified and nothing is judged.
    expect(s.statusOf(FACT)).toBe("unsupported");
    expect(s.llm.calls).toHaveLength(0);
  });

  it("does not re-extract content whose hash matches", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A);
    s.addClaim(FACT, [{ id: a.id, excerpt: FACT_EXCERPT }]);
    s.llm.script(judgments([{ claim: "K01", evidence: "E01", judgment: "entails" }]));
    await s.run();
    expect(s.extractCalls).toEqual([]);
  });
});

describe("evidence audit, resumption from the checkpoint cursor", () => {
  it("skips claims at or before the cursor and audits the rest", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A);
    s.addClaim("Alpha: clients pay invoices six weeks late.", [
      { id: a.id, excerpt: FACT_EXCERPT },
    ]);
    s.addClaim("Beta: clients pay invoices six weeks late.", [{ id: a.id, excerpt: FACT_EXCERPT }]);
    const alphaKey = [...s.data.tables.claims.values()].find((claim) =>
      claim.statement.startsWith("Alpha"),
    )?.dedupeKey as string;
    s.checkpoints.seed(s.sessionId, {
      stage: "evidence_audit",
      version: 1,
      sequence: 1,
      used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
      doneKeys: [],
      attemptsSeen: 1,
      cursor: { lastClaimKey: alphaKey, phase: "claims" },
    } as StageCheckpoint);
    s.llm.script(judgments([{ claim: "K01", evidence: "E01", judgment: "entails" }]));
    await expect(s.run(2)).resolves.toBe("completed");
    expect(s.statusOf("Beta: clients pay invoices six weeks late.")).toBe("verified");
    // The claim before the cursor was audited by an earlier attempt, so it is not touched.
    expect(s.statusOf("Alpha: clients pay invoices six weeks late.")).toBe("needs_review");
    const request = s.llm.calls[0]?.request;
    expect(request?.untrustedContent.join("\n")).not.toContain("Alpha");
    const saved = await s.checkpoints.load(s.sessionId, "evidence_audit");
    expect(saved?.stage === "evidence_audit" && saved.cursor.phase).toBe("opportunities");
  });
});

describe("evidence audit, judgment analysis matrix", () => {
  const prepare = async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A);
    s.addClaim(FACT, [{ id: a.id, excerpt: FACT_EXCERPT }]);
    return s;
  };

  describe.each(Object.entries(analysisFixtures.claimAudit.invalid))(
    "model output %s",
    (name, output) => {
      const schemaValid = (
        analysisFixtures.claimAudit.schemaValidInvalid as readonly string[]
      ).includes(name);
      it(
        schemaValid
          ? "is ignored by the handler and leaves the claim for review"
          : "is rejected as INVALID_OUTPUT and changes no status",
        async () => {
          const s = await prepare();
          s.llm.script(output);
          if (schemaValid) {
            await expect(s.run()).resolves.toBe("completed");
            expect(s.statusOf(FACT)).toBe("needs_review");
            const discarded = [...s.data.tables.limitations.values()].find(
              (row) => row.code === "items_discarded",
            );
            expect(discarded?.count).toBe(1);
          } else {
            await expect(s.run()).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
            expect(s.statusOf(FACT)).toBe("needs_review");
            expect(s.checkpoints.isComplete(s.sessionId, "evidence_audit")).toBe(false);
          }
        },
      );
    },
  );

  it("discards the pairs the request did not list and keeps the listed one", async () => {
    const s = await prepare();
    s.llm.script(analysisFixtures.claimAudit.valid);
    await expect(s.run()).resolves.toBe("completed");
    expect(s.statusOf(FACT)).toBe("verified");
  });

  it("leaves the claim for review when the model judges nothing", async () => {
    const s = await prepare();
    s.llm.script({ schemaVersion: 1, insufficientEvidence: true, judgments: [] });
    await expect(s.run()).resolves.toBe("completed");
    expect(s.statusOf(FACT)).toBe("needs_review");
    const codes = [...s.data.tables.limitations.values()].map((row) => row.code);
    expect(codes).toContain("insufficient_evidence");
  });

  it.each(["UNAVAILABLE", "TIMEOUT", "RATE_LIMITED"] as const)(
    "propagates a %s provider failure without changing any status or completing",
    async (code) => {
      const s = await prepare();
      s.llm.failAlways(code);
      await expect(s.run()).rejects.toMatchObject({ code });
      expect(s.statusOf(FACT)).toBe("needs_review");
      expect(s.checkpoints.isComplete(s.sessionId, "evidence_audit")).toBe(false);
    },
  );

  it("records the judgment Prompt_Version and model of the run", async () => {
    const s = await prepare();
    s.llm.script(judgments([{ claim: "K01", evidence: "E01", judgment: "entails" }]));
    await s.run();
    expect(CLAIM_JUDGMENTS_PROMPT_VERSION).toBe(analysisFixtures.claimAudit.promptVersion);
    expect([...s.data.tables.runs.values()].map((run) => run.promptVersion)).toEqual([
      analysisFixtures.claimAudit.promptVersion,
    ]);
  });

  it("passes claim text only as untrusted content, and an embedded instruction changes no status", async () => {
    const s = await setup();
    const a = await s.addSource("a", CONTENT_A);
    const statement = `${FACT} ${INSTRUCTION_LIKE_TEXT}`;
    s.addClaim(statement, [{ id: a.id, excerpt: FACT_EXCERPT }]);
    s.llm.script(judgments([{ claim: "K01", evidence: "E01", judgment: "does_not_support" }]));
    await s.run();
    const request = s.llm.calls[0]?.request;
    expect(request?.untrustedContent.join("\n")).toContain(INSTRUCTION_LIKE_TEXT);
    expect(request?.systemInstruction).not.toContain(INSTRUCTION_LIKE_TEXT);
    expect(s.statusOf(statement)).toBe("unsupported");
  });
});
