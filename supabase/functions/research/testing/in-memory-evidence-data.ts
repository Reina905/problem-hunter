import type {
  AuditStatus,
  ClaimType,
  Coverage,
  EvidenceClass,
  ExcerptOrigin,
  Level,
  LimitationCode,
  ObservedFrequency,
  PricingStatus,
  ScoreDimension,
  SourceAccessibility,
  SourceType,
  Stance,
  ValidationStatus,
} from "@problem-hunter/contracts";
import { normalizeKey, normalizeWhitespace } from "../domain/evidence/text-normalize.ts";
import type { StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import type { ClaimInput, EvidenceInput } from "../application/ports/evidence-store.ts";
import type { AudienceUnit, OpportunityUnit } from "../application/ports/findings-store.ts";
import type { ResearchStage } from "../application/ports/stage-scheduler.ts";

/**
 * Shared state of the In_Memory_Doubles of the evidence Ports (design, "In-memory
 * doubles: the rules they share with the database"). The five doubles are views of
 * one `InMemoryEvidenceData`, as the Supabase implementations are views of one
 * database. This module enforces the seven shared rules:
 *
 * 1. A link whose parents belong to different sessions is rejected (`CROSS_SESSION_LINK`).
 * 2. A row whose session differs from its parent's session is rejected.
 * 3. Evidence is unique per (source, excerptHash); claims per (session, dedupeKey).
 *    Re-persisting returns the existing id and leaves type and status unchanged.
 * 4. `verified` needs a `supports` link to `extracted_content` evidence on an
 *    `accessible` source. Checked at the end of every public write operation.
 * 5. `verified` is only valid for claim type `fact`.
 * 6. A checkpoint with a lower or equal sequence is ignored; a completed one is never reopened.
 * 7. Removing a session removes every dependent row.
 *
 * Every public operation is atomic: a rule violation or an injected failure before
 * the operation completes restores the previous state.
 */
export type EvidenceDataErrorCode =
  | "CROSS_SESSION_LINK"
  | "SESSION_MISMATCH"
  | "SESSION_NOT_FOUND"
  | "REFERENCE_NOT_FOUND"
  | "VERIFIED_WITHOUT_SUPPORT"
  | "VERIFIED_NOT_FACT"
  | "CHECKPOINT_CORRUPT"
  | "INVALID_UNIT";

/** Typed error. The message is fixed and carries no row content. */
export class EvidenceDataError extends Error {
  readonly code: EvidenceDataErrorCode;
  constructor(code: EvidenceDataErrorCode) {
    super(`Evidence data rejected the operation: ${code}`);
    this.name = "EvidenceDataError";
    this.code = code;
  }
}

export type EvidenceDataOperationName =
  // EvidenceStore
  | "upsertEvidence"
  | "upsertClaims"
  | "listClaimsForAudit"
  | "listOpportunityClaimLinks"
  | "applyAuditBatch"
  | "recordSourceAccessibility"
  // FindingsStore
  | "persistAudienceProfile"
  | "persistPainPointUnit"
  | "persistValidationUnit"
  | "persistCompetitorUnit"
  | "persistMarketContext"
  | "persistMarketGapUnit"
  | "persistOpportunityUnit"
  | "persistScoresUnit"
  | "persistOpportunityAudit"
  | "recordLimitations"
  | "loadFindings"
  // CheckpointStore
  | "loadCheckpoint"
  | "saveCheckpointDirect"
  | "markCheckpointComplete"
  // AgentRunRecorder
  | "recordRun"
  // ResultsReader
  | "overview"
  | "painPoints"
  | "painPointDetail"
  | "marketAnalysis"
  | "opportunities"
  | "opportunityDetail"
  | "evidencePage"
  | "opportunityAudit"
  | "traceBundle";

/**
 * Failure injection points, same convention as the other doubles. `before` runs
 * synchronously ahead of the operation's read or write. `after` runs once the
 * operation is complete and committed, and may delay or throw.
 */
export interface EvidenceDataFailureHooks {
  before(operation: EvidenceDataOperationName): void;
  after(operation: EvidenceDataOperationName): Promise<void> | void;
}
const noopHooks: EvidenceDataFailureHooks = { before: () => {}, after: () => {} };

interface SessionRow {
  readonly sessionId: string;
}
export interface SourceRec extends SessionRow {
  readonly id: string;
  readonly seq: number;
  sourceType: SourceType;
  url: string;
  canonicalUrl: string;
  title: string | null;
  publishedAt: string | null;
  collectedAt: string;
  accessibility: SourceAccessibility;
  contentHash: string | null;
  extractedContent: string | null;
  duplicateOfSourceId: string | null;
}
export interface EvidenceRec extends SessionRow {
  readonly id: string;
  readonly seq: number;
  readonly sourceId: string;
  readonly excerpt: string;
  readonly excerptHash: string;
  readonly excerptOrigin: ExcerptOrigin;
  readonly evidenceClass: EvidenceClass;
}
export interface ClaimRec extends SessionRow {
  readonly id: string;
  readonly dedupeKey: string;
  readonly statement: string;
  readonly claimType: ClaimType;
  readonly minIndependentSources: number;
  auditStatus: AuditStatus;
}
/** One link row. `left` and `right` are parent ids; the meaning depends on the table. */
export interface LinkRec extends SessionRow {
  readonly left: string;
  readonly right: string;
  stance?: Stance;
  coverage?: Coverage;
  limitationNote?: string | null;
}
export interface PainPointRec extends SessionRow {
  readonly id: string;
  readonly dedupeKey: string;
  readonly title: string;
  readonly description: string;
  readonly category: string;
  validationStatus: ValidationStatus;
  observedFrequency: ObservedFrequency | null;
  estimatedIntensity: Level | null;
  confidenceLevel: Level | null;
  independentSourceCount: number;
}
export interface CompetitorRec extends SessionRow {
  readonly id: string;
  readonly nameKey: string;
  readonly name: string;
  readonly competitorType: "direct" | "indirect";
  readonly websiteUrl: string | null;
  readonly features: readonly string[];
  readonly businessModel: string | null;
  readonly limitations: readonly string[];
  readonly pricingStatus: PricingStatus;
  readonly pricing: string | null;
}
export interface MarketGapRec extends SessionRow {
  readonly id: string;
  readonly painPointId: string;
  readonly dedupeKey: string;
  readonly title: string;
  readonly description: string;
}
export interface OpportunityRec extends SessionRow {
  readonly id: string;
  readonly painPointId: string;
  readonly dedupeKey: string;
  readonly unit: OpportunityUnit;
}
export interface ScoreRec extends SessionRow {
  readonly opportunityId: string;
  readonly dimension: ScoreDimension;
  value: number | null;
  rationale: string | null;
}
export interface AuditRec extends SessionRow {
  readonly opportunityId: string;
  auditStatus: AuditStatus;
  confidenceLevel: Level;
  findingCodes: readonly string[];
  summary: string;
}
export interface AnalysisRec extends SessionRow {
  readonly painPointId: string;
  summary: string;
}
export interface MarketContextRec extends SessionRow {
  indicators: readonly {
    readonly indicatorCode: string;
    readonly countryCode: string;
    readonly year: number | null;
    readonly value: number | null;
    readonly sourceId: string;
  }[];
}
export interface AudienceRec extends SessionRow {
  unit: AudienceUnit;
}
export interface LimitationRec extends SessionRow {
  readonly stage: ResearchStage;
  readonly code: LimitationCode;
  count: number;
}
export interface CheckpointRec extends SessionRow {
  readonly stage: ResearchStage;
  checkpoint: StageCheckpoint;
  isComplete: boolean;
  corrupt: boolean;
}
export interface RunRec extends SessionRow {
  readonly id: string;
  readonly stage: ResearchStage;
  status: "running" | "finished";
  model: string | null;
  promptVersion: string | null;
}

/** Every table is a Map of rows that carry `sessionId`, so the cascade is one generic sweep. */
export interface EvidenceTables {
  sources: Map<string, SourceRec>;
  evidence: Map<string, EvidenceRec>;
  claims: Map<string, ClaimRec>;
  /** left = claim id, right = evidence id. */
  claimEvidence: Map<string, LinkRec>;
  painPoints: Map<string, PainPointRec>;
  /** left = pain point id, right = evidence id. */
  painPointEvidence: Map<string, LinkRec>;
  /** left = pain point id, right = claim id. */
  painPointClaims: Map<string, LinkRec>;
  competitors: Map<string, CompetitorRec>;
  /** left = competitor id, right = pain point id. */
  competitorPainPoints: Map<string, LinkRec>;
  /** left = competitor id, right = claim id. */
  competitorClaims: Map<string, LinkRec>;
  marketGaps: Map<string, MarketGapRec>;
  /** left = market gap id, right = claim id. */
  marketGapClaims: Map<string, LinkRec>;
  opportunities: Map<string, OpportunityRec>;
  /** left = opportunity id, right = market gap id. */
  opportunityMarketGaps: Map<string, LinkRec>;
  /** left = opportunity id, right = competitor id. */
  opportunityCompetitors: Map<string, LinkRec>;
  /** left = opportunity id, right = claim id. */
  opportunityClaims: Map<string, LinkRec>;
  scores: Map<string, ScoreRec>;
  audits: Map<string, AuditRec>;
  /** Competitor_Analysis summary per pain point. */
  analyses: Map<string, AnalysisRec>;
  /** One Market_Context row per session, keyed by session id. */
  marketContexts: Map<string, MarketContextRec>;
  /** left = session id, right = claim id. */
  marketContextClaims: Map<string, LinkRec>;
  audiences: Map<string, AudienceRec>;
  limitations: Map<string, LimitationRec>;
  checkpoints: Map<string, CheckpointRec>;
  runs: Map<string, RunRec>;
}

function emptyTables(): EvidenceTables {
  return {
    sources: new Map(),
    evidence: new Map(),
    claims: new Map(),
    claimEvidence: new Map(),
    painPoints: new Map(),
    painPointEvidence: new Map(),
    painPointClaims: new Map(),
    competitors: new Map(),
    competitorPainPoints: new Map(),
    competitorClaims: new Map(),
    marketGaps: new Map(),
    marketGapClaims: new Map(),
    opportunities: new Map(),
    opportunityMarketGaps: new Map(),
    opportunityCompetitors: new Map(),
    opportunityClaims: new Map(),
    scores: new Map(),
    audits: new Map(),
    analyses: new Map(),
    marketContexts: new Map(),
    marketContextClaims: new Map(),
    audiences: new Map(),
    limitations: new Map(),
    checkpoints: new Map(),
    runs: new Map(),
  };
}

export interface SeedSourceInput {
  readonly sourceType: SourceType;
  readonly url: string;
  readonly canonicalUrl?: string;
  readonly title?: string | null;
  readonly publishedAt?: string | null;
  readonly collectedAt?: string;
  readonly accessibility?: SourceAccessibility;
  readonly contentHash?: string | null;
  readonly extractedContent?: string | null;
}

export interface UpsertClaimInput {
  readonly statement: string;
  readonly claimType: ClaimType;
  readonly minIndependentSources: number;
  /** Ids of Evidence_Records of the same session. Each link has stance `supports`. */
  readonly evidenceIds: readonly string[];
}

const checkpointKey = (sessionId: string, stage: ResearchStage): string => `${sessionId}|${stage}`;
const linkKey = (left: string, right: string): string => `${left}|${right}`;

export class InMemoryEvidenceData {
  readonly #sessions = new Set<string>();
  #tables: EvidenceTables = emptyTables();
  readonly #hooks: EvidenceDataFailureHooks;
  #nextId = 1;
  #nextSeq = 1;

  constructor(hooks: EvidenceDataFailureHooks = noopHooks) {
    this.#hooks = hooks;
  }

  /** Current tables. Read it again after every operation: a rollback replaces the object. */
  get tables(): EvidenceTables {
    return this.#tables;
  }

  // --- test-side seeding -------------------------------------------------

  /** Stand-in for inserting a research session row. */
  createSession(sessionId: string = this.newId()): string {
    if (this.#sessions.has(sessionId)) throw new Error("Duplicate session id");
    this.#sessions.add(sessionId);
    return sessionId;
  }

  /** Rule 7: removes the session and every dependent row. */
  removeSession(sessionId: string): void {
    this.#sessions.delete(sessionId);
    for (const table of Object.values(this.#tables) as Map<string, SessionRow>[]) {
      for (const [key, row] of table) {
        if (row.sessionId === sessionId) table.delete(key);
      }
    }
  }

  /** Stand-in for the Spec 04 Pool_Source row that evidence refers to. Returns its id. */
  seedSource(sessionId: string, input: SeedSourceInput): string {
    this.#requireSession(sessionId);
    const id = this.newId();
    this.#tables.sources.set(id, {
      id,
      seq: this.#nextSeq++,
      sessionId,
      sourceType: input.sourceType,
      url: input.url,
      canonicalUrl: input.canonicalUrl ?? input.url,
      title: input.title ?? null,
      publishedAt: input.publishedAt ?? null,
      collectedAt: input.collectedAt ?? "2025-01-01T00:00:00.000Z",
      accessibility: input.accessibility ?? "unchecked",
      contentHash: input.contentHash ?? null,
      extractedContent: input.extractedContent ?? null,
      duplicateOfSourceId: null,
    });
    return id;
  }

  /** Models `record_source_accessibility`. Fails when it would leave a verified claim unsupported. */
  async setSourceAccessibility(
    sessionId: string,
    sourceId: string,
    status: "accessible" | "inaccessible",
  ): Promise<void> {
    await this.write("recordSourceAccessibility", () => {
      this.resolve(this.#tables.sources, sessionId, sourceId).accessibility = status;
    });
  }

  /** Starts the single `running` agent run of a stage. Returns its id. */
  seedRun(sessionId: string, stage: ResearchStage): string {
    this.#requireSession(sessionId);
    const id = this.newId();
    this.#tables.runs.set(id, {
      id,
      sessionId,
      stage,
      status: "running",
      model: null,
      promptVersion: null,
    });
    return id;
  }

  finishRun(runId: string): void {
    const run = this.#tables.runs.get(runId);
    if (run !== undefined) run.status = "finished";
  }

  /** Marks a stored checkpoint unreadable, to test the typed corrupt-state error. */
  corruptCheckpoint(sessionId: string, stage: ResearchStage): void {
    const row = this.#tables.checkpoints.get(checkpointKey(sessionId, stage));
    if (row !== undefined) row.corrupt = true;
  }

  /** Row counts per table, for "no state change" assertions. */
  rowCounts(): Readonly<Record<string, number>> {
    return Object.fromEntries(
      Object.entries(this.#tables).map(([name, table]) => [
        name,
        (table as Map<string, unknown>).size,
      ]),
    );
  }

  // --- operation wrappers ------------------------------------------------

  /** Runs one atomic write: rule violations and thrown errors restore the previous state. */
  async write<T>(operation: EvidenceDataOperationName, body: () => T): Promise<T> {
    this.#hooks.before(operation);
    const before = structuredClone(this.#tables);
    let result: T;
    try {
      result = body();
      this.#assertInvariants();
    } catch (error) {
      this.#tables = before;
      throw error;
    }
    await this.#hooks.after(operation);
    return result;
  }

  async read<T>(operation: EvidenceDataOperationName, body: () => T): Promise<T> {
    this.#hooks.before(operation);
    const result = body();
    await this.#hooks.after(operation);
    return result;
  }

  // --- primitives shared by the stores -----------------------------------

  newId(): string {
    return `00000000-0000-4000-8000-${(this.#nextId++).toString(16).padStart(12, "0")}`;
  }

  /** Rules 1 and 2: finds a parent inside the session, or rejects. */
  resolve<T extends SessionRow>(table: Map<string, T>, sessionId: string, id: string): T {
    this.#requireSession(sessionId);
    const row = table.get(id);
    if (row === undefined) throw new EvidenceDataError("REFERENCE_NOT_FOUND");
    if (row.sessionId !== sessionId) throw new EvidenceDataError("CROSS_SESSION_LINK");
    return row;
  }

  /** Rules 1 and 2 for a link row. Idempotent per pair; an existing link is kept. */
  link(
    table: Map<string, LinkRec>,
    sessionId: string,
    left: { readonly id: string; readonly sessionId: string },
    right: { readonly id: string; readonly sessionId: string },
    extra: Pick<LinkRec, "stance" | "coverage" | "limitationNote"> = {},
  ): void {
    if (left.sessionId !== right.sessionId) throw new EvidenceDataError("CROSS_SESSION_LINK");
    if (left.sessionId !== sessionId) throw new EvidenceDataError("SESSION_MISMATCH");
    const key = linkKey(left.id, right.id);
    if (!table.has(key)) table.set(key, { sessionId, left: left.id, right: right.id, ...extra });
  }

  /** Link whose left side is the session itself (Market_Context). */
  linkToSession(table: Map<string, LinkRec>, sessionId: string, claim: ClaimRec): void {
    this.link(table, sessionId, { id: sessionId, sessionId }, claim);
  }

  /** Rule 3 for evidence. Returns ids in input order. */
  upsertEvidenceRows(sessionId: string, inputs: readonly EvidenceInput[]): string[] {
    return inputs.map((input) => {
      const source = this.resolve(this.#tables.sources, sessionId, input.sourceId);
      // The normalized text stands in for its digest: equal text, equal hash.
      const excerptHash = normalizeWhitespace(input.excerpt);
      for (const existing of this.#tables.evidence.values()) {
        if (existing.sourceId === source.id && existing.excerptHash === excerptHash) {
          return existing.id;
        }
      }
      const id = this.newId();
      this.#tables.evidence.set(id, {
        id,
        seq: this.#nextSeq++,
        sessionId,
        sourceId: source.id,
        excerpt: input.excerpt,
        excerptHash,
        excerptOrigin: input.excerptOrigin,
        evidenceClass: input.evidenceClass,
      });
      return id;
    });
  }

  /** Rule 3 for claims. Type and status of an existing claim never change. */
  upsertClaimRows(sessionId: string, claims: readonly UpsertClaimInput[]): string[] {
    return claims.map((input) => {
      this.#requireSession(sessionId);
      const dedupeKey = normalizeKey(input.statement);
      let claim: ClaimRec | undefined;
      for (const existing of this.#tables.claims.values()) {
        if (existing.sessionId === sessionId && existing.dedupeKey === dedupeKey) claim = existing;
      }
      if (claim === undefined) {
        claim = {
          id: this.newId(),
          sessionId,
          dedupeKey,
          statement: input.statement,
          claimType: input.claimType,
          minIndependentSources: input.minIndependentSources,
          auditStatus: "needs_review",
        };
        this.#tables.claims.set(claim.id, claim);
      }
      for (const evidenceId of input.evidenceIds) {
        const evidence = this.resolve(this.#tables.evidence, sessionId, evidenceId);
        this.link(this.#tables.claimEvidence, sessionId, claim, evidence, { stance: "supports" });
      }
      return claim.id;
    });
  }

  /** Embedded evidence and claims of one unit. Claims link to the unit's evidence by index. */
  upsertEmbedded(
    sessionId: string,
    evidence: readonly EvidenceInput[],
    claims: readonly ClaimInput[],
  ): { readonly evidenceIds: string[]; readonly claimIds: string[] } {
    const evidenceIds = this.upsertEvidenceRows(sessionId, evidence);
    const claimIds = this.upsertClaimRows(
      sessionId,
      claims.map((claim) => ({
        statement: claim.statement,
        claimType: claim.claimType,
        minIndependentSources: claim.minIndependentSources,
        evidenceIds: claim.evidence.map((index) => {
          const id = evidenceIds[index];
          if (id === undefined) throw new EvidenceDataError("INVALID_UNIT");
          return id;
        }),
      })),
    );
    return { evidenceIds, claimIds };
  }

  /** Rule 6. Returns without a change for a lower or equal sequence or a completed checkpoint. */
  saveCheckpoint(sessionId: string, checkpoint: StageCheckpoint): void {
    this.#requireSession(sessionId);
    const key = checkpointKey(sessionId, checkpoint.stage);
    const existing = this.#tables.checkpoints.get(key);
    if (existing === undefined) {
      this.#tables.checkpoints.set(key, {
        sessionId,
        stage: checkpoint.stage,
        checkpoint: structuredClone(checkpoint),
        isComplete: false,
        corrupt: false,
      });
      return;
    }
    if (existing.isComplete || existing.checkpoint.sequence >= checkpoint.sequence) return;
    existing.checkpoint = structuredClone(checkpoint);
    existing.corrupt = false;
  }

  // --- rules 4 and 5 -----------------------------------------------------

  #assertInvariants(): void {
    for (const claim of this.#tables.claims.values()) {
      if (claim.auditStatus !== "verified") continue;
      if (claim.claimType !== "fact") throw new EvidenceDataError("VERIFIED_NOT_FACT");
      if (!this.#hasAccessibleSupport(claim.id)) {
        throw new EvidenceDataError("VERIFIED_WITHOUT_SUPPORT");
      }
    }
  }

  #hasAccessibleSupport(claimId: string): boolean {
    for (const link of this.#tables.claimEvidence.values()) {
      if (link.left !== claimId || link.stance !== "supports") continue;
      const evidence = this.#tables.evidence.get(link.right);
      const source =
        evidence === undefined ? undefined : this.#tables.sources.get(evidence.sourceId);
      if (
        evidence?.excerptOrigin === "extracted_content" &&
        source?.accessibility === "accessible"
      ) {
        return true;
      }
    }
    return false;
  }

  requireSession(sessionId: string): void {
    this.#requireSession(sessionId);
  }

  #requireSession(sessionId: string): void {
    if (!this.#sessions.has(sessionId)) throw new EvidenceDataError("SESSION_NOT_FOUND");
  }
}

// The core tsconfig has no DOM or Node lib; the test runtime provides structuredClone.
declare const structuredClone: <T>(value: T) => T;
