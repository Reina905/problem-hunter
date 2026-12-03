-- Problem Hunter: Evidence and Opportunities (Spec 05), task 15.1 additions:
-- the four functions the evidence and checkpoint stores need beyond migration 3
-- (Requirements 21.2, 21.3, 21.4, 26.3). Function definitions only; no statement
-- here changes or loses data.
--
-- Same conventions as migration 20261205000200: SECURITY INVOKER, fixed empty
-- search_path, static jsonb_to_record parsing, session-scoped id resolution
-- (P0002 for a missing row, no row content in the message), EXECUTE for
-- service_role only.

-- Upserts claims that cite already-persisted evidence by id. Claims are unique per
-- (session, dedupe_key); a conflict keeps claim_type and audit_status. Each cited
-- evidence record links with stance 'supports'; an existing link is never changed.
-- Payload: [{ statement, claimType, minIndependentSources, dedupeKey, evidenceIds[] }].
-- Returns the claim ids in input order.
CREATE FUNCTION public.upsert_claims_with_evidence(
  p_session_id uuid, p_claims jsonb
) RETURNS uuid[]
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  r_claim record;
  v_claim_ids uuid[] := ARRAY[]::uuid[];
  v_id uuid;
  v_evidence_id uuid;
BEGIN
  PERFORM public.assert_research_session(p_session_id);

  FOR r_claim IN
    SELECT x.statement, x."claimType" AS claim_type,
           coalesce(x."minIndependentSources", 1) AS min_independent_sources,
           x."dedupeKey" AS dedupe_key, coalesce(x."evidenceIds", '[]'::jsonb) AS evidence_ids
    FROM jsonb_array_elements(coalesce(p_claims, '[]'::jsonb)) WITH ORDINALITY AS a(elem, ord)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x(
      statement text, "claimType" text, "minIndependentSources" smallint, "dedupeKey" text, "evidenceIds" jsonb
    )
    ORDER BY a.ord
  LOOP
    FOR v_evidence_id IN SELECT DISTINCT jsonb_array_elements_text(r_claim.evidence_ids)::uuid LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public.evidence_records e
        WHERE e.id = v_evidence_id AND e.research_session_id = p_session_id
      ) THEN
        RAISE EXCEPTION 'evidence record not found in session' USING ERRCODE = 'P0002';
      END IF;
    END LOOP;

    INSERT INTO public.claims (research_session_id, statement, claim_type, min_independent_sources, dedupe_key)
    VALUES (p_session_id, r_claim.statement, r_claim.claim_type, r_claim.min_independent_sources, r_claim.dedupe_key)
    ON CONFLICT (research_session_id, dedupe_key) DO UPDATE SET updated_at = now()
    RETURNING id INTO v_id;
    v_claim_ids := v_claim_ids || v_id;

    INSERT INTO public.claim_evidence (research_session_id, claim_id, evidence_record_id, stance)
    SELECT DISTINCT p_session_id, v_id, e::uuid, 'supports'
    FROM jsonb_array_elements_text(r_claim.evidence_ids) AS e
    ON CONFLICT (claim_id, evidence_record_id) DO NOTHING;
  END LOOP;

  RETURN v_claim_ids;
END
$$;

-- The stored checkpoint state of one stage, or null when none exists.
CREATE FUNCTION public.load_stage_checkpoint(p_session_id uuid, p_stage text) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT sc.state
  FROM public.stage_checkpoints sc
  WHERE sc.research_session_id = p_session_id AND sc.stage = p_stage
$$;

-- One page of claims in ascending dedupe_key order (byte order), after the given key,
-- each with every linked evidence record, its stance, and its source.
CREATE FUNCTION public.list_claims_for_audit(
  p_session_id uuid, p_after_dedupe_key text, p_limit integer
) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(page.row_json ORDER BY page.dedupe_key COLLATE "C"), '[]'::jsonb)
  FROM (
    SELECT c.dedupe_key,
           jsonb_build_object(
             'claimId', c.id,
             'dedupeKey', c.dedupe_key,
             'statement', c.statement,
             'claimType', c.claim_type,
             'minIndependentSources', c.min_independent_sources,
             'auditStatus', c.audit_status,
             'links', coalesce((
               SELECT jsonb_agg(public.evidence_json(e, ce.stance) ORDER BY ce.created_at, ce.id)
               FROM public.claim_evidence ce
               JOIN public.evidence_records e
                 ON e.id = ce.evidence_record_id AND e.research_session_id = c.research_session_id
               WHERE ce.claim_id = c.id AND ce.research_session_id = c.research_session_id
             ), '[]'::jsonb)
           ) AS row_json
    FROM public.claims c
    WHERE c.research_session_id = p_session_id
      AND (p_after_dedupe_key IS NULL OR c.dedupe_key COLLATE "C" > p_after_dedupe_key COLLATE "C")
    ORDER BY c.dedupe_key COLLATE "C"
    LIMIT greatest(p_limit, 0)
  ) AS page
$$;

CREATE FUNCTION public.list_opportunity_claim_links(p_session_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object('opportunityId', oc.business_opportunity_id, 'claimId', oc.claim_id)
      ORDER BY oc.created_at, oc.id
    ),
    '[]'::jsonb
  )
  FROM public.opportunity_claims oc
  WHERE oc.research_session_id = p_session_id
$$;

REVOKE ALL ON FUNCTION
  public.upsert_claims_with_evidence(uuid, jsonb),
  public.load_stage_checkpoint(uuid, text),
  public.list_claims_for_audit(uuid, text, integer),
  public.list_opportunity_claim_links(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.upsert_claims_with_evidence(uuid, jsonb),
  public.load_stage_checkpoint(uuid, text),
  public.list_claims_for_audit(uuid, text, integer),
  public.list_opportunity_claim_links(uuid)
TO service_role;
