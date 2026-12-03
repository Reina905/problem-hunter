import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  applyMigrationFile,
  provisionDatabaseBeforeMigration,
  provisionTestDatabase,
  seedResearchChain,
} from "./helpers.ts";
import type { SeededResearch, TestDatabase } from "./helpers.ts";

const UNIQUE_VIOLATION = "23505";
const CHECK_VIOLATION = "23514";
const FOREIGN_KEY_VIOLATION = "23503";
const NOT_NULL_VIOLATION = "23502";

const SCHEMA_MIGRATION = "20261205000000_evidence_opportunities_schema.sql";

type Statement = readonly [sql: string, params?: readonly unknown[]];

describe("evidence and opportunities constraints (fully migrated database)", () => {
  let db: TestDatabase;
  let s: SeededResearch;
  let other: SeededResearch;

  /**
   * Runs the statements in one rolled-back transaction with the status-write flag on
   * (the status guards are covered by the invariants test) and returns the SQLSTATE of
   * the first failure, or undefined when every statement succeeded.
   */
  async function sqlState(...statements: Statement[]): Promise<string | undefined> {
    await db.client.query("BEGIN");
    try {
      await db.client.query("SELECT set_config('ph.status_write', 'on', true)");
      for (const [sql, params] of statements) await db.client.query(sql, [...(params ?? [])]);
      return undefined;
    } catch (error) {
      return (error as { code?: string }).code;
    } finally {
      await db.client.query("ROLLBACK");
    }
  }

  beforeAll(async () => {
    db = await provisionTestDatabase();
    s = await seedResearchChain(db.client, "1");
    other = await seedResearchChain(db.client, "2");
  });

  afterAll(async () => {
    await db?.drop();
  });

  describe("composite parent keys (Req 7.1)", () => {
    it.each([
      "sources",
      "evidence_records",
      "claims",
      "pain_points",
      "competitors",
      "market_gaps",
      "market_analyses",
      "business_opportunities",
    ])("%s has UNIQUE (id, research_session_id)", async (table) => {
      const { rows } = await db.client.query<{ def: string }>(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
         WHERE conrelid = $1::regclass AND contype = 'u'`,
        [`public.${table}`],
      );
      expect(rows.map((r) => r.def)).toContain("UNIQUE (id, research_session_id)");
    });
  });

  describe("sources (Req 6.5)", () => {
    const insertSource = (status: string, url: string) =>
      [
        `INSERT INTO public.sources (research_session_id, url, canonical_url, source_type, accessibility_status)
         VALUES ($1, $2, $2, 'community', $3)`,
        [s.researchSessionId, url, status],
      ] as const;

    it("defaults accessibility_status to unchecked", async () => {
      const { rows } = await db.client.query<{ accessibility_status: string }>(
        "SELECT accessibility_status FROM public.sources WHERE id = $1",
        [s.sourceId],
      );
      expect(rows[0]?.accessibility_status).toBe("unchecked");
    });

    it("accepts the three accessibility statuses and rejects any other", async () => {
      for (const status of ["unchecked", "accessible", "inaccessible"]) {
        expect(
          await sqlState(insertSource(status, `https://example.com/${status}`)),
        ).toBeUndefined();
      }
      expect(await sqlState(insertSource("bogus", "https://example.com/bogus"))).toBe(
        CHECK_VIOLATION,
      );
    });

    it("rejects a source that duplicates itself", async () => {
      expect(
        await sqlState([
          "UPDATE public.sources SET duplicate_of_source_id = id WHERE id = $1",
          [s.sourceId],
        ]),
      ).toBe(CHECK_VIOLATION);
    });

    it("accepts a duplicate mark within a session and rejects one across sessions", async () => {
      const insertDuplicate = (originalId: string) =>
        [
          `INSERT INTO public.sources (research_session_id, url, canonical_url, source_type, duplicate_of_source_id)
           VALUES ($1, 'https://example.com/dup', 'https://example.com/dup', 'community', $2)`,
          [s.researchSessionId, originalId],
        ] as const;
      expect(await sqlState(insertDuplicate(s.sourceId))).toBeUndefined();
      expect(await sqlState(insertDuplicate(other.sourceId))).toBe(FOREIGN_KEY_VIOLATION);
    });

    it("keeps the duplicate row when its original is deleted (SET NULL on the mark only)", async () => {
      await db.client.query("BEGIN");
      try {
        const original = await db.client.query<{ id: string }>(
          `INSERT INTO public.sources (research_session_id, url, canonical_url, source_type)
           VALUES ($1, 'https://example.com/orig', 'https://example.com/orig', 'community') RETURNING id`,
          [s.researchSessionId],
        );
        const copy = await db.client.query<{ id: string }>(
          `INSERT INTO public.sources (research_session_id, url, canonical_url, source_type, duplicate_of_source_id)
           VALUES ($1, 'https://example.com/copy', 'https://example.com/copy', 'community', $2) RETURNING id`,
          [s.researchSessionId, original.rows[0]?.id],
        );
        await db.client.query("DELETE FROM public.sources WHERE id = $1", [original.rows[0]?.id]);
        const { rows } = await db.client.query<{
          duplicate_of_source_id: string | null;
          research_session_id: string;
        }>("SELECT duplicate_of_source_id, research_session_id FROM public.sources WHERE id = $1", [
          copy.rows[0]?.id,
        ]);
        expect(rows[0]).toEqual({
          duplicate_of_source_id: null,
          research_session_id: s.researchSessionId,
        });
      } finally {
        await db.client.query("ROLLBACK");
      }
    });
  });

  describe("evidence_records (Req 6.5)", () => {
    const insertEvidence = (
      sourceId: string,
      sessionId: string,
      excerpt: string,
      origin: string,
      hash: string,
    ) =>
      [
        `INSERT INTO public.evidence_records
           (source_id, research_session_id, excerpt, content_hash, excerpt_origin, excerpt_hash)
         VALUES ($1, $2, $3, 'content-hash', $4, $5)`,
        [sourceId, sessionId, excerpt, origin, hash],
      ] as const;

    it("accepts a valid row and both excerpt origins", async () => {
      expect(
        await sqlState(
          insertEvidence(s.sourceId, s.researchSessionId, "a", "extracted_content", "h-a"),
        ),
      ).toBeUndefined();
      expect(
        await sqlState(
          insertEvidence(s.sourceId, s.researchSessionId, "a", "search_snippet", "h-b"),
        ),
      ).toBeUndefined();
    });

    it("rejects an unknown excerpt origin", async () => {
      expect(
        await sqlState(insertEvidence(s.sourceId, s.researchSessionId, "a", "guess", "h-c")),
      ).toBe(CHECK_VIOLATION);
    });

    it("rejects an empty excerpt and one longer than 2000 characters", async () => {
      expect(
        await sqlState(
          insertEvidence(s.sourceId, s.researchSessionId, "", "extracted_content", "h-d"),
        ),
      ).toBe(CHECK_VIOLATION);
      expect(
        await sqlState(
          insertEvidence(
            s.sourceId,
            s.researchSessionId,
            "x".repeat(2001),
            "extracted_content",
            "h-e",
          ),
        ),
      ).toBe(CHECK_VIOLATION);
      expect(
        await sqlState(
          insertEvidence(
            s.sourceId,
            s.researchSessionId,
            "x".repeat(2000),
            "extracted_content",
            "h-f",
          ),
        ),
      ).toBeUndefined();
    });

    it("rejects a second record with the same source and excerpt hash", async () => {
      const { rows } = await db.client.query<{ excerpt_hash: string }>(
        "SELECT excerpt_hash FROM public.evidence_records WHERE id = $1",
        [s.evidenceRecordId],
      );
      expect(
        await sqlState(
          insertEvidence(
            s.sourceId,
            s.researchSessionId,
            "other",
            "extracted_content",
            rows[0]?.excerpt_hash ?? "",
          ),
        ),
      ).toBe(UNIQUE_VIOLATION);
    });

    it("rejects a record whose session differs from its source's session", async () => {
      expect(
        await sqlState(
          insertEvidence(s.sourceId, other.researchSessionId, "a", "extracted_content", "h-g"),
        ),
      ).toBe(FOREIGN_KEY_VIOLATION);
    });
  });

  describe("claims (Req 6.6, 6.10)", () => {
    const insertClaim = (dedupeKey: string, columns = "", values = "") =>
      [
        `INSERT INTO public.claims (research_session_id, statement, dedupe_key${columns})
         VALUES ($1, 'A statement.', $2${values})`,
        [s.researchSessionId, dedupeKey],
      ] as const;

    it("rejects a duplicate dedupe_key in a session and accepts it in another", async () => {
      expect(await sqlState(insertClaim("claim-1"))).toBe(UNIQUE_VIOLATION);
      expect(await sqlState(insertClaim("claim-new"))).toBeUndefined();
      // The same key in a different session is not a conflict.
      expect(
        await sqlState(insertClaim("shared"), [
          `INSERT INTO public.claims (research_session_id, statement, dedupe_key) VALUES ($1, 's', 'shared')`,
          [other.researchSessionId],
        ]),
      ).toBeUndefined();
    });

    it("requires min_independent_sources to be positive", async () => {
      expect(await sqlState(insertClaim("k0", ", min_independent_sources", ", 0"))).toBe(
        CHECK_VIOLATION,
      );
      expect(await sqlState(insertClaim("k3", ", min_independent_sources", ", 3"))).toBeUndefined();
    });

    it("permits verified only for a fact claim (Decision D5)", async () => {
      const verified = (type: string) =>
        insertClaim(`k-${type}`, ", claim_type, audit_status", `, '${type}', 'verified'`);
      expect(await sqlState(verified("fact"))).toBeUndefined();
      for (const type of ["interpretation", "estimate", "hypothesis"]) {
        expect(await sqlState(verified(type))).toBe(CHECK_VIOLATION);
      }
    });
  });

  describe("pain_points (Req 6.6)", () => {
    const insertPain = (dedupeKey: string, columns = "", values = "") =>
      [
        `INSERT INTO public.pain_points (research_session_id, title, description, dedupe_key${columns})
         VALUES ($1, 't', 'd', $2${values})`,
        [s.researchSessionId, dedupeKey],
      ] as const;

    it("rejects a duplicate dedupe_key within a session", async () => {
      expect(await sqlState(insertPain("pain-1"))).toBe(UNIQUE_VIOLATION);
      expect(await sqlState(insertPain("pain-new"))).toBeUndefined();
    });

    it("defaults validation_status to candidate and restricts it", async () => {
      const { rows } = await db.client.query<{ validation_status: string }>(
        "SELECT validation_status FROM public.pain_points WHERE id = $1",
        [s.painPointId],
      );
      expect(rows[0]?.validation_status).toBe("candidate");
      for (const status of ["validated", "weak"]) {
        expect(
          await sqlState(insertPain(`v-${status}`, ", validation_status", `, '${status}'`)),
        ).toBeUndefined();
      }
      expect(await sqlState(insertPain("v-bad", ", validation_status", ", 'bogus'"))).toBe(
        CHECK_VIOLATION,
      );
    });

    it("restricts observed_frequency, estimated_intensity, and confidence_level", async () => {
      for (const value of ["isolated", "recurring", "widespread"]) {
        expect(
          await sqlState(insertPain(`f-${value}`, ", observed_frequency", `, '${value}'`)),
        ).toBeUndefined();
      }
      expect(await sqlState(insertPain("f-bad", ", observed_frequency", ", 'often'"))).toBe(
        CHECK_VIOLATION,
      );
      for (const column of ["estimated_intensity", "confidence_level"]) {
        for (const value of ["low", "medium", "high"]) {
          expect(
            await sqlState(insertPain(`${column}-${value}`, `, ${column}`, `, '${value}'`)),
          ).toBeUndefined();
        }
        expect(await sqlState(insertPain(`${column}-bad`, `, ${column}`, ", 'extreme'"))).toBe(
          CHECK_VIOLATION,
        );
      }
    });
  });

  describe("competitors (Req 6.7)", () => {
    const insertCompetitor = (nameKey: string, columns = "", values = "") =>
      [
        `INSERT INTO public.competitors (research_session_id, name, name_key${columns})
         VALUES ($1, 'Name', $2${values})`,
        [s.researchSessionId, nameKey],
      ] as const;

    it("rejects a duplicate name_key within a session", async () => {
      expect(await sqlState(insertCompetitor("examplesoft"))).toBe(UNIQUE_VIOLATION);
      expect(await sqlState(insertCompetitor("another"))).toBeUndefined();
    });

    it("defaults pricing_status to unavailable and restricts its values", async () => {
      const { rows } = await db.client.query<{ pricing_status: string }>(
        "SELECT pricing_status FROM public.competitors WHERE id = $1",
        [s.competitorId],
      );
      expect(rows[0]?.pricing_status).toBe("unavailable");
      expect(await sqlState(insertCompetitor("p-bad", ", pricing_status", ", 'free'"))).toBe(
        CHECK_VIOLATION,
      );
    });

    it("allows documented pricing only when pricing is not null", async () => {
      expect(
        await sqlState(
          insertCompetitor("p-ok", ", pricing_status, pricing", ", 'documented', '$10/mo'"),
        ),
      ).toBeUndefined();
      expect(await sqlState(insertCompetitor("p-null", ", pricing_status", ", 'documented'"))).toBe(
        CHECK_VIOLATION,
      );
    });
  });

  describe("market_gaps, business_opportunities, market_analyses (Req 6.4, 6.8)", () => {
    it("rejects a null pain_point_id on market gaps and opportunities", async () => {
      expect(
        await sqlState([
          `INSERT INTO public.market_gaps (research_session_id, pain_point_id, description, title, dedupe_key)
           VALUES ($1, NULL, 'd', 't', 'k')`,
          [s.researchSessionId],
        ]),
      ).toBe(NOT_NULL_VIOLATION);
      expect(
        await sqlState([
          `INSERT INTO public.business_opportunities (research_session_id, pain_point_id, name, description, dedupe_key)
           VALUES ($1, NULL, 'n', 'd', 'k')`,
          [s.researchSessionId],
        ]),
      ).toBe(NOT_NULL_VIOLATION);
    });

    it("rejects a market gap without a title or dedupe_key", async () => {
      const insertGap = (title: string | null, key: string | null) =>
        [
          `INSERT INTO public.market_gaps (research_session_id, pain_point_id, description, title, dedupe_key)
           VALUES ($1, $2, 'd', $3, $4)`,
          [s.researchSessionId, s.painPointId, title, key],
        ] as const;
      expect(await sqlState(insertGap(null, "k"))).toBe(NOT_NULL_VIOLATION);
      expect(await sqlState(insertGap("t", null))).toBe(NOT_NULL_VIOLATION);
      expect(await sqlState(insertGap("t", "gap-new"))).toBeUndefined();
    });

    it("rejects a duplicate (session, pain point, dedupe_key) for gaps and opportunities", async () => {
      expect(
        await sqlState([
          `INSERT INTO public.market_gaps (research_session_id, pain_point_id, description, title, dedupe_key)
           VALUES ($1, $2, 'd', 't', 'gap-1')`,
          [s.researchSessionId, s.painPointId],
        ]),
      ).toBe(UNIQUE_VIOLATION);
      expect(
        await sqlState([
          `INSERT INTO public.business_opportunities (research_session_id, pain_point_id, name, description, dedupe_key)
           VALUES ($1, $2, 'n', 'd', 'opp-1')`,
          [s.researchSessionId, s.painPointId],
        ]),
      ).toBe(UNIQUE_VIOLATION);
    });

    it("accepts the same dedupe_key under a different pain point", async () => {
      expect(
        await sqlState(
          [
            `INSERT INTO public.pain_points (research_session_id, title, description, dedupe_key)
             VALUES ($1, 't', 'd', 'pain-2')`,
            [s.researchSessionId],
          ],
          [
            `INSERT INTO public.business_opportunities (research_session_id, pain_point_id, name, description, dedupe_key)
             SELECT $1, id, 'n', 'd', 'opp-1' FROM public.pain_points WHERE dedupe_key = 'pain-2' AND research_session_id = $1`,
            [s.researchSessionId],
          ],
        ),
      ).toBeUndefined();
    });

    it("stores a nullable persona", async () => {
      const { rows } = await db.client.query<{ persona: unknown }>(
        "SELECT persona FROM public.business_opportunities WHERE id = $1",
        [s.businessOpportunityId],
      );
      expect(rows[0]?.persona).toBeNull();
      expect(
        await sqlState([
          'UPDATE public.business_opportunities SET persona = \'{"name":"Ana"}\'::jsonb WHERE id = $1',
          [s.businessOpportunityId],
        ]),
      ).toBeUndefined();
    });

    it("rejects an opportunity or gap whose pain point belongs to another session", async () => {
      expect(
        await sqlState([
          `INSERT INTO public.business_opportunities (research_session_id, pain_point_id, name, description, dedupe_key)
           VALUES ($1, $2, 'n', 'd', 'cross')`,
          [s.researchSessionId, other.painPointId],
        ]),
      ).toBe(FOREIGN_KEY_VIOLATION);
      expect(
        await sqlState([
          `INSERT INTO public.market_gaps (research_session_id, pain_point_id, description, title, dedupe_key)
           VALUES ($1, $2, 'd', 't', 'cross')`,
          [s.researchSessionId, other.painPointId],
        ]),
      ).toBe(FOREIGN_KEY_VIOLATION);
    });

    it("allows one analysis per pain point and one session-level market context", async () => {
      expect(
        await sqlState([
          "INSERT INTO public.market_analyses (research_session_id, pain_point_id, summary) VALUES ($1, $2, 's')",
          [s.researchSessionId, s.painPointId],
        ]),
      ).toBe(UNIQUE_VIOLATION);
      const context: Statement = [
        "INSERT INTO public.market_analyses (research_session_id, pain_point_id, summary) VALUES ($1, NULL, 'context')",
        [s.researchSessionId],
      ];
      expect(await sqlState(context)).toBeUndefined();
      expect(await sqlState(context, context)).toBe(UNIQUE_VIOLATION);
    });

    it("rejects an analysis whose pain point belongs to another session", async () => {
      expect(
        await sqlState([
          "INSERT INTO public.market_analyses (research_session_id, pain_point_id, summary) VALUES ($1, $2, 's')",
          [s.researchSessionId, other.painPointId],
        ]),
      ).toBe(FOREIGN_KEY_VIOLATION);
    });
  });

  describe("opportunity_audits (Req 6.8)", () => {
    it("allows one audit per opportunity", async () => {
      expect(
        await sqlState([
          "INSERT INTO public.opportunity_audits (business_opportunity_id) VALUES ($1)",
          [s.businessOpportunityId],
        ]),
      ).toBe(UNIQUE_VIOLATION);
    });

    it("restricts confidence_level and bounds findings", async () => {
      const update = (set: string, params: readonly unknown[] = []) =>
        sqlState([
          `UPDATE public.opportunity_audits SET ${set} WHERE id = $1`,
          [s.opportunityAuditId, ...params],
        ]);
      for (const level of ["low", "medium", "high"]) {
        expect(await update(`confidence_level = '${level}'`)).toBeUndefined();
      }
      expect(await update("confidence_level = 'certain'")).toBe(CHECK_VIOLATION);
      expect(await update("findings = $2", ["x".repeat(1001)])).toBe(CHECK_VIOLATION);
      expect(await update("findings = $2", ["x".repeat(1000)])).toBeUndefined();
    });

    it("stores finding_codes as a text array that defaults to empty", async () => {
      const { rows } = await db.client.query<{ finding_codes: string[] }>(
        "SELECT finding_codes FROM public.opportunity_audits WHERE id = $1",
        [s.opportunityAuditId],
      );
      expect(rows[0]?.finding_codes).toEqual([]);
    });
  });

  describe("link tables (Req 6.2, 6.3)", () => {
    it.each([
      [
        "claim_evidence",
        "claim_id, evidence_record_id",
        (x: SeededResearch) => [x.claimId, x.evidenceRecordId],
        "'supports'",
        ", stance",
      ],
      [
        "pain_point_claims",
        "pain_point_id, claim_id",
        (x: SeededResearch) => [x.painPointId, x.claimId],
        "",
        "",
      ],
      [
        "competitor_pain_points",
        "competitor_id, pain_point_id",
        (x: SeededResearch) => [x.competitorId, x.painPointId],
        "'partial'",
        ", coverage",
      ],
      [
        "competitor_claims",
        "competitor_id, claim_id",
        (x: SeededResearch) => [x.competitorId, x.claimId],
        "",
        "",
      ],
      [
        "market_gap_claims",
        "market_gap_id, claim_id",
        (x: SeededResearch) => [x.marketGapId, x.claimId],
        "",
        "",
      ],
      [
        "opportunity_market_gaps",
        "business_opportunity_id, market_gap_id",
        (x: SeededResearch) => [x.businessOpportunityId, x.marketGapId],
        "",
        "",
      ],
      [
        "opportunity_competitors",
        "business_opportunity_id, competitor_id",
        (x: SeededResearch) => [x.businessOpportunityId, x.competitorId],
        "",
        "",
      ],
      [
        "pain_point_evidence",
        "pain_point_id, evidence_record_id",
        (x: SeededResearch) => [x.painPointId, x.evidenceRecordId],
        "",
        "",
      ],
      [
        "opportunity_claims",
        "business_opportunity_id, claim_id",
        (x: SeededResearch) => [x.businessOpportunityId, x.claimId],
        "",
        "",
      ],
    ] as const)(
      "%s rejects a duplicate pair",
      async (table, columns, ids, extraValue, extraColumn) => {
        const [first, second] = ids(s);
        const extra = extraValue ? `, ${extraValue}` : "";
        expect(
          await sqlState([
            `INSERT INTO public.${table} (research_session_id, ${columns}${extraColumn}) VALUES ($1, $2, $3${extra})`,
            [s.researchSessionId, first, second],
          ]),
        ).toBe(UNIQUE_VIOLATION);
      },
    );

    it("restricts claim_evidence.stance to supports or contradicts", async () => {
      const setStance = (stance: string) =>
        sqlState([
          "UPDATE public.claim_evidence SET stance = $2 WHERE claim_id = $1",
          [s.claimId, stance],
        ]);
      expect(await setStance("contradicts")).toBeUndefined();
      expect(await setStance("neutral")).toBe(CHECK_VIOLATION);
    });

    it("restricts competitor_pain_points.coverage and bounds the limitation note", async () => {
      const update = (set: string, params: readonly unknown[] = []) =>
        sqlState([
          `UPDATE public.competitor_pain_points SET ${set} WHERE competitor_id = $1`,
          [s.competitorId, ...params],
        ]);
      for (const coverage of ["none", "partial", "full"]) {
        expect(await update(`coverage = '${coverage}'`)).toBeUndefined();
      }
      expect(await update("coverage = 'some'")).toBe(CHECK_VIOLATION);
      expect(await update("limitation_note = $2", ["x".repeat(501)])).toBe(CHECK_VIOLATION);
      expect(await update("limitation_note = $2", ["x".repeat(500)])).toBeUndefined();
    });
  });

  describe("audience_profiles, research_limitations, stage_checkpoints (Req 6.9)", () => {
    it("allows one audience profile per session", async () => {
      expect(
        await sqlState([
          "INSERT INTO public.audience_profiles (research_session_id, summary) VALUES ($1, 'again')",
          [s.researchSessionId],
        ]),
      ).toBe(UNIQUE_VIOLATION);
    });

    const insertLimitation = (stage: string, code: string, count = 1) =>
      [
        "INSERT INTO public.research_limitations (research_session_id, stage, code, count) VALUES ($1, $2, $3, $4)",
        [s.researchSessionId, stage, code, count],
      ] as const;

    it("makes research_limitations unique per session, stage, and code", async () => {
      expect(await sqlState(insertLimitation("pain_discovery", "single_source_type"))).toBe(
        UNIQUE_VIOLATION,
      );
      expect(await sqlState(insertLimitation("pain_discovery", "stage_truncated"))).toBeUndefined();
      expect(
        await sqlState(insertLimitation("market_research", "single_source_type")),
      ).toBeUndefined();
    });

    it("restricts limitation stage, code, and count", async () => {
      expect(await sqlState(insertLimitation("completed", "stage_truncated"))).toBe(
        CHECK_VIOLATION,
      );
      expect(await sqlState(insertLimitation("pain_discovery", "made_up"))).toBe(CHECK_VIOLATION);
      expect(await sqlState(insertLimitation("pain_discovery", "stage_truncated", -1))).toBe(
        CHECK_VIOLATION,
      );
    });

    const insertCheckpoint = (stage: string, version = 1, sequence = 0) =>
      [
        `INSERT INTO public.stage_checkpoints (research_session_id, stage, version, sequence, state)
         VALUES ($1, $2, $3, $4, '{}'::jsonb)`,
        [s.researchSessionId, stage, version, sequence],
      ] as const;

    it("makes stage_checkpoints unique per session and stage", async () => {
      expect(await sqlState(insertCheckpoint("audience_research"))).toBe(UNIQUE_VIOLATION);
      expect(await sqlState(insertCheckpoint("pain_discovery"))).toBeUndefined();
    });

    it("restricts checkpoint stage, version, and sequence", async () => {
      expect(await sqlState(insertCheckpoint("pending"))).toBe(CHECK_VIOLATION);
      expect(await sqlState(insertCheckpoint("pain_discovery", 0))).toBe(CHECK_VIOLATION);
      expect(await sqlState(insertCheckpoint("pain_discovery", 1, -1))).toBe(CHECK_VIOLATION);
    });

    it("requires a checkpoint state", async () => {
      expect(
        await sqlState([
          "INSERT INTO public.stage_checkpoints (research_session_id, stage, state) VALUES ($1, 'pain_discovery', NULL)",
          [s.researchSessionId],
        ]),
      ).toBe(NOT_NULL_VIOLATION);
    });
  });
});

/** Seeds the pre-migration shape of the research chain (no Spec 05 columns or tables). */
async function seedLegacyChain(db: TestDatabase, extraPainPoints = 0) {
  const { client } = db;
  const one = async (sql: string, params: readonly unknown[] = []): Promise<string> => {
    const result = await client.query<{ id: string }>(sql, [...params]);
    const id = result.rows[0]?.id;
    if (!id) throw new Error("legacy seed failed");
    return id;
  };
  const anon = await one(
    `INSERT INTO public.anonymous_sessions (credential_hash, expires_at)
     VALUES ('legacy-hash', now() + interval '1 day') RETURNING id`,
  );
  const session = await one(
    `INSERT INTO public.research_sessions (anonymous_session_id, audience, region, languages)
     VALUES ($1, 'freelance designers', 'LATAM', ARRAY['en']) RETURNING id`,
    [anon],
  );
  const source = await one(
    `INSERT INTO public.sources (research_session_id, url, canonical_url, source_type)
     VALUES ($1, 'https://example.com/legacy', 'https://example.com/legacy', 'community') RETURNING id`,
    [session],
  );
  const evidence = await one(
    `INSERT INTO public.evidence_records (source_id, excerpt, content_hash)
     VALUES ($1, '  Invoices   take hours.  ', 'legacy-content') RETURNING id`,
    [source],
  );
  const claim = await one(
    `INSERT INTO public.claims (research_session_id, statement) VALUES ($1, 'Invoicing is slow.') RETURNING id`,
    [session],
  );
  const painPoint = await one(
    `INSERT INTO public.pain_points (research_session_id, title, description)
     VALUES ($1, 'Manual invoicing', 'By hand.') RETURNING id`,
    [session],
  );
  for (let i = 0; i < extraPainPoints; i += 1) {
    await client.query(
      `INSERT INTO public.pain_points (research_session_id, title, description) VALUES ($1, $2, 'extra')`,
      [session, `Extra ${i}`],
    );
  }
  await client.query(
    `INSERT INTO public.pain_point_evidence (pain_point_id, evidence_record_id) VALUES ($1, $2)`,
    [painPoint, evidence],
  );
  await client.query(
    `INSERT INTO public.competitors (research_session_id, name, pricing) VALUES
       ($1, '  Example   Soft ', '$10/month'), ($1, 'NoPrice', '   ')`,
    [session],
  );
  await client.query(
    `INSERT INTO public.market_analyses (research_session_id, pain_point_id, summary) VALUES ($1, $2, 'sum')`,
    [session, painPoint],
  );
  const gap = await one(
    `INSERT INTO public.market_gaps (research_session_id, pain_point_id, description)
     VALUES ($1, NULL, $2) RETURNING id`,
    [session, "  A very specific gap  "],
  );
  const opportunity = await one(
    `INSERT INTO public.business_opportunities (research_session_id, pain_point_id, name, description)
     VALUES ($1, NULL, 'InvoiceEase', 'Automates it.') RETURNING id`,
    [session],
  );
  await client.query(
    `INSERT INTO public.opportunity_claims (business_opportunity_id, claim_id) VALUES ($1, $2)`,
    [opportunity, claim],
  );
  await client.query(
    `INSERT INTO public.opportunity_audits (business_opportunity_id) VALUES ($1)`,
    [opportunity],
  );
  return { session, source, evidence, claim, painPoint, gap, opportunity };
}

const LEGACY_TABLES = [
  "sources",
  "evidence_records",
  "claims",
  "pain_points",
  "pain_point_evidence",
  "competitors",
  "market_analyses",
  "market_gaps",
  "business_opportunities",
  "opportunity_claims",
  "opportunity_audits",
] as const;

async function rowCounts(db: TestDatabase): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of LEGACY_TABLES) {
    const { rows } = await db.client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM public.${table}`,
    );
    counts[table] = Number(rows[0]?.n);
  }
  return counts;
}

describe("evidence and opportunities migration on a database that already holds data (Req 6.11)", () => {
  let db: TestDatabase;
  let ids: Awaited<ReturnType<typeof seedLegacyChain>>;
  let before: Record<string, number>;

  beforeAll(async () => {
    db = await provisionDatabaseBeforeMigration(SCHEMA_MIGRATION);
    ids = await seedLegacyChain(db);
    before = await rowCounts(db);
    await applyMigrationFile(db.client, SCHEMA_MIGRATION);
  });

  afterAll(async () => {
    await db?.drop();
  });

  it("deletes no row", async () => {
    expect(await rowCounts(db)).toEqual(before);
  });

  it("backfills the evidence session, a conservative origin, and a normalized hash", async () => {
    const { rows } = await db.client.query<{
      research_session_id: string;
      excerpt_origin: string;
      excerpt_hash: string;
    }>(
      "SELECT research_session_id, excerpt_origin, excerpt_hash FROM public.evidence_records WHERE id = $1",
      [ids.evidence],
    );
    expect(rows[0]?.research_session_id).toBe(ids.session);
    expect(rows[0]?.excerpt_origin).toBe("search_snippet");
    const expected = await db.client.query<{ h: string }>(
      "SELECT encode(sha256(convert_to('Invoices take hours.', 'UTF8')), 'hex') AS h",
    );
    expect(rows[0]?.excerpt_hash).toBe(expected.rows[0]?.h);
  });

  it("backfills dedupe keys with the row id and leaves defaults on new columns", async () => {
    const claim = await db.client.query<{
      dedupe_key: string;
      min_independent_sources: number;
      audit_status: string;
    }>(
      "SELECT dedupe_key, min_independent_sources, audit_status FROM public.claims WHERE id = $1",
      [ids.claim],
    );
    expect(claim.rows[0]).toEqual({
      dedupe_key: ids.claim,
      min_independent_sources: 1,
      audit_status: "needs_review",
    });
    const pain = await db.client.query<{ dedupe_key: string; validation_status: string }>(
      "SELECT dedupe_key, validation_status FROM public.pain_points WHERE id = $1",
      [ids.painPoint],
    );
    expect(pain.rows[0]).toEqual({ dedupe_key: ids.painPoint, validation_status: "candidate" });
    const source = await db.client.query<{ accessibility_status: string }>(
      "SELECT accessibility_status FROM public.sources WHERE id = $1",
      [ids.source],
    );
    expect(source.rows[0]?.accessibility_status).toBe("unchecked");
  });

  it("derives competitor pricing status and name keys, treating blank pricing as unavailable", async () => {
    const { rows } = await db.client.query<{
      name_key: string;
      pricing: string | null;
      pricing_status: string;
    }>("SELECT name_key, pricing, pricing_status FROM public.competitors ORDER BY name_key");
    expect(rows).toEqual([
      { name_key: "example soft", pricing: "$10/month", pricing_status: "documented" },
      { name_key: "noprice", pricing: null, pricing_status: "unavailable" },
    ]);
  });

  it("resolves a null pain_point_id from the session's only pain point (INT-1)", async () => {
    const opportunity = await db.client.query<{ pain_point_id: string; dedupe_key: string }>(
      "SELECT pain_point_id, dedupe_key FROM public.business_opportunities WHERE id = $1",
      [ids.opportunity],
    );
    expect(opportunity.rows[0]).toEqual({
      pain_point_id: ids.painPoint,
      dedupe_key: ids.opportunity,
    });
    const gap = await db.client.query<{ pain_point_id: string; title: string; dedupe_key: string }>(
      "SELECT pain_point_id, title, dedupe_key FROM public.market_gaps WHERE id = $1",
      [ids.gap],
    );
    expect(gap.rows[0]).toEqual({
      pain_point_id: ids.painPoint,
      title: "A very specific gap",
      dedupe_key: ids.gap,
    });
  });

  it("backfills research_session_id on the two existing link tables", async () => {
    for (const table of ["pain_point_evidence", "opportunity_claims"]) {
      const { rows } = await db.client.query<{ research_session_id: string }>(
        `SELECT research_session_id FROM public.${table}`,
      );
      expect(rows.map((r) => r.research_session_id)).toEqual([ids.session]);
    }
  });

  it("installs the composite keys and checks on the migrated tables", async () => {
    const { rows } = await db.client.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM pg_constraint
       WHERE conname IN ('claims_verified_is_fact', 'pain_point_evidence_pain_point_session_fk',
                         'opportunity_claims_claim_session_fk', 'evidence_records_source_session_fk')`,
    );
    expect(Number(rows[0]?.n)).toBe(4);
  });
});

describe("evidence and opportunities migration INT-1 failure path (Req 6.4)", () => {
  async function expectAbort(seedUnresolvable: (db: TestDatabase) => Promise<void>, table: string) {
    const db = await provisionDatabaseBeforeMigration(SCHEMA_MIGRATION);
    try {
      await seedUnresolvable(db);
      const before = await rowCounts(db);

      const failure = await applyMigrationFile(db.client, SCHEMA_MIGRATION).then(
        () => undefined,
        (error: unknown) => error as { code?: string; message?: string },
      );
      expect(failure?.code).toBe(NOT_NULL_VIOLATION);
      expect(failure?.message).toContain(`${table} rows have no resolvable pain_point_id`);

      // Nothing was deleted or half-applied: the whole file rolled back.
      expect(await rowCounts(db)).toEqual(before);
      const { rows } = await db.client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'evidence_records'
           AND column_name = 'research_session_id'`,
      );
      expect(rows).toEqual([]);
      const tables = await db.client.query<{ to_regclass: string | null }>(
        "SELECT to_regclass('public.claim_evidence')::text AS to_regclass",
      );
      expect(tables.rows[0]?.to_regclass).toBeNull();
    } finally {
      await db.drop();
    }
  }

  it("aborts, deleting nothing, when an opportunity cannot be tied to one pain point", async () => {
    await expectAbort(async (db) => {
      await seedLegacyChain(db, 1); // two pain points: the null is ambiguous
    }, "business_opportunities");
  });

  it("aborts, deleting nothing, when only a market gap cannot be tied to one pain point", async () => {
    await expectAbort(async (db) => {
      const ids = await seedLegacyChain(db, 1);
      // Give the opportunity an explicit pain point so only the gap stays unresolved.
      await db.client.query(
        "UPDATE public.business_opportunities SET pain_point_id = $1 WHERE id = $2",
        [ids.painPoint, ids.opportunity],
      );
    }, "market_gaps");
  });
});
