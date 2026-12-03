import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { provisionTestDatabase, seedResearchChain } from "./helpers.ts";
import type { SeededResearch, TestDatabase } from "./helpers.ts";

const CHECK_VIOLATION = "23514";
const INSUFFICIENT_PRIVILEGE = "42501";

type Statement = readonly [sql: string, params?: readonly unknown[]];

const FLAG_ON = "SELECT set_config('ph.status_write', 'on', true)";

describe("evidence and opportunities invariants (fully migrated database)", () => {
  let db: TestDatabase;
  let counter = 0;

  beforeAll(async () => {
    db = await provisionTestDatabase();
  });

  afterAll(async () => {
    await db.drop();
  });

  interface Fixture {
    seeded: SeededResearch;
    /** Fact claim in needs_review with no evidence link. */
    claimId: string;
    /** Evidence record (extracted_content) of the seeded, still unchecked source. */
    evidenceRecordId: string;
    sourceId: string;
  }

  async function fixture(): Promise<Fixture> {
    counter += 1;
    const seeded = await seedResearchChain(db.client, `inv-${counter}`);
    const claim = await db.client.query<{ id: string }>(
      `INSERT INTO public.claims (research_session_id, statement, claim_type, dedupe_key)
       VALUES ($1, 'A verifiable fact.', 'fact', $2) RETURNING id`,
      [seeded.researchSessionId, `fact-${counter}`],
    );
    const claimId = claim.rows[0]?.id;
    if (!claimId) throw new Error("claim seed failed");
    return {
      seeded,
      claimId,
      evidenceRecordId: seeded.evidenceRecordId,
      sourceId: seeded.sourceId,
    };
  }

  /** Inserts a fact claim link with the given stance. */
  async function link(f: Fixture, evidenceRecordId: string, stance = "supports"): Promise<void> {
    await db.client.query(
      `INSERT INTO public.claim_evidence (research_session_id, claim_id, evidence_record_id, stance)
       VALUES ($1, $2, $3, $4)`,
      [f.seeded.researchSessionId, f.claimId, evidenceRecordId, stance],
    );
  }

  /** Commits a flagged status write outside any assertion, expecting success. */
  async function commitFlagged(statements: readonly Statement[]): Promise<void> {
    await db.client.query("BEGIN");
    try {
      await db.client.query(FLAG_ON);
      for (const [sql, params] of statements) await db.client.query(sql, [...(params ?? [])]);
      await db.client.query("COMMIT");
    } catch (error) {
      await db.client.query("ROLLBACK");
      throw error;
    }
  }

  /**
   * Runs the statements in one transaction with the flag on and COMMITs.
   * Returns the SQLSTATE of the failure (statement or deferred trigger at commit).
   */
  async function commitState(
    statements: readonly Statement[],
    flag = true,
  ): Promise<{ state: string | undefined; failedAt: "statement" | "commit" | undefined }> {
    await db.client.query("BEGIN");
    let phase: "statement" | "commit" = "statement";
    try {
      if (flag) await db.client.query(FLAG_ON);
      for (const [sql, params] of statements) await db.client.query(sql, [...(params ?? [])]);
      phase = "commit";
      await db.client.query("COMMIT");
      return { state: undefined, failedAt: undefined };
    } catch (error) {
      await db.client.query("ROLLBACK");
      return { state: (error as { code?: string }).code, failedAt: phase };
    }
  }

  const verify = (claimId: string): [string, unknown[]] => [
    `UPDATE public.claims SET audit_status = 'verified' WHERE id = $1`,
    [claimId],
  ];
  const setSource = (sourceId: string, status: string): [string, unknown[]] => [
    `UPDATE public.sources SET accessibility_status = $2 WHERE id = $1`,
    [sourceId, status],
  ];

  /** Builds a committed verified claim backed by an accessible source. */
  async function verifiedFixture(): Promise<Fixture> {
    const f = await fixture();
    await link(f, f.evidenceRecordId);
    await commitFlagged([setSource(f.sourceId, "accessible"), verify(f.claimId)]);
    return f;
  }

  async function claimStatus(claimId: string): Promise<string | undefined> {
    const r = await db.client.query<{ audit_status: string }>(
      `SELECT audit_status FROM public.claims WHERE id = $1`,
      [claimId],
    );
    return r.rows[0]?.audit_status;
  }

  describe("verified claim invariant (Requirements 8.1, 8.2, 8.3)", () => {
    it("rejects a verified claim with no supporting link, at commit", async () => {
      const f = await fixture();
      const result = await commitState([setSource(f.sourceId, "accessible"), verify(f.claimId)]);
      expect(result).toEqual({ state: CHECK_VIOLATION, failedAt: "commit" });
      expect(await claimStatus(f.claimId)).toBe("needs_review");
    });

    it("rejects a verified claim supported only by a search snippet", async () => {
      const f = await fixture();
      const snippet = await db.client.query<{ id: string }>(
        `INSERT INTO public.evidence_records
           (source_id, research_session_id, excerpt, content_hash, excerpt_origin, excerpt_hash)
         VALUES ($1, $2, 'Snippet only.', 'snippet-hash', 'search_snippet', 'snippet-hash')
         RETURNING id`,
        [f.sourceId, f.seeded.researchSessionId],
      );
      await link(f, snippet.rows[0]?.id ?? "");
      const result = await commitState([setSource(f.sourceId, "accessible"), verify(f.claimId)]);
      expect(result).toEqual({ state: CHECK_VIOLATION, failedAt: "commit" });
    });

    it("rejects a verified claim whose supporting source is not accessible", async () => {
      const f = await fixture();
      await link(f, f.evidenceRecordId);
      const unchecked = await commitState([verify(f.claimId)]);
      expect(unchecked).toEqual({ state: CHECK_VIOLATION, failedAt: "commit" });
      const inaccessible = await commitState([
        setSource(f.sourceId, "inaccessible"),
        verify(f.claimId),
      ]);
      expect(inaccessible).toEqual({ state: CHECK_VIOLATION, failedAt: "commit" });
    });

    it("rejects deleting the only supporting link of a verified claim", async () => {
      const f = await verifiedFixture();
      const result = await commitState([
        [`DELETE FROM public.claim_evidence WHERE claim_id = $1`, [f.claimId]],
      ]);
      expect(result).toEqual({ state: CHECK_VIOLATION, failedAt: "commit" });
      expect(await claimStatus(f.claimId)).toBe("verified");
    });

    it("rejects changing the stance of the only supporting link", async () => {
      const f = await verifiedFixture();
      const result = await commitState(
        [
          [
            `UPDATE public.claim_evidence SET stance = 'contradicts' WHERE claim_id = $1`,
            [f.claimId],
          ],
        ],
        false,
      );
      expect(result).toEqual({ state: CHECK_VIOLATION, failedAt: "commit" });
    });

    it("rejects flipping the supporting source to inaccessible", async () => {
      const f = await verifiedFixture();
      const result = await commitState([setSource(f.sourceId, "inaccessible")]);
      expect(result).toEqual({ state: CHECK_VIOLATION, failedAt: "commit" });
    });

    it("rejects downgrading the evidence origin to a search snippet", async () => {
      const f = await verifiedFixture();
      const result = await commitState(
        [
          [
            `UPDATE public.evidence_records SET excerpt_origin = 'search_snippet' WHERE id = $1`,
            [f.evidenceRecordId],
          ],
        ],
        false,
      );
      expect(result).toEqual({ state: CHECK_VIOLATION, failedAt: "commit" });
    });

    it("accepts attach, accessible, and verify in one transaction in any order", async () => {
      const f = await fixture();
      const result = await commitState([
        verify(f.claimId),
        [
          `INSERT INTO public.claim_evidence (research_session_id, claim_id, evidence_record_id, stance)
           VALUES ($1, $2, $3, 'supports')`,
          [f.seeded.researchSessionId, f.claimId, f.evidenceRecordId],
        ],
        setSource(f.sourceId, "accessible"),
      ]);
      expect(result).toEqual({ state: undefined, failedAt: undefined });
      expect(await claimStatus(f.claimId)).toBe("verified");
    });

    it("does not evaluate the invariant until commit", async () => {
      const f = await fixture();
      await db.client.query("BEGIN");
      try {
        await db.client.query(FLAG_ON);
        await db.client.query(...verify(f.claimId));
        const inside = await db.client.query<{ audit_status: string }>(
          `SELECT audit_status FROM public.claims WHERE id = $1`,
          [f.claimId],
        );
        expect(inside.rows[0]?.audit_status).toBe("verified");
      } finally {
        await db.client.query("ROLLBACK");
      }
    });
  });

  describe("non-fact claims cannot be verified (Requirement 8.1)", () => {
    it.each(["interpretation", "estimate", "hypothesis"])(
      "rejects verified on a %s claim immediately",
      async (claimType) => {
        const f = await fixture();
        await link(f, f.evidenceRecordId);
        const result = await commitState([
          setSource(f.sourceId, "accessible"),
          [`UPDATE public.claims SET claim_type = $2 WHERE id = $1`, [f.claimId, claimType]],
          verify(f.claimId),
        ]);
        expect(result).toEqual({ state: CHECK_VIOLATION, failedAt: "statement" });
      },
    );
  });

  describe("status-write guard flag (Requirements 8.4, 8.5)", () => {
    it("rejects a direct claims.audit_status update without the flag", async () => {
      const f = await fixture();
      const result = await commitState([verify(f.claimId)], false);
      expect(result).toEqual({ state: INSUFFICIENT_PRIVILEGE, failedAt: "statement" });
    });

    it("rejects inserting a claim with a non-default audit_status without the flag", async () => {
      const f = await fixture();
      const result = await commitState(
        [
          [
            `INSERT INTO public.claims (research_session_id, statement, claim_type, audit_status, dedupe_key)
             VALUES ($1, 'Pre-verified.', 'fact', 'unsupported', 'guard-insert')`,
            [f.seeded.researchSessionId],
          ],
        ],
        false,
      );
      expect(result).toEqual({ state: INSUFFICIENT_PRIVILEGE, failedAt: "statement" });
    });

    it("rejects a direct sources.accessibility_status update without the flag", async () => {
      const f = await fixture();
      const result = await commitState([setSource(f.sourceId, "accessible")], false);
      expect(result).toEqual({ state: INSUFFICIENT_PRIVILEGE, failedAt: "statement" });
    });

    it("rejects opportunity_audits insert and update without the flag", async () => {
      const f = await fixture();
      const update = await commitState(
        [
          [
            `UPDATE public.opportunity_audits SET audit_status = 'unsupported' WHERE id = $1`,
            [f.seeded.opportunityAuditId],
          ],
        ],
        false,
      );
      expect(update).toEqual({ state: INSUFFICIENT_PRIVILEGE, failedAt: "statement" });

      const second = await db.client.query<{ id: string }>(
        `INSERT INTO public.business_opportunities
           (research_session_id, pain_point_id, name, description, dedupe_key)
         VALUES ($1, $2, 'Other', 'Another opportunity.', $3) RETURNING id`,
        [f.seeded.researchSessionId, f.seeded.painPointId, `opp-guard-${counter}`],
      );
      const insert = await commitState(
        [
          [
            `INSERT INTO public.opportunity_audits (business_opportunity_id) VALUES ($1)`,
            [second.rows[0]?.id],
          ],
        ],
        false,
      );
      expect(insert).toEqual({ state: INSUFFICIENT_PRIVILEGE, failedAt: "statement" });
    });

    it("lets writes through when the flag is on, and does not leak it past the transaction", async () => {
      const f = await fixture();
      await commitFlagged([setSource(f.sourceId, "accessible")]);
      const after = await commitState([setSource(f.sourceId, "inaccessible")], false);
      expect(after).toEqual({ state: INSUFFICIENT_PRIVILEGE, failedAt: "statement" });
    });
  });

  describe("apply_audit_batch atomicity (Requirement 8.7)", () => {
    const checkpoint = {
      stage: "evidence_audit",
      version: 1,
      sequence: 1,
      isComplete: false,
    };

    it("rolls back the checkpoint and every status when a claim is verified without support", async () => {
      const f = await fixture();
      const batch = {
        accessibility: [{ sourceId: f.sourceId, status: "accessible" }],
        claimStatuses: [{ claimId: f.claimId, auditStatus: "verified" }],
      };
      let state: string | undefined;
      try {
        await db.client.query(`SELECT public.apply_audit_batch($1, $2::jsonb, $3::jsonb)`, [
          f.seeded.researchSessionId,
          JSON.stringify(batch),
          JSON.stringify(checkpoint),
        ]);
      } catch (error) {
        state = (error as { code?: string }).code;
      }
      expect(state).toBe(CHECK_VIOLATION);

      const checkpoints = await db.client.query(
        `SELECT 1 FROM public.stage_checkpoints
         WHERE research_session_id = $1 AND stage = 'evidence_audit'`,
        [f.seeded.researchSessionId],
      );
      expect(checkpoints.rowCount).toBe(0);
      expect(await claimStatus(f.claimId)).toBe("needs_review");
      const source = await db.client.query<{ accessibility_status: string }>(
        `SELECT accessibility_status FROM public.sources WHERE id = $1`,
        [f.sourceId],
      );
      expect(source.rows[0]?.accessibility_status).toBe("unchecked");
    });

    it("commits the statuses and the checkpoint when the batch is supported", async () => {
      const f = await fixture();
      await link(f, f.evidenceRecordId);
      const batch = {
        accessibility: [{ sourceId: f.sourceId, status: "accessible" }],
        claimStatuses: [{ claimId: f.claimId, auditStatus: "verified" }],
      };
      await db.client.query(`SELECT public.apply_audit_batch($1, $2::jsonb, $3::jsonb)`, [
        f.seeded.researchSessionId,
        JSON.stringify(batch),
        JSON.stringify(checkpoint),
      ]);
      expect(await claimStatus(f.claimId)).toBe("verified");
      const checkpoints = await db.client.query(
        `SELECT 1 FROM public.stage_checkpoints
         WHERE research_session_id = $1 AND stage = 'evidence_audit'`,
        [f.seeded.researchSessionId],
      );
      expect(checkpoints.rowCount).toBe(1);
    });
  });
});
