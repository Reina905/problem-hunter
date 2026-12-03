import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { provisionTestDatabase, seedResearchChain } from "./helpers.ts";
import type { SeededResearch, TestDatabase } from "./helpers.ts";

const FOREIGN_KEY_VIOLATION = "23503";

type ParentKind = "claim" | "evidence" | "painPoint" | "competitor" | "marketGap" | "opportunity";

interface LinkTable {
  readonly table: string;
  readonly firstColumn: string;
  readonly firstKind: ParentKind;
  readonly secondColumn: string;
  readonly secondKind: ParentKind;
  /** Extra column values the link table requires (literal SQL, no user input). */
  readonly extraColumns?: Readonly<Record<string, string>>;
}

const LINK_TABLES: readonly LinkTable[] = [
  {
    table: "claim_evidence",
    firstColumn: "claim_id",
    firstKind: "claim",
    secondColumn: "evidence_record_id",
    secondKind: "evidence",
    extraColumns: { stance: "'supports'" },
  },
  {
    table: "pain_point_claims",
    firstColumn: "pain_point_id",
    firstKind: "painPoint",
    secondColumn: "claim_id",
    secondKind: "claim",
  },
  {
    table: "competitor_pain_points",
    firstColumn: "competitor_id",
    firstKind: "competitor",
    secondColumn: "pain_point_id",
    secondKind: "painPoint",
    extraColumns: { coverage: "'partial'" },
  },
  {
    table: "competitor_claims",
    firstColumn: "competitor_id",
    firstKind: "competitor",
    secondColumn: "claim_id",
    secondKind: "claim",
  },
  {
    table: "market_gap_claims",
    firstColumn: "market_gap_id",
    firstKind: "marketGap",
    secondColumn: "claim_id",
    secondKind: "claim",
  },
  {
    table: "opportunity_market_gaps",
    firstColumn: "business_opportunity_id",
    firstKind: "opportunity",
    secondColumn: "market_gap_id",
    secondKind: "marketGap",
  },
  {
    table: "opportunity_competitors",
    firstColumn: "business_opportunity_id",
    firstKind: "opportunity",
    secondColumn: "competitor_id",
    secondKind: "competitor",
  },
  {
    table: "pain_point_evidence",
    firstColumn: "pain_point_id",
    firstKind: "painPoint",
    secondColumn: "evidence_record_id",
    secondKind: "evidence",
  },
  {
    table: "opportunity_claims",
    firstColumn: "business_opportunity_id",
    firstKind: "opportunity",
    secondColumn: "claim_id",
    secondKind: "claim",
  },
];

type ParentIds = Record<ParentKind, string>;

function seededParents(seeded: SeededResearch): ParentIds {
  return {
    claim: seeded.claimId,
    evidence: seeded.evidenceRecordId,
    painPoint: seeded.painPointId,
    competitor: seeded.competitorId,
    marketGap: seeded.marketGapId,
    opportunity: seeded.businessOpportunityId,
  };
}

async function insertId(
  db: TestDatabase,
  sql: string,
  params: readonly unknown[],
): Promise<string> {
  const result = await db.client.query<{ id: string }>(sql, [...params]);
  const row = result.rows[0];
  if (!row) throw new Error("Insert returned no row");
  return row.id;
}

/** A second parent of every kind in the same session, so new link rows never hit a unique key. */
async function seedExtraParents(db: TestDatabase, seeded: SeededResearch): Promise<ParentIds> {
  const session = seeded.researchSessionId;
  const claim = await insertId(
    db,
    `INSERT INTO public.claims (research_session_id, statement, dedupe_key)
     VALUES ($1, 'A second claim.', 'claim-extra') RETURNING id`,
    [session],
  );
  const evidence = await insertId(
    db,
    `INSERT INTO public.evidence_records
       (source_id, research_session_id, excerpt, content_hash, excerpt_origin, excerpt_hash)
     VALUES ($1, $2, 'A second excerpt.', 'extra-content-hash', 'extracted_content', 'extra-excerpt-hash')
     RETURNING id`,
    [seeded.sourceId, session],
  );
  const painPoint = await insertId(
    db,
    `INSERT INTO public.pain_points (research_session_id, title, description, dedupe_key)
     VALUES ($1, 'Second pain', 'Another pain.', 'pain-extra') RETURNING id`,
    [session],
  );
  const competitor = await insertId(
    db,
    `INSERT INTO public.competitors (research_session_id, name, name_key)
     VALUES ($1, 'OtherSoft', 'othersoft') RETURNING id`,
    [session],
  );
  const marketGap = await insertId(
    db,
    `INSERT INTO public.market_gaps (research_session_id, pain_point_id, description, title, dedupe_key)
     VALUES ($1, $2, 'Another gap.', 'Another gap', 'gap-extra') RETURNING id`,
    [session, seeded.painPointId],
  );
  const opportunity = await insertId(
    db,
    `INSERT INTO public.business_opportunities
       (research_session_id, pain_point_id, name, description, dedupe_key)
     VALUES ($1, $2, 'OtherIdea', 'Another opportunity.', 'opp-extra') RETURNING id`,
    [session, seeded.painPointId],
  );
  return { claim, evidence, painPoint, competitor, marketGap, opportunity };
}

async function insertLink(
  db: TestDatabase,
  link: LinkTable,
  sessionId: string,
  firstId: string,
  secondId: string,
): Promise<void> {
  const extras = Object.entries(link.extraColumns ?? {});
  const columns = [
    "research_session_id",
    link.firstColumn,
    link.secondColumn,
    ...extras.map(([name]) => name),
  ];
  const values = ["$1", "$2", "$3", ...extras.map(([, literal]) => literal)];
  // Table and column names come from the constant list above, never from input.
  await db.client.query(
    `INSERT INTO public.${link.table} (${columns.join(", ")}) VALUES (${values.join(", ")})`,
    [sessionId, firstId, secondId],
  );
}

async function expectForeignKeyViolation(promise: Promise<unknown>): Promise<void> {
  await expect(promise).rejects.toMatchObject({ code: FOREIGN_KEY_VIOLATION });
}

describe("evidence-and-opportunities: cross-session link rejection", () => {
  let db: TestDatabase;
  let sessionA: SeededResearch;
  let sessionB: SeededResearch;
  let extraA: ParentIds;
  let parentsA: ParentIds;
  let parentsB: ParentIds;

  beforeAll(async () => {
    db = await provisionTestDatabase();
    sessionA = await seedResearchChain(db.client, "a");
    sessionB = await seedResearchChain(db.client, "b");
    extraA = await seedExtraParents(db, sessionA);
    parentsA = seededParents(sessionA);
    parentsB = seededParents(sessionB);
  });

  afterAll(async () => {
    await db?.drop();
  });

  describe.each(LINK_TABLES)("$table", (link) => {
    it("accepts a link whose row and both parents share one session", async () => {
      await insertLink(
        db,
        link,
        sessionA.researchSessionId,
        extraA[link.firstKind],
        extraA[link.secondKind],
      );
      const count = await db.client.query<{ n: string }>(
        `SELECT count(*) AS n FROM public.${link.table} WHERE research_session_id = $1`,
        [sessionA.researchSessionId],
      );
      expect(Number(count.rows[0]?.n)).toBeGreaterThanOrEqual(2);
    });

    it("rejects a link joining a parent of session A to a parent of session B", async () => {
      await expectForeignKeyViolation(
        insertLink(
          db,
          link,
          sessionA.researchSessionId,
          parentsA[link.firstKind],
          parentsB[link.secondKind],
        ),
      );
      await expectForeignKeyViolation(
        insertLink(
          db,
          link,
          sessionB.researchSessionId,
          parentsA[link.firstKind],
          parentsB[link.secondKind],
        ),
      );
    });

    it("rejects a row whose session differs from its parents' session", async () => {
      await expectForeignKeyViolation(
        insertLink(
          db,
          link,
          sessionB.researchSessionId,
          extraA[link.firstKind],
          // A pair no earlier test inserted, so the unique key cannot fire first.
          parentsA[link.secondKind],
        ),
      );
    });
  });

  it("rejects a child row whose session differs from its parent's session", async () => {
    // evidence_records -> sources
    await expectForeignKeyViolation(
      db.client.query(
        `INSERT INTO public.evidence_records
           (source_id, research_session_id, excerpt, content_hash, excerpt_origin, excerpt_hash)
         VALUES ($1, $2, 'Mismatch.', 'mismatch', 'extracted_content', 'mismatch')`,
        [sessionA.sourceId, sessionB.researchSessionId],
      ),
    );
    // business_opportunities -> pain_points
    await expectForeignKeyViolation(
      db.client.query(
        `INSERT INTO public.business_opportunities
           (research_session_id, pain_point_id, name, description, dedupe_key)
         VALUES ($1, $2, 'Mismatch', 'Mismatch.', 'mismatch')`,
        [sessionB.researchSessionId, sessionA.painPointId],
      ),
    );
    // market_gaps -> pain_points
    await expectForeignKeyViolation(
      db.client.query(
        `INSERT INTO public.market_gaps
           (research_session_id, pain_point_id, description, title, dedupe_key)
         VALUES ($1, $2, 'Mismatch.', 'Mismatch', 'mismatch')`,
        [sessionB.researchSessionId, sessionA.painPointId],
      ),
    );
    // market_analyses -> pain_points
    await expectForeignKeyViolation(
      db.client.query(
        `INSERT INTO public.market_analyses (research_session_id, pain_point_id, summary)
         VALUES ($1, $2, 'Mismatch.')`,
        [sessionB.researchSessionId, sessionA.painPointId],
      ),
    );
  });
});

describe("evidence-and-opportunities: session delete cascade", () => {
  let db: TestDatabase;

  beforeAll(async () => {
    db = await provisionTestDatabase();
  });

  afterAll(async () => {
    await db?.drop();
  });

  it("removes every dependent row of the session without a constraint error and keeps other sessions", async () => {
    const doomed = await seedResearchChain(db.client, "doomed");
    await seedExtraParents(db, doomed);
    const kept = await seedResearchChain(db.client, "kept");

    const tables = await db.client.query<{ table_name: string }>(
      `SELECT c.table_name
         FROM information_schema.columns c
         JOIN information_schema.tables t
           ON t.table_schema = c.table_schema AND t.table_name = c.table_name
        WHERE c.table_schema = 'public' AND c.column_name = 'research_session_id'
          AND t.table_type = 'BASE TABLE'
        ORDER BY c.table_name`,
    );
    const sessionTables = tables.rows.map((row) => row.table_name);
    // Every link table and every new support table must be among the dependents checked.
    for (const link of LINK_TABLES) expect(sessionTables).toContain(link.table);
    for (const name of ["audience_profiles", "research_limitations", "stage_checkpoints"]) {
      expect(sessionTables).toContain(name);
    }

    await db.client.query("DELETE FROM public.research_sessions WHERE id = $1", [
      doomed.researchSessionId,
    ]);

    for (const table of sessionTables) {
      // Names come from information_schema, not from input.
      const remaining = await db.client.query<{ n: string }>(
        `SELECT count(*) AS n FROM public."${table}" WHERE research_session_id = $1`,
        [doomed.researchSessionId],
      );
      expect(Number(remaining.rows[0]?.n), table).toBe(0);
    }

    // Tables keyed through their opportunity rather than the session.
    for (const table of ["opportunity_scores", "opportunity_audits"]) {
      const remaining = await db.client.query<{ n: string }>(
        `SELECT count(*) AS n FROM public.${table} WHERE business_opportunity_id = $1`,
        [doomed.businessOpportunityId],
      );
      expect(Number(remaining.rows[0]?.n), table).toBe(0);
    }

    const survivors = await db.client.query<{ n: string }>(
      `SELECT count(*) AS n FROM public.claim_evidence WHERE research_session_id = $1`,
      [kept.researchSessionId],
    );
    expect(Number(survivors.rows[0]?.n)).toBe(1);
  });
});
