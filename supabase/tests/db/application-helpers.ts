import type pg from "pg";

export interface SeededApplication {
  exportUsageId: string;
  researchSessionId: string;
  businessOpportunityId: string;
  anonymousSessionId: string;
}

/**
 * Seeds the Application spec rows on top of `seedResearchChain`: one
 * `export_usage` row owned by the chain's anonymous session, for the chain's
 * opportunity. The session and opportunity are found by query, so run
 * `seedResearchChain` first. Run as the superuser client.
 */
export async function seedApplicationRows(client: pg.Client): Promise<SeededApplication> {
  const chain = await client.query<{
    research_session_id: string;
    business_opportunity_id: string;
    anonymous_session_id: string;
  }>(
    `SELECT o.research_session_id,
            o.id AS business_opportunity_id,
            s.anonymous_session_id
       FROM public.business_opportunities o
       JOIN public.research_sessions s ON s.id = o.research_session_id
      WHERE s.anonymous_session_id IS NOT NULL
      ORDER BY o.created_at, o.id
      LIMIT 1`,
  );
  const row = chain.rows[0];
  if (!row) throw new Error("seedApplicationRows requires seedResearchChain to run first");

  const inserted = await client.query<{ id: string }>(
    `INSERT INTO public.export_usage
       (anonymous_session_id, period_start, research_session_id, opportunity_id, export_kind)
     VALUES ($1, date_trunc('day', now()), $2, $3, 'kiro_spec')
     RETURNING id`,
    [row.anonymous_session_id, row.research_session_id, row.business_opportunity_id],
  );
  const usage = inserted.rows[0];
  if (!usage) throw new Error("Seed insert returned no row");

  return {
    exportUsageId: usage.id,
    researchSessionId: row.research_session_id,
    businessOpportunityId: row.business_opportunity_id,
    anonymousSessionId: row.anonymous_session_id,
  };
}
