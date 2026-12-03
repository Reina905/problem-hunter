import {
  AuditStatusSchema,
  ClaimTypeSchema,
  CoverageSchema,
  LevelSchema,
  ObservedFrequencySchema,
  PricingStatusSchema,
  SourceTypeSchema,
  ValidationStatusSchema,
} from "@problem-hunter/contracts";
import { z } from "zod";
import {
  InvariantViolationError,
  PersistenceError,
  StageCheckpointSchema,
} from "../application/agents/shared/checkpoint-schemas.ts";
import type { StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import type { EvidenceInput } from "../application/ports/evidence-store.ts";
import {
  AudienceUnitSchema,
  CompetitorUnitSchema,
  MarketContextUnitSchema,
  MarketGapUnitSchema,
  OpportunityAuditUnitSchema,
  OpportunityUnitSchema,
  PainPointUnitSchema,
  ScoresUnitSchema,
  ValidationUnitSchema,
} from "../application/ports/findings-store.ts";
import type {
  AudienceUnit,
  CompetitorUnit,
  FindingsSnapshot,
  FindingsStore,
  LimitationRecord,
  MarketContextUnit,
  MarketGapUnit,
  OpportunityAuditUnit,
  OpportunityUnit,
  PainPointUnit,
  ScoresUnit,
  SnapshotClaim,
  SnapshotCompetitor,
  SnapshotMarketGap,
  SnapshotOpportunity,
  SnapshotPainPoint,
  ValidationUnit,
} from "../application/ports/findings-store.ts";
import type { ResearchStage } from "../application/ports/stage-scheduler.ts";
import { excerptHash } from "../domain/evidence/excerpt-verifier.ts";
import { normalizeKey } from "../domain/evidence/text-normalize.ts";
import { callRpc, DatabaseError, type RpcClient } from "./supabase-client.ts";

const CONSTRAINT_CHECK_VIOLATION = "23514";
/** Evidence page size used while reading the commercial support of an Opportunity. */
const EVIDENCE_PAGE_SIZE = 100;
/** Hard bound on the pages read for one Opportunity (100 x 20 = 2000 evidence records). */
const EVIDENCE_PAGE_LIMIT = 20;

/** Result shapes of the database functions. Every result is validated before use. */
const idSchema = z.string().uuid();

const claimRowSchema = z.object({
  claimId: z.string().uuid(),
  statement: z.string(),
  claimType: ClaimTypeSchema,
  auditStatus: AuditStatusSchema,
  minIndependentSources: z.number().int().positive(),
});

const evidenceRowSchema = z.object({
  evidenceClass: z.string(),
  source: z
    .object({ sourceId: z.string().uuid(), sourceType: SourceTypeSchema })
    .passthrough()
    .nullable(),
});

const painPointRowSchema = z.object({
  painPointId: z.string().uuid(),
  title: z.string(),
  description: z.string(),
  category: z.string(),
  validationStatus: ValidationStatusSchema,
  observedFrequency: ObservedFrequencySchema.nullable(),
  estimatedIntensity: LevelSchema.nullable(),
  claims: z.array(claimRowSchema),
  evidence: z.array(evidenceRowSchema),
});

const overviewSchema = z.object({
  audienceProfile: z.unknown(),
  painPoints: z.array(painPointRowSchema),
});

const competitorRowSchema = z.object({
  competitorId: z.string().uuid(),
  painPointId: z.string().uuid(),
  name: z.string(),
  pricingStatus: PricingStatusSchema,
  limitations: z.array(z.string()),
  coverage: CoverageSchema,
  claims: z.array(claimRowSchema),
});

const marketGapRowSchema = z.object({
  marketGapId: z.string().uuid(),
  painPointId: z.string().uuid(),
  title: z.string(),
  description: z.string(),
  claims: z.array(claimRowSchema),
});

const marketAnalysisSchema = z.object({
  analyses: z.array(
    z.object({
      painPointId: z.string().uuid(),
      competitors: z.array(competitorRowSchema),
      marketGaps: z.array(marketGapRowSchema),
    }),
  ),
});

const opportunitiesSchema = z.object({
  opportunities: z.array(
    z.object({
      opportunityId: z.string().uuid(),
      painPointId: z.string().uuid(),
      name: z.string(),
    }),
  ),
});

const opportunityDetailSchema = z
  .object({
    marketGaps: z.array(z.object({ marketGapId: z.string().uuid() })),
    competitors: z.array(z.object({ competitorId: z.string().uuid() })),
    claims: z.array(claimRowSchema),
    evidence: z.array(
      z.object({ evidenceId: z.string().uuid(), evidenceClass: z.string() }).passthrough(),
    ),
  })
  .nullable();

const evidencePageSchema = z.object({
  items: z.array(
    z.object({
      evidenceClass: z.string(),
      stance: z.enum(["supports", "contradicts"]).nullable(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

/**
 * FindingsStore over the `persist_*` database functions of migration
 * 20261205000200. Every `persist*` call is one database function call, so the unit
 * and its checkpoint commit in one transaction.
 *
 * The Domain_Layer computes every key the database stores (dedupe keys, name keys, and
 * excerpt hashes), so TypeScript and the database never disagree on a normalized key.
 * The session id is a separate argument. A unit is parsed with its strict schema first,
 * so an Agent_Output cannot smuggle a session identifier into a payload, and the
 * database derives each link's session from the parent row it resolves in that session.
 *
 * Failures become PersistenceError or InvariantViolationError. Neither carries SQL
 * text, connection details, or row contents.
 */
export class SupabaseFindingsStore implements FindingsStore {
  readonly #client: RpcClient;

  constructor(client: RpcClient) {
    this.#client = client;
  }

  async persistAudienceProfile(
    sessionId: string,
    unit: AudienceUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    const payload = parseUnit(AudienceUnitSchema, unit);
    await this.#call("persist_audience_profile", sessionId, payload, checkpoint);
  }

  async persistPainPointUnit(
    sessionId: string,
    unit: PainPointUnit,
    checkpoint: StageCheckpoint,
  ): Promise<{ readonly painPointId: string }> {
    const parsed = parseUnit(PainPointUnitSchema, unit);
    const data = await this.#call(
      "persist_pain_point_unit",
      sessionId,
      {
        ...embedded(parsed),
        ...parsedWithoutEmbedded(parsed),
        dedupeKey: normalizeKey(parsed.title),
      },
      checkpoint,
    );
    return { painPointId: idResult("persist_pain_point_unit", data) };
  }

  async persistValidationUnit(
    sessionId: string,
    unit: ValidationUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    const parsed = parseUnit(ValidationUnitSchema, unit);
    await this.#call(
      "persist_validation_unit",
      sessionId,
      { ...parsedWithoutEmbedded(parsed), ...embedded(parsed) },
      checkpoint,
    );
  }

  async persistCompetitorUnit(
    sessionId: string,
    unit: CompetitorUnit,
    checkpoint: StageCheckpoint,
  ): Promise<{ readonly competitorId: string }> {
    const parsed = parseUnit(CompetitorUnitSchema, unit);
    const data = await this.#call(
      "persist_competitor_unit",
      sessionId,
      { ...parsedWithoutEmbedded(parsed), ...embedded(parsed), nameKey: normalizeKey(parsed.name) },
      checkpoint,
    );
    return { competitorId: idResult("persist_competitor_unit", data) };
  }

  async persistMarketContext(
    sessionId: string,
    unit: MarketContextUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    const parsed = parseUnit(MarketContextUnitSchema, unit);
    await this.#call(
      "persist_market_context",
      sessionId,
      { ...parsedWithoutEmbedded(parsed), ...embedded(parsed) },
      checkpoint,
    );
  }

  async persistMarketGapUnit(
    sessionId: string,
    unit: MarketGapUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    const parsed = parseUnit(MarketGapUnitSchema, unit);
    await this.#call(
      "persist_market_gap_unit",
      sessionId,
      {
        ...parsedWithoutEmbedded(parsed),
        ...embedded(parsed),
        dedupeKey: normalizeKey(parsed.title),
      },
      checkpoint,
    );
  }

  async persistOpportunityUnit(
    sessionId: string,
    unit: OpportunityUnit,
    checkpoint: StageCheckpoint,
  ): Promise<{ readonly opportunityId: string }> {
    const parsed = parseUnit(OpportunityUnitSchema, unit);
    const data = await this.#call(
      "persist_opportunity_unit",
      sessionId,
      {
        ...parsed,
        hypotheses: parsed.hypotheses.map((hypothesis) => ({
          statement: hypothesis.statement,
          claimType: hypothesis.claimType,
          dedupeKey: normalizeKey(hypothesis.statement),
        })),
        dedupeKey: normalizeKey(parsed.name),
      },
      checkpoint,
    );
    return { opportunityId: idResult("persist_opportunity_unit", data) };
  }

  async persistScoresUnit(
    sessionId: string,
    unit: ScoresUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    await this.#call(
      "persist_scores_unit",
      sessionId,
      parseUnit(ScoresUnitSchema, unit),
      checkpoint,
    );
  }

  async persistOpportunityAudit(
    sessionId: string,
    unit: OpportunityAuditUnit,
    checkpoint: StageCheckpoint,
  ): Promise<void> {
    await this.#call(
      "persist_opportunity_audit",
      sessionId,
      parseUnit(OpportunityAuditUnitSchema, unit),
      checkpoint,
    );
  }

  async recordLimitations(
    sessionId: string,
    stage: ResearchStage,
    limitations: readonly LimitationRecord[],
  ): Promise<void> {
    await this.#rpc("record_research_limitations", {
      p_session_id: sessionId,
      p_stage: stage,
      p_items: limitations.map((item) => ({ code: item.code, count: item.count })),
    });
  }

  async loadFindings(sessionId: string): Promise<FindingsSnapshot> {
    const overview = parseResult(
      "read_overview",
      overviewSchema,
      await this.#rpc("read_overview", { p_session_id: sessionId }),
    );
    const analyses = parseResult(
      "read_market_analysis",
      marketAnalysisSchema,
      await this.#rpc("read_market_analysis", { p_session_id: sessionId, p_pain_point_id: null }),
    ).analyses;
    const cards = parseResult(
      "read_opportunities",
      opportunitiesSchema,
      await this.#rpc("read_opportunities", { p_session_id: sessionId, p_pain_point_id: null }),
    ).opportunities;

    const audienceProfile =
      overview.audienceProfile === null || overview.audienceProfile === undefined
        ? null
        : parseResult("read_overview", AudienceUnitSchema, overview.audienceProfile);

    const opportunities: SnapshotOpportunity[] = [];
    for (const card of cards) {
      const detail = parseResult(
        "read_opportunity_detail",
        opportunityDetailSchema,
        await this.#rpc("read_opportunity_detail", {
          p_session_id: sessionId,
          p_opportunity_id: card.opportunityId,
        }),
      );
      if (detail === null) continue;
      opportunities.push({
        opportunityId: card.opportunityId,
        painPointId: card.painPointId,
        name: card.name,
        marketGapIds: detail.marketGaps.map((gap) => gap.marketGapId),
        competitorIds: detail.competitors.map((competitor) => competitor.competitorId),
        claims: detail.claims.map(toSnapshotClaim),
        hasCommercialSupport: detail.evidence.some((item) => item.evidenceClass === "commercial")
          ? await this.#hasSupportingCommercialEvidence(sessionId, card.opportunityId)
          : false,
      });
    }

    return {
      audienceProfile,
      painPoints: overview.painPoints.map(toSnapshotPainPoint),
      competitors: mergeCompetitors(analyses),
      marketGaps: mergeMarketGaps(analyses),
      opportunities,
    };
  }

  /**
   * True when an Evidence record of commercial class supports a Claim of the
   * Opportunity. The database reports `contradicts` when any link of the record
   * contradicts, so a record that both supports and contradicts is not counted.
   * That can only withhold commercial scores, never grant them (Requirement 18.11).
   */
  async #hasSupportingCommercialEvidence(
    sessionId: string,
    opportunityId: string,
  ): Promise<boolean> {
    let cursor: string | null = null;
    for (let page = 0; page < EVIDENCE_PAGE_LIMIT; page += 1) {
      const result: z.infer<typeof evidencePageSchema> = parseResult(
        "read_evidence_page",
        evidencePageSchema,
        await this.#rpc("read_evidence_page", {
          p_session_id: sessionId,
          p_kind: "opportunity",
          p_filter_id: opportunityId,
          p_limit: EVIDENCE_PAGE_SIZE,
          p_cursor: cursor,
        }),
      );
      if (
        result.items.some(
          (item) => item.evidenceClass === "commercial" && item.stance === "supports",
        )
      ) {
        return true;
      }
      if (result.nextCursor === null) return false;
      cursor = result.nextCursor;
    }
    return false;
  }

  async #call(
    name: string,
    sessionId: string,
    payload: unknown,
    checkpoint: StageCheckpoint,
  ): Promise<unknown> {
    const parsedCheckpoint = StageCheckpointSchema.safeParse(checkpoint);
    if (!parsedCheckpoint.success) throw new PersistenceError("INVALID");
    return await this.#rpc(name, {
      p_session_id: sessionId,
      p_payload: payload,
      p_checkpoint: parsedCheckpoint.data,
    });
  }

  async #rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    try {
      return await callRpc(this.#client, name, args);
    } catch (error) {
      if (error instanceof DatabaseError) {
        if (error.code === CONSTRAINT_CHECK_VIOLATION) throw new InvariantViolationError();
        throw new PersistenceError(error.code ?? "unknown");
      }
      throw new PersistenceError("unknown");
    }
  }
}

export function makeSupabaseFindingsStore(client: RpcClient): SupabaseFindingsStore {
  return new SupabaseFindingsStore(client);
}

/** Rejects a unit that carries an unknown key, such as a session identifier. */
function parseUnit<T>(schema: z.ZodType<T>, unit: unknown): T {
  const parsed = schema.safeParse(unit);
  if (!parsed.success) throw new PersistenceError("INVALID");
  return parsed.data;
}

function parseResult<T>(operation: string, schema: z.ZodType<T>, data: unknown): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw resultError(operation);
  return parsed.data;
}

/** A database function returned an unexpected shape. Carries no returned content. */
function resultError(_operation: string): PersistenceError {
  return new PersistenceError("RESULT");
}

function idResult(operation: string, data: unknown): string {
  const parsed = idSchema.safeParse(data);
  if (!parsed.success) throw resultError(operation);
  return parsed.data;
}

interface EmbeddedInput {
  readonly evidence: readonly EvidenceInput[];
  readonly claims: readonly {
    readonly statement: string;
    readonly claimType: string;
    readonly minIndependentSources: number;
    readonly evidence: readonly number[];
  }[];
}

/** The evidence and claim arrays with the keys the Domain_Layer computes. */
function embedded(unit: EmbeddedInput): {
  readonly evidence: readonly Record<string, unknown>[];
  readonly claims: readonly Record<string, unknown>[];
} {
  return {
    evidence: unit.evidence.map((item) => ({
      sourceId: item.sourceId,
      excerpt: item.excerpt,
      excerptOrigin: item.excerptOrigin,
      evidenceClass: item.evidenceClass,
      excerptHash: excerptHash(item.excerpt),
    })),
    claims: unit.claims.map((claim) => ({
      statement: claim.statement,
      claimType: claim.claimType,
      minIndependentSources: claim.minIndependentSources,
      dedupeKey: normalizeKey(claim.statement),
      evidence: claim.evidence,
    })),
  };
}

/** Every unit field except the embedded arrays, which `embedded` replaces. */
function parsedWithoutEmbedded<T extends object>(unit: T): Omit<T, "evidence" | "claims"> {
  const {
    evidence: _evidence,
    claims: _claims,
    ...rest
  } = unit as T & {
    evidence?: unknown;
    claims?: unknown;
  };
  return rest as Omit<T, "evidence" | "claims">;
}

function toSnapshotClaim(row: z.infer<typeof claimRowSchema>): SnapshotClaim {
  return {
    claimId: row.claimId,
    statement: row.statement,
    claimType: row.claimType,
    auditStatus: row.auditStatus,
    minIndependentSources: row.minIndependentSources,
  };
}

function toSnapshotPainPoint(row: z.infer<typeof painPointRowSchema>): SnapshotPainPoint {
  const sources = new Map<
    string,
    { sourceId: string; sourceType: SnapshotPainPoint["supportingSources"][number]["sourceType"] }
  >();
  for (const item of row.evidence) {
    if (item.source !== null) {
      sources.set(item.source.sourceId, {
        sourceId: item.source.sourceId,
        sourceType: item.source.sourceType,
      });
    }
  }
  return {
    painPointId: row.painPointId,
    title: row.title,
    description: row.description,
    category: row.category,
    validationStatus: row.validationStatus,
    observedFrequency: row.observedFrequency,
    estimatedIntensity: row.estimatedIntensity,
    claims: row.claims.map(toSnapshotClaim),
    supportingSources: [...sources.values()],
  };
}

type Analyses = z.infer<typeof marketAnalysisSchema>["analyses"];

/** A Competitor is listed once per pain point it addresses; fold them into one entry. */
function mergeCompetitors(analyses: Analyses): SnapshotCompetitor[] {
  const merged = new Map<
    string,
    {
      competitorId: string;
      name: string;
      pricingStatus: SnapshotCompetitor["pricingStatus"];
      limitations: readonly string[];
      painPointLinks: {
        painPointId: string;
        coverage: SnapshotCompetitor["painPointLinks"][number]["coverage"];
      }[];
      claims: readonly SnapshotClaim[];
    }
  >();
  for (const analysis of analyses) {
    for (const row of analysis.competitors) {
      let entry = merged.get(row.competitorId);
      if (entry === undefined) {
        entry = {
          competitorId: row.competitorId,
          name: row.name,
          pricingStatus: row.pricingStatus,
          limitations: row.limitations,
          painPointLinks: [],
          claims: row.claims.map(toSnapshotClaim),
        };
        merged.set(row.competitorId, entry);
      }
      if (!entry.painPointLinks.some((link) => link.painPointId === row.painPointId)) {
        entry.painPointLinks.push({ painPointId: row.painPointId, coverage: row.coverage });
      }
    }
  }
  return [...merged.values()];
}

function mergeMarketGaps(analyses: Analyses): SnapshotMarketGap[] {
  const gaps = new Map<string, SnapshotMarketGap>();
  for (const analysis of analyses) {
    for (const row of analysis.marketGaps) {
      if (gaps.has(row.marketGapId)) continue;
      gaps.set(row.marketGapId, {
        marketGapId: row.marketGapId,
        painPointId: row.painPointId,
        title: row.title,
        description: row.description,
        claims: row.claims.map(toSnapshotClaim),
      });
    }
  }
  return [...gaps.values()];
}
