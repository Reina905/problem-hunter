import { describe, expect, it } from "vitest";
import type { StageCheckpoint } from "../application/ports/checkpoint-store.ts";
import {
  InvariantViolationError,
  PersistenceError,
} from "../application/agents/shared/checkpoint-schemas.ts";
import type { PainPointUnit } from "../application/ports/findings-store.ts";
import { excerptHash } from "../domain/evidence/excerpt-verifier.ts";
import { normalizeKey } from "../domain/evidence/text-normalize.ts";
import type { RpcClient } from "./supabase-client.ts";
import { SupabaseFindingsStore } from "./supabase-findings-store.ts";

const SECRET = "postgres://user:hunter2@db.example.com/postgres SELECT * FROM t";
const SESSION_ID = "00000000-0000-4000-8000-0000000000b1";
const SOURCE_ID = "00000000-0000-4000-8000-0000000000c1";
const PAIN_POINT_ID = "00000000-0000-4000-8000-0000000000d1";

const checkpoint: StageCheckpoint = {
  stage: "pain_discovery",
  version: 1,
  sequence: 1,
  used: { queries: 0, extractions: 0, analyses: 0, sources: 0 },
  doneKeys: [],
  attemptsSeen: 1,
  cursor: { batchIndex: 0 },
};

const unit: PainPointUnit = {
  title: "Slow  Invoicing!",
  description: "Invoices take days.",
  affectedAudience: "freelancers",
  category: "billing",
  consequences: [],
  currentSolutions: [],
  evidence: [
    {
      sourceId: SOURCE_ID,
      excerpt: "invoices   take\ndays",
      excerptOrigin: "extracted_content",
      evidenceClass: "direct",
    },
  ],
  claims: [
    {
      statement: "Invoices Take Days.",
      claimType: "fact",
      minIndependentSources: 1,
      evidence: [0],
    },
  ],
};

function fakeClient(data: unknown): {
  client: RpcClient;
  calls: { name: string; args: Record<string, unknown> }[];
} {
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  return {
    calls,
    client: {
      rpc: (name, args) => {
        calls.push({ name, args });
        return Promise.resolve({ data, error: null });
      },
    },
  };
}

const errorClient = (code: string): RpcClient => ({
  rpc: () => Promise.resolve({ data: null, error: { code, message: SECRET } as never }),
});

describe("SupabaseFindingsStore payloads", () => {
  it("sends keys computed in TypeScript and no session id inside the payload", async () => {
    const { client, calls } = fakeClient(PAIN_POINT_ID);
    const result = await new SupabaseFindingsStore(client).persistPainPointUnit(
      SESSION_ID,
      unit,
      checkpoint,
    );
    expect(result).toEqual({ painPointId: PAIN_POINT_ID });
    const call = calls[0];
    expect(call?.name).toBe("persist_pain_point_unit");
    expect(call?.args.p_session_id).toBe(SESSION_ID);
    const payload = call?.args.p_payload as Record<string, unknown>;
    expect(payload.dedupeKey).toBe(normalizeKey(unit.title));
    expect(payload.evidence).toEqual([
      expect.objectContaining({ excerptHash: excerptHash("invoices take days") }),
    ]);
    expect(payload.claims).toEqual([
      expect.objectContaining({ dedupeKey: normalizeKey("Invoices Take Days."), evidence: [0] }),
    ]);
    expect(JSON.stringify(payload)).not.toContain(SESSION_ID);
  });

  it("rejects a unit that carries a session identifier before calling the database", async () => {
    const { client, calls } = fakeClient(PAIN_POINT_ID);
    const forged = { ...unit, researchSessionId: SESSION_ID } as unknown as PainPointUnit;
    await expect(
      new SupabaseFindingsStore(client).persistPainPointUnit(SESSION_ID, forged, checkpoint),
    ).rejects.toBeInstanceOf(PersistenceError);
    expect(calls).toHaveLength(0);
  });

  it("derives the competitor name key and the hypothesis dedupe keys", async () => {
    const competitor = fakeClient(PAIN_POINT_ID);
    await new SupabaseFindingsStore(competitor.client).persistCompetitorUnit(
      SESSION_ID,
      {
        name: "Acme, Inc.",
        competitorType: "direct",
        websiteUrl: null,
        features: [],
        businessModel: null,
        limitations: [],
        pricingStatus: "unavailable",
        pricing: null,
        painPointLinks: [
          {
            painPointId: PAIN_POINT_ID,
            coverage: "partial",
            limitationNote: null,
            analysisSummary: null,
          },
        ],
        evidence: [],
        claims: [],
      },
      checkpoint,
    );
    expect((competitor.calls[0]?.args.p_payload as Record<string, unknown>).nameKey).toBe(
      normalizeKey("Acme, Inc."),
    );
  });
});

describe("SupabaseFindingsStore errors", () => {
  it("maps constraint 23514 to InvariantViolationError without leaking the driver message", async () => {
    const error = await new SupabaseFindingsStore(errorClient("23514"))
      .recordLimitations(SESSION_ID, "pain_discovery", [])
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvariantViolationError);
    expect(JSON.stringify(error) + String((error as Error).message)).not.toContain("hunter2");
  });

  it("maps other failures to PersistenceError with the SQLSTATE only", async () => {
    const error = await new SupabaseFindingsStore(errorClient("P0002"))
      .persistPainPointUnit(SESSION_ID, unit, checkpoint)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PersistenceError);
    expect((error as PersistenceError).code).toBe("P0002");
    expect(String((error as Error).message)).not.toContain("hunter2");
  });

  it("normalizes a thrown driver error", async () => {
    const client: RpcClient = { rpc: () => Promise.reject(new Error(SECRET)) };
    const error = await new SupabaseFindingsStore(client)
      .persistPainPointUnit(SESSION_ID, unit, checkpoint)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PersistenceError);
    expect(String((error as Error).message)).not.toContain("hunter2");
  });

  it("rejects an unexpected result shape without returning its content", async () => {
    const { client } = fakeClient({ secretRow: SECRET });
    const error = await new SupabaseFindingsStore(client)
      .persistPainPointUnit(SESSION_ID, unit, checkpoint)
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PersistenceError);
    expect(String((error as Error).message)).not.toContain("hunter2");
  });
});

describe("SupabaseFindingsStore.loadFindings", () => {
  it("merges competitors across pain points and reads commercial support", async () => {
    const OPP = "00000000-0000-4000-8000-0000000000e1";
    const COMP = "00000000-0000-4000-8000-0000000000f1";
    const PP2 = "00000000-0000-4000-8000-0000000000d2";
    const claim = {
      claimId: "00000000-0000-4000-8000-000000000a01",
      statement: "s",
      claimType: "fact",
      auditStatus: "verified",
      minIndependentSources: 1,
    };
    const competitorRow = (painPointId: string) => ({
      competitorId: COMP,
      painPointId,
      name: "Acme",
      pricingStatus: "unavailable",
      limitations: [],
      coverage: "partial",
      claims: [claim],
    });
    const responses: Record<string, unknown> = {
      read_overview: {
        audienceProfile: null,
        painPoints: [
          {
            painPointId: PAIN_POINT_ID,
            title: "t",
            description: "d",
            category: "c",
            validationStatus: "validated",
            observedFrequency: "recurring",
            estimatedIntensity: null,
            claims: [claim],
            evidence: [
              { evidenceClass: "direct", source: { sourceId: SOURCE_ID, sourceType: "community" } },
              { evidenceClass: "direct", source: { sourceId: SOURCE_ID, sourceType: "community" } },
            ],
          },
        ],
      },
      read_market_analysis: {
        analyses: [
          {
            painPointId: PAIN_POINT_ID,
            competitors: [competitorRow(PAIN_POINT_ID)],
            marketGaps: [],
          },
          { painPointId: PP2, competitors: [competitorRow(PP2)], marketGaps: [] },
        ],
      },
      read_opportunities: {
        opportunities: [{ opportunityId: OPP, painPointId: PAIN_POINT_ID, name: "o" }],
      },
      read_opportunity_detail: {
        marketGaps: [],
        competitors: [{ competitorId: COMP }],
        claims: [claim],
        evidence: [
          { evidenceId: "00000000-0000-4000-8000-000000000b01", evidenceClass: "commercial" },
        ],
      },
      read_evidence_page: {
        items: [{ evidenceClass: "commercial", stance: "supports" }],
        nextCursor: null,
      },
    };
    const client: RpcClient = {
      rpc: (name) => Promise.resolve({ data: responses[name] ?? null, error: null }),
    };
    const snapshot = await new SupabaseFindingsStore(client).loadFindings(SESSION_ID);
    expect(snapshot.painPoints[0]?.supportingSources).toEqual([
      { sourceId: SOURCE_ID, sourceType: "community" },
    ]);
    expect(snapshot.competitors).toHaveLength(1);
    expect(snapshot.competitors[0]?.painPointLinks.map((link) => link.painPointId)).toEqual([
      PAIN_POINT_ID,
      PP2,
    ]);
    expect(snapshot.opportunities[0]?.hasCommercialSupport).toBe(true);
    expect(snapshot.opportunities[0]?.competitorIds).toEqual([COMP]);
  });
});
