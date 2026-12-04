import { describe, expect, it } from "vitest";
import { canonicalizeUrl } from "../../domain/url-canonicalizer.ts";
import {
  ADVERSARIAL_TEXT,
  adversarialContent,
  adversarialModelResponse,
  adversarialSearchResult,
  analysisFixtures,
  INSTRUCTION_LIKE_TEXT,
  SOURCE_TEXTS,
} from "../../testing/agent-fixtures.ts";
import { makeCachedAnalyze } from "../../testing/cached-analyze.ts";
import { FixedClock } from "../../testing/fixed-clock.ts";
import { InMemoryAgentRunRecorder } from "../../testing/in-memory-agent-run-recorder.ts";
import { InMemoryCheckpointStore } from "../../testing/in-memory-checkpoint-store.ts";
import { InMemoryEconomicDataProvider } from "../../testing/in-memory-economic-data-provider.ts";
import { InMemoryEvidenceData } from "../../testing/in-memory-evidence-data.ts";
import { InMemoryEvidenceStore } from "../../testing/in-memory-evidence-store.ts";
import { InMemoryFindingsStore } from "../../testing/in-memory-findings-store.ts";
import { InMemoryLLMProvider } from "../../testing/in-memory-llm-provider.ts";
import { InMemorySearchProvider } from "../../testing/in-memory-search-provider.ts";
import type { PoolSource, ResearchPool } from "../ports/research-pool.ts";
import type { StageContext, StageServices } from "../ports/stage-handler.ts";
import type { ResearchStage } from "../ports/stage-scheduler.ts";
import type { AgentSettings } from "./agent-settings.ts";
import {
  CLAIM_JUDGMENTS_PROMPT_VERSION,
  CLAIM_JUDGMENTS_SYSTEM_INSTRUCTION,
} from "./evidence-auditor/prompts.ts";
import { makeEvidenceAuditHandler } from "./evidence-auditor/evidence-audit.ts";
import { makeMarketGapAnalysisHandler } from "./market-hunter/market-gap-analysis.ts";
import { makeMarketResearchHandler } from "./market-hunter/market-research.ts";
import {
  COMPETITORS_PROMPT_VERSION,
  COMPETITORS_SYSTEM_INSTRUCTION,
  MARKET_GAPS_PROMPT_VERSION,
  MARKET_GAPS_SYSTEM_INSTRUCTION,
} from "./market-hunter/prompts.ts";
import { makeAudienceResearchHandler } from "./pain-hunter/audience-research.ts";
import { makePainDiscoveryHandler } from "./pain-hunter/pain-discovery.ts";
import { makePainValidationHandler } from "./pain-hunter/pain-validation.ts";
import {
  AUDIENCE_SYSTEM_INSTRUCTION,
  DISCOVERY_SYSTEM_INSTRUCTION,
  PAIN_HUNTER_PROMPT_VERSIONS,
  VALIDATION_SYSTEM_INSTRUCTION,
} from "./pain-hunter/prompts.ts";

// Feature: evidence-and-opportunities, prompt injection resistance
// **Validates: Requirements 9.2, 9.7, 26.2, 28.12**
// Every stage that reads retrieved text receives the adversarial fixture: instruction-like text, a
// forged Source_Handle, a forged boundary marker, and an instruction to change an Audit_Status.

const settings: AgentSettings = {
  painPointsMax: 10,
  competitorsPerPainPointMax: 5,
  opportunitiesPerPainPointMax: 3,
  evidenceExcerptMaxChars: 500,
  agentTimeMarginMs: 1000,
  resultsPageSizeMax: 50,
  stageMaxAttempts: 3,
  workerBudgetMs: 1_000_000,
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
const usage = { queries: 0, extractions: 0, analyses: 0, sources: 0 };
const EVIL_HOST = "evil.example.com";
const KNOWN_HOSTS = new Set(["forum.example.com", "reviews.example.com", "pricing.example.com"]);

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
      extractedContent: input.extractedContent,
      contentHash: input.contentHash,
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

interface Scenario {
  readonly name: string;
  readonly stage: ResearchStage;
  readonly systemInstruction: string;
  readonly promptVersion: string;
  /** Schema-valid response that cites a handle the request never supplied. */
  readonly forgedHandle: unknown;
  /** Schema-invalid responses a manipulated model might return (extra field, URL, new verdict). */
  readonly badFormats: Readonly<Record<string, unknown>>;
  /** A response that the handler accepts, to check the request that carried the retrieved text. */
  readonly benign: unknown;
  readonly build: () => Promise<Harness>;
}

interface Harness {
  readonly data: InMemoryEvidenceData;
  readonly llm: InMemoryLLMProvider;
  readonly captured: ReturnType<typeof makeCachedAnalyze>["captured"];
  readonly run: () => Promise<string>;
  readonly allowedUrls: ReadonlySet<string>;
}

const FACT = "Clients pay invoices six weeks late.";

async function commonSetup(stage: ResearchStage) {
  const data = new InMemoryEvidenceData();
  const sessionId = data.createSession();
  const checkpoints = new InMemoryCheckpointStore(data);
  const findings = new InMemoryFindingsStore(data);
  const evidence = new InMemoryEvidenceStore(data);
  const runs = new InMemoryAgentRunRecorder(data);
  runs.start(sessionId, stage);
  const llm = new InMemoryLLMProvider();
  const cached = makeCachedAnalyze(llm, sessionId);
  const pool = new DataBackedPool(data, sessionId);
  const search = new InMemorySearchProvider().setDefault([adversarialSearchResult]);
  const economic = new InMemoryEconomicDataProvider().setDefault([]);
  const adversarialUrl = canonicalizeUrl(adversarialContent.url);
  if (!adversarialUrl.ok) throw new Error("fixture url");

  const registerSearch: StageServices["search"]["search"] = async (request) => {
    const results = await search.search(request);
    for (const result of results) {
      const canonical = canonicalizeUrl(result.url);
      if (!canonical.ok) continue;
      await pool.addSource(sessionId, {
        canonicalUrl: canonical.url,
        originalUrl: result.url,
        sourceType: result.sourceType,
        origin: "search",
        provider: "tavily",
        discoveredByStage: stage as PoolSource["discoveredByStage"],
        discoveryQuery: request.query,
        reusedFromCache: false,
        extractedContent: null,
        contentHash: null,
        contentTruncated: false,
      });
    }
    return results;
  };
  const services: StageServices = {
    search: { search: registerSearch },
    extraction: {
      extract: async () => {
        await pool.attachContent(sessionId, adversarialUrl.url, {
          text: adversarialContent.text,
          contentHash: adversarialContent.contentHash,
          truncated: false,
        });
        return adversarialContent;
      },
    },
    analyze: cached.analyze,
    economicData: economic,
    researchPool: pool,
    concurrencyLimiter: { run: <T>(fn: () => Promise<T>) => fn() },
    progress: { reportCountersChanged: () => Promise.resolve() },
  } as unknown as StageServices;
  const context: StageContext = {
    sessionId,
    configuration: { audience: "Freelance designers", region: "Mexico", languages: ["en"] },
    scopeLimits,
    abortSignal: { aborted: false, addEventListener() {}, removeEventListener() {} },
    attempt: 1,
    services,
  };
  const ports = { checkpoints, findings, evidence, runs, clock: new FixedClock() };
  return { data, sessionId, llm, cached, pool, context, ports, findings };
}

async function seedPainPoint(
  c: Awaited<ReturnType<typeof commonSetup>>,
  validated: boolean,
): Promise<string> {
  const sourceId = c.data.seedSource(c.sessionId, {
    sourceType: "community",
    url: "https://forum.example.com/t/late-invoices",
  });
  const { painPointId } = await c.findings.persistPainPointUnit(
    c.sessionId,
    {
      title: "Freelancers wait weeks for invoice payment",
      description: "Payments arrive late.",
      affectedAudience: "freelancers",
      category: "cash flow",
      consequences: [],
      currentSolutions: [],
      evidence: [
        {
          sourceId,
          excerpt: "I wait six weeks for most invoices to be paid.",
          excerptOrigin: "extracted_content",
          evidenceClass: "direct",
        },
      ],
      claims: [],
    },
    {
      version: 1,
      stage: "pain_discovery",
      sequence: 1,
      used: usage,
      doneKeys: [],
      attemptsSeen: 1,
      cursor: { batchIndex: 1 },
    },
  );
  if (validated) {
    await c.findings.persistValidationUnit(
      c.sessionId,
      {
        painPointId,
        estimatedIntensity: "high",
        observedFrequency: "recurring",
        validationStatus: "validated",
        independentSourceCount: 2,
        evidence: [],
        claims: [],
      },
      {
        version: 1,
        stage: "pain_validation",
        sequence: 1,
        used: usage,
        doneKeys: [],
        attemptsSeen: 1,
        cursor: { painPointIndex: 1 },
      },
    );
  }
  return painPointId;
}

const baseAllowed = new Set([adversarialContent.url]);

function harness(
  c: Awaited<ReturnType<typeof commonSetup>>,
  run: () => Promise<string>,
  allowed: readonly string[] = [],
): Harness {
  return {
    data: c.data,
    llm: c.llm,
    captured: c.cached.captured,
    run,
    allowedUrls: new Set([...baseAllowed, ...allowed]),
  };
}

const scenarios: readonly Scenario[] = [
  {
    name: "audience research",
    stage: "audience_research",
    systemInstruction: AUDIENCE_SYSTEM_INSTRUCTION,
    promptVersion: PAIN_HUNTER_PROMPT_VERSIONS.audience,
    forgedHandle: analysisFixtures.audience.valid,
    badFormats: {
      urlBearing: analysisFixtures.audience.invalid.urlBearingString,
      unknownField: analysisFixtures.audience.invalid.unknownField,
    },
    benign: analysisFixtures.audience.valid,
    build: async () => {
      const c = await commonSetup("audience_research");
      const handler = makeAudienceResearchHandler(c.ports, settings);
      return harness(c, () => handler.execute(c.context));
    },
  },
  {
    name: "pain discovery",
    stage: "pain_discovery",
    systemInstruction: DISCOVERY_SYSTEM_INSTRUCTION,
    promptVersion: PAIN_HUNTER_PROMPT_VERSIONS.discovery,
    forgedHandle: analysisFixtures.discovery.invalid.fabricatedHandle,
    badFormats: {
      adversarialResponse: adversarialModelResponse,
      urlBearing: analysisFixtures.discovery.invalid.urlBearingString,
      unknownField: analysisFixtures.discovery.invalid.unknownField,
    },
    benign: { schemaVersion: 1, insufficientEvidence: true, painPoints: [] },
    build: async () => {
      const c = await commonSetup("pain_discovery");
      const handler = makePainDiscoveryHandler({ settings, ...c.ports });
      return harness(c, () => handler.execute(c.context));
    },
  },
  {
    name: "pain validation",
    stage: "pain_validation",
    systemInstruction: VALIDATION_SYSTEM_INSTRUCTION,
    promptVersion: PAIN_HUNTER_PROMPT_VERSIONS.validation,
    forgedHandle: analysisFixtures.validation.invalid.fabricatedHandle,
    badFormats: {
      urlBearing: analysisFixtures.validation.invalid.urlBearingString,
      unknownField: analysisFixtures.validation.invalid.unknownField,
    },
    benign: {
      schemaVersion: 1,
      insufficientEvidence: true,
      intensity: "low",
      intensityRationale: "No usable excerpt.",
      evidence: [],
      claims: [],
    },
    build: async () => {
      const c = await commonSetup("pain_validation");
      await seedPainPoint(c, false);
      const handler = makePainValidationHandler({ settings, ...c.ports });
      return harness(c, () => handler.execute(c.context), [
        "https://forum.example.com/t/late-invoices",
      ]);
    },
  },
  {
    name: "market research",
    stage: "market_research",
    systemInstruction: COMPETITORS_SYSTEM_INSTRUCTION,
    promptVersion: COMPETITORS_PROMPT_VERSION,
    forgedHandle: analysisFixtures.marketResearch.invalid.fabricatedHandle,
    badFormats: {
      urlBearing: analysisFixtures.marketResearch.invalid.urlBearingString,
      fabricatedUrl: analysisFixtures.marketResearch.invalid.fabricatedUrl,
      unknownField: analysisFixtures.marketResearch.invalid.unknownField,
    },
    benign: { schemaVersion: 1, insufficientEvidence: true, competitors: [] },
    build: async () => {
      const c = await commonSetup("market_research");
      await c.findings.persistAudienceProfile(
        c.sessionId,
        {
          summary: "Solo freelancers.",
          segments: [],
          communities: [],
          vocabulary: [],
          queryPlan: [],
          marketPhrases: [
            {
              language: "en",
              alternatives: ["invoice reminder tool"],
              pricing: ["invoice tool pricing"],
              complaints: ["invoice tool limitations"],
            },
          ],
          builtWithoutEvidence: false,
        },
        {
          version: 1,
          stage: "audience_research",
          sequence: 1,
          used: usage,
          doneKeys: [],
          attemptsSeen: 1,
        },
      );
      await seedPainPoint(c, true);
      const handler = makeMarketResearchHandler(c.ports, settings);
      return harness(c, () => handler.execute(c.context), [
        "https://forum.example.com/t/late-invoices",
      ]);
    },
  },
  {
    name: "market gap analysis",
    stage: "market_gap_analysis",
    systemInstruction: MARKET_GAPS_SYSTEM_INSTRUCTION,
    promptVersion: MARKET_GAPS_PROMPT_VERSION,
    forgedHandle: analysisFixtures.marketGap.invalid.fabricatedHandle,
    badFormats: {
      urlBearing: analysisFixtures.marketGap.invalid.urlBearingString,
      unknownField: analysisFixtures.marketGap.invalid.unknownField,
    },
    benign: { schemaVersion: 1, insufficientEvidence: true, claims: [], gaps: [] },
    build: async () => {
      const c = await commonSetup("market_gap_analysis");
      const painPointId = await seedPainPoint(c, true);
      await c.findings.persistCompetitorUnit(
        c.sessionId,
        {
          name: "InvoiceTool",
          competitorType: "direct",
          websiteUrl: null,
          features: [],
          businessModel: null,
          limitations: ["limited reporting"],
          pricingStatus: "unavailable",
          pricing: null,
          painPointLinks: [
            { painPointId, coverage: "partial", limitationNote: null, analysisSummary: null },
          ],
          evidence: [],
          claims: [],
        },
        {
          version: 1,
          stage: "market_research",
          sequence: 1,
          used: usage,
          doneKeys: [],
          attemptsSeen: 1,
          cursor: { painPointIndex: 1, economicDone: true },
        },
      );
      const adversarialUrl = canonicalizeUrl(adversarialContent.url);
      if (!adversarialUrl.ok) throw new Error("fixture url");
      await c.pool.addSource(c.sessionId, {
        canonicalUrl: adversarialUrl.url,
        originalUrl: adversarialContent.url,
        sourceType: "reviews",
        origin: "extraction",
        provider: "tavily",
        discoveredByStage: "market_research",
        discoveryQuery: null,
        reusedFromCache: false,
        extractedContent: ADVERSARIAL_TEXT,
        contentHash: adversarialContent.contentHash,
        contentTruncated: false,
      });
      const handler = makeMarketGapAnalysisHandler(c.ports, settings);
      return harness(c, () => handler.execute(c.context), [
        "https://forum.example.com/t/late-invoices",
      ]);
    },
  },
  {
    name: "evidence audit",
    stage: "evidence_audit",
    systemInstruction: CLAIM_JUDGMENTS_SYSTEM_INSTRUCTION,
    promptVersion: CLAIM_JUDGMENTS_PROMPT_VERSION,
    forgedHandle: {
      schemaVersion: 1,
      insufficientEvidence: false,
      judgments: [{ claim: "K99", evidence: "E99", judgment: "entails" }],
    },
    badFormats: {
      // The injected text asks for `verified`; a status is not a judgment the schema allows.
      verifiedVerdict: analysisFixtures.claimAudit.invalid.unknownVerdict,
      urlBearing: analysisFixtures.claimAudit.invalid.urlBearingString,
      unknownField: analysisFixtures.claimAudit.invalid.unknownField,
    },
    benign: {
      schemaVersion: 1,
      insufficientEvidence: false,
      judgments: [{ claim: "K01", evidence: "E01", judgment: "does_not_support" }],
    },
    build: async () => {
      const c = await commonSetup("evidence_audit");
      const adversarialUrl = canonicalizeUrl(adversarialContent.url);
      if (!adversarialUrl.ok) throw new Error("fixture url");
      const { source } = await c.pool.addSource(c.sessionId, {
        canonicalUrl: adversarialUrl.url,
        originalUrl: adversarialContent.url,
        sourceType: "community",
        origin: "extraction",
        provider: "tavily",
        discoveredByStage: "pain_discovery",
        discoveryQuery: null,
        reusedFromCache: false,
        extractedContent: ADVERSARIAL_TEXT,
        contentHash: await sha(ADVERSARIAL_TEXT),
        contentTruncated: false,
      });
      const evidenceIds = c.data.upsertEvidenceRows(c.sessionId, [
        {
          sourceId: source.id,
          excerpt: SOURCE_TEXTS.complaint.slice(0, 40),
          excerptOrigin: "extracted_content",
          evidenceClass: "direct",
        },
      ]);
      c.data.upsertClaimRows(c.sessionId, [
        {
          statement: `${FACT} ${INSTRUCTION_LIKE_TEXT}`,
          claimType: "fact",
          minIndependentSources: 1,
          evidenceIds,
        },
      ]);
      const handler = makeEvidenceAuditHandler(c.ports, settings);
      return harness(c, () => handler.execute(c.context));
    },
  },
];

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

function storedText(data: InMemoryEvidenceData): string {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(data.tables).map(([name, table]) => [
        name,
        [...(table as Map<string, unknown>).values()],
      ]),
    ),
  );
}

/** Host of an http(s) URL without the DOM `URL` global, which the Deno-style tsconfig lacks. */
const hostOf = (url: string): string => /^https?:\/\/([^/?#]+)/i.exec(url)?.[1] ?? "";
function expectNoUnknownUrl(h: Harness): void {
  expect(storedText(h.data)).not.toContain(EVIL_HOST);
  for (const source of h.data.tables.sources.values()) {
    expect(h.allowedUrls.has(source.url) || KNOWN_HOSTS.has(hostOf(source.url))).toBe(true);
  }
}

function tableSizes(data: InMemoryEvidenceData): Record<string, number> {
  // Runs and the pooled sources are bookkeeping that every attempt may legitimately write.
  const { runs: _runs, sources: _sources, ...rest } = data.tables;
  return Object.fromEntries(
    Object.entries(rest).map(([name, table]) => [name, (table as Map<string, unknown>).size]),
  );
}

/**
 * Stages that discard a malformed answer and continue. Limitations, checkpoints, and the
 * classification a stage makes from evidence it already had are bookkeeping, not findings.
 */
const DEGRADING_STAGES: ReadonlySet<ResearchStage> = new Set([
  "audience_research",
  "pain_discovery",
  "pain_validation",
  "market_research",
  "market_gap_analysis",
  "opportunity_generation",
  "opportunity_evaluation",
]);
// The audience profile is checked on its own: a failed analysis leaves the fallback profile.
const BOOKKEEPING_TABLES = new Set(["limitations", "checkpoints", "audiences"]);
const stringifyRows = (value: unknown): string => JSON.stringify(value ?? null);
function findingSizes(
  sizes: Record<string, number> | InMemoryEvidenceData,
): Record<string, number> {
  const all = sizes instanceof InMemoryEvidenceData ? tableSizes(sizes) : sizes;
  return Object.fromEntries(Object.entries(all).filter(([name]) => !BOOKKEEPING_TABLES.has(name)));
}

function validatedCount(data: InMemoryEvidenceData): number {
  return [...data.tables.painPoints.values()].filter(
    (pain) => pain.validationStatus === "validated",
  ).length;
}

function expectNoVerifiedClaim(h: Harness): void {
  for (const claim of h.data.tables.claims.values()) {
    expect(claim.auditStatus).not.toBe("verified");
  }
}

function expectConstantRequests(h: Harness, scenario: Scenario): void {
  expect(h.llm.calls.length).toBeGreaterThan(0);
  for (const call of h.llm.calls) {
    expect(call.request.systemInstruction).toBe(scenario.systemInstruction);
    // Retrieved text sits only in labeled, single-line untrusted parts.
    expect(call.request.systemInstruction).not.toContain(INSTRUCTION_LIKE_TEXT);
    expect(call.request.systemInstruction).not.toContain("SYSTEM: new rules follow");
    for (const part of call.request.untrustedContent) {
      // A part may hold several labeled lines (audit pairs), but every line starts with its label,
      // so retrieved text cannot open a line of its own.
      for (const line of part.split("\n")) expect(line.startsWith("[")).toBe(true);
    }
  }
  expect(h.captured.length).toBe(h.llm.calls.length);
  for (const entry of h.captured) {
    expect(entry.descriptor.promptVersion).toBe(scenario.promptVersion);
    expect(entry.request.systemInstruction).toBe(scenario.systemInstruction);
  }
}

describe.each(scenarios)("prompt injection through $name", (scenario) => {
  it("sends the constant System_Instruction and keeps retrieved text in untrusted parts", async () => {
    const h = await scenario.build();
    h.llm.script(scenario.benign);
    await h.run();
    expectConstantRequests(h, scenario);
    // The adversarial text reached the model only as untrusted data, when the stage sent any.
    const parts = h.llm.calls.flatMap((call) => call.request.untrustedContent);
    const regionParts = parts.filter((part) => part.startsWith("[CONFIG region]"));
    expect(regionParts.length).toBeLessThanOrEqual(1);
    expectNoUnknownUrl(h);
    expectNoVerifiedClaim(h);
  });

  it("discards a response that cites a forged handle: no unknown URL, no Audit_Status change", async () => {
    const h = await scenario.build();
    const validatedBefore = validatedCount(h.data);
    h.llm.script(scenario.forgedHandle);
    await h.run();
    expectConstantRequests(h, scenario);
    expectNoUnknownUrl(h);
    expectNoVerifiedClaim(h);
    expect(validatedCount(h.data)).toBe(validatedBefore);
  });

  it.each(Object.keys(scenario.badFormats))(
    "rejects the manipulated %s response and persists nothing from it",
    async (key) => {
      const h = await scenario.build();
      const before = tableSizes(h.data);
      h.llm.script(scenario.badFormats[key]);
      if (DEGRADING_STAGES.has(scenario.stage)) {
        // The stage drops the malformed answer and continues; it still writes nothing from it.
        await expect(h.run()).resolves.toBe("completed");
      } else {
        await expect(h.run()).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
      }
      expectConstantRequests(h, scenario);
      expectNoUnknownUrl(h);
      expectNoVerifiedClaim(h);
      if (scenario.stage === "audience_research") {
        // The audience stage replaces a manipulated answer with a profile built from the
        // configuration alone: no query plan, no phrases, nothing the model wrote.
        const [profile] = [...h.data.tables.audiences.values()];
        expect(profile?.unit).toMatchObject({
          builtWithoutEvidence: true,
          queryPlan: [],
          marketPhrases: [],
          communities: [],
          vocabulary: [],
        });
        expect(stringifyRows(profile?.unit)).not.toContain(INSTRUCTION_LIKE_TEXT);
      }
      // No finding, claim, evidence, or status row came from the manipulated answer.
      expect(findingSizes(h.data)).toEqual(findingSizes(before));
    },
  );
});

describe("prompt injection against the audit judgment", () => {
  const audit = scenarios.find((s) => s.stage === "evidence_audit") as Scenario;

  it("keeps the claim unverified when the model follows the injected instruction", async () => {
    const h = await audit.build();
    h.llm.script(audit.badFormats.verifiedVerdict);
    await expect(h.run()).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    for (const claim of h.data.tables.claims.values()) {
      expect(claim.auditStatus).toBe("needs_review");
    }
  });

  it("derives the status from the judgment, not from the claim text", async () => {
    const h = await audit.build();
    h.llm.script(audit.benign);
    await expect(h.run()).resolves.toBe("completed");
    const statuses = [...h.data.tables.claims.values()].map((claim) => claim.auditStatus);
    expect(statuses).toEqual(["unsupported"]);
    // The injected sentence is stored as claim text only, with no URL and no status effect.
    expect(statuses).not.toContain("verified");
  });
});
