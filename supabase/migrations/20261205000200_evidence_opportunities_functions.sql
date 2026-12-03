-- Problem Hunter: Evidence and Opportunities (Spec 05), migration 3 of 3:
-- atomic persistence functions and read functions (Requirements 6.12, 7.8, 8.4,
-- 8.5, 21.3, 21.4, 21.5, 21.7; Decisions DD3, DD8, DD9).
--
-- Adds one nullable column (business_opportunities.short_description,
-- see section 1) and function definitions. No statement here loses data.
--
-- Conventions for every function:
--   * SECURITY INVOKER with a fixed empty search_path; every object is schema-qualified.
--   * EXECUTE is revoked from PUBLIC, anon, and authenticated and granted to service_role only.
--   * Payloads are parsed with static jsonb_to_record / jsonb_to_recordset statements.
--     No dynamic SQL is built from a payload value.
--   * A payload id is resolved with research_session_id = p_session_id. A missing row
--     raises P0002 (no row content in the message). The composite foreign keys of
--     migration 1 reject a cross-session link a second time.
--   * Every unit is idempotent through the unique keys. A conflict never changes
--     claim_type or audit_status.
--   * Functions that change claims.audit_status, sources.accessibility_status, or
--     opportunity_audits set ph.status_write transaction-locally (DD8).
--
-- Payload contract (camelCase keys, produced by the infra stores from the Port unit
-- types). The stores also add the keys the Domain_Layer computes, so the database and
-- TypeScript never disagree on a normalized key:
--   evidence[]  : sourceId, excerpt, excerptOrigin, evidenceClass, excerptHash
--   claims[]    : statement, claimType, minIndependentSources, dedupeKey, evidence (indexes)
--   hypotheses[]: statement, claimType, dedupeKey
--   unit level  : dedupeKey (pain point title, gap title, opportunity name) or nameKey (competitor)

-- ===========================================================================
-- 1. Additive column: the short description of an Opportunity card
-- ===========================================================================

ALTER TABLE public.business_opportunities ADD COLUMN short_description text;
UPDATE public.business_opportunities
  SET short_description = left(description, 500)
  WHERE short_description IS NULL;

-- ===========================================================================
-- 2. Internal write helpers
-- ===========================================================================

CREATE FUNCTION public.assert_research_session(p_session_id uuid) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.research_sessions rs WHERE rs.id = p_session_id) THEN
    RAISE EXCEPTION 'research session not found' USING ERRCODE = 'P0002';
  END IF;
END
$$;

-- Monotonic by sequence: a lower or equal sequence changes nothing, and a completed
-- checkpoint is never reopened.
CREATE FUNCTION public.save_stage_checkpoint(p_session_id uuid, p_checkpoint jsonb) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  INSERT INTO public.stage_checkpoints (research_session_id, stage, version, sequence, state)
  VALUES (
    p_session_id,
    p_checkpoint ->> 'stage',
    (p_checkpoint ->> 'version')::integer,
    (p_checkpoint ->> 'sequence')::integer,
    p_checkpoint
  )
  ON CONFLICT (research_session_id, stage) DO UPDATE
    SET state    = EXCLUDED.state,
        sequence = EXCLUDED.sequence,
        version  = EXCLUDED.version
    WHERE public.stage_checkpoints.is_complete = false
      AND public.stage_checkpoints.sequence < EXCLUDED.sequence;
END
$$;

-- A missing row is a no-op. A completed checkpoint stays completed.
CREATE FUNCTION public.complete_stage_checkpoint(p_session_id uuid, p_stage text) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.stage_checkpoints sc
    SET is_complete = true
    WHERE sc.research_session_id = p_session_id AND sc.stage = p_stage AND sc.is_complete = false;
END
$$;

-- Evidence and claims embedded in one unit. Evidence is unique per (source, excerpt_hash),
-- claims per (session, dedupe_key). Claims link to the unit's evidence by index with
-- stance 'supports'; an existing link is never changed here (a contradiction already
-- stored stays contradicts). Returns the ids in input order.
CREATE FUNCTION public.persist_embedded_findings(
  p_session_id uuid,
  p_evidence   jsonb,
  p_claims     jsonb,
  OUT o_evidence_ids uuid[],
  OUT o_claim_ids    uuid[]
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  r_evidence     record;
  r_claim        record;
  v_content_hash text;
  v_id           uuid;
  v_index        integer;
  v_link         uuid;
BEGIN
  o_evidence_ids := ARRAY[]::uuid[];
  o_claim_ids := ARRAY[]::uuid[];

  FOR r_evidence IN
    SELECT x."sourceId" AS source_id, x.excerpt, x."excerptOrigin" AS excerpt_origin,
           x."evidenceClass" AS evidence_class, x."excerptHash" AS excerpt_hash
    FROM jsonb_array_elements(coalesce(p_evidence, '[]'::jsonb)) WITH ORDINALITY AS a(elem, ord)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x(
      "sourceId" uuid, excerpt text, "excerptOrigin" text, "evidenceClass" text, "excerptHash" text
    )
    ORDER BY a.ord
  LOOP
    SELECT s.content_hash INTO v_content_hash
      FROM public.sources s
      WHERE s.id = r_evidence.source_id AND s.research_session_id = p_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'source not found in session' USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO public.evidence_records (
      research_session_id, source_id, excerpt, excerpt_origin, excerpt_hash, evidence_class, content_hash
    ) VALUES (
      p_session_id, r_evidence.source_id, r_evidence.excerpt, r_evidence.excerpt_origin,
      r_evidence.excerpt_hash, r_evidence.evidence_class,
      coalesce(v_content_hash, r_evidence.excerpt_hash)
    )
    ON CONFLICT (source_id, excerpt_hash) DO UPDATE SET updated_at = now()
    RETURNING id INTO v_id;
    o_evidence_ids := o_evidence_ids || v_id;
  END LOOP;

  FOR r_claim IN
    SELECT x.statement, x."claimType" AS claim_type,
           coalesce(x."minIndependentSources", 1) AS min_independent_sources,
           x."dedupeKey" AS dedupe_key, coalesce(x.evidence, '[]'::jsonb) AS evidence
    FROM jsonb_array_elements(coalesce(p_claims, '[]'::jsonb)) WITH ORDINALITY AS a(elem, ord)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x(
      statement text, "claimType" text, "minIndependentSources" smallint, "dedupeKey" text, evidence jsonb
    )
    ORDER BY a.ord
  LOOP
    -- A conflict keeps claim_type and audit_status; only updated_at changes.
    INSERT INTO public.claims (research_session_id, statement, claim_type, min_independent_sources, dedupe_key)
    VALUES (p_session_id, r_claim.statement, r_claim.claim_type, r_claim.min_independent_sources, r_claim.dedupe_key)
    ON CONFLICT (research_session_id, dedupe_key) DO UPDATE SET updated_at = now()
    RETURNING id INTO v_id;
    o_claim_ids := o_claim_ids || v_id;

    FOR v_index IN SELECT jsonb_array_elements_text(r_claim.evidence)::integer LOOP
      v_link := o_evidence_ids[v_index + 1];
      IF v_link IS NULL THEN
        RAISE EXCEPTION 'claim references an evidence index outside the unit' USING ERRCODE = '22023';
      END IF;
      INSERT INTO public.claim_evidence (research_session_id, claim_id, evidence_record_id, stance)
      VALUES (p_session_id, v_id, v_link, 'supports')
      ON CONFLICT (claim_id, evidence_record_id) DO NOTHING;
    END LOOP;
  END LOOP;
END
$$;

-- ===========================================================================
-- 3. Unit functions: Pain Hunter
-- ===========================================================================

CREATE FUNCTION public.persist_audience_profile(
  p_session_id uuid, p_payload jsonb, p_checkpoint jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  INSERT INTO public.audience_profiles (
    research_session_id, summary, segments, communities, vocabulary, query_plan,
    market_phrases, built_without_evidence
  )
  SELECT p_session_id, x.summary, coalesce(x.segments, '[]'::jsonb), coalesce(x.communities, '[]'::jsonb),
         coalesce(x.vocabulary, '[]'::jsonb), coalesce(x."queryPlan", '[]'::jsonb),
         coalesce(x."marketPhrases", '[]'::jsonb), coalesce(x."builtWithoutEvidence", false)
  FROM jsonb_to_record(p_payload) AS x(
    summary text, segments jsonb, communities jsonb, vocabulary jsonb, "queryPlan" jsonb,
    "marketPhrases" jsonb, "builtWithoutEvidence" boolean
  )
  ON CONFLICT (research_session_id) DO UPDATE
    SET summary                = EXCLUDED.summary,
        segments               = EXCLUDED.segments,
        communities            = EXCLUDED.communities,
        vocabulary             = EXCLUDED.vocabulary,
        query_plan             = EXCLUDED.query_plan,
        market_phrases         = EXCLUDED.market_phrases,
        built_without_evidence = EXCLUDED.built_without_evidence;
  PERFORM public.save_stage_checkpoint(p_session_id, p_checkpoint);
END
$$;

CREATE FUNCTION public.persist_pain_point_unit(
  p_session_id uuid, p_payload jsonb, p_checkpoint jsonb
) RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_embedded record;
  v_pain_point_id uuid;
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  SELECT * INTO v_embedded
    FROM public.persist_embedded_findings(p_session_id, p_payload -> 'evidence', p_payload -> 'claims');

  -- A conflict keeps the stored validation status and measurements.
  INSERT INTO public.pain_points (
    research_session_id, title, description, affected_audience, category,
    consequences, current_solutions, dedupe_key
  )
  SELECT p_session_id, x.title, x.description, x."affectedAudience", x.category,
         coalesce(x.consequences, '[]'::jsonb)::text, coalesce(x."currentSolutions", '[]'::jsonb)::text,
         x."dedupeKey"
  FROM jsonb_to_record(p_payload) AS x(
    title text, description text, "affectedAudience" text, category text,
    consequences jsonb, "currentSolutions" jsonb, "dedupeKey" text
  )
  ON CONFLICT (research_session_id, dedupe_key) DO UPDATE SET updated_at = now()
  RETURNING id INTO v_pain_point_id;

  INSERT INTO public.pain_point_evidence (research_session_id, pain_point_id, evidence_record_id)
  SELECT p_session_id, v_pain_point_id, e FROM unnest(v_embedded.o_evidence_ids) AS e
  ON CONFLICT (pain_point_id, evidence_record_id) DO NOTHING;
  INSERT INTO public.pain_point_claims (research_session_id, pain_point_id, claim_id)
  SELECT p_session_id, v_pain_point_id, c FROM unnest(v_embedded.o_claim_ids) AS c
  ON CONFLICT (pain_point_id, claim_id) DO NOTHING;

  PERFORM public.save_stage_checkpoint(p_session_id, p_checkpoint);
  RETURN v_pain_point_id;
END
$$;

CREATE FUNCTION public.persist_validation_unit(
  p_session_id uuid, p_payload jsonb, p_checkpoint jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_embedded record;
  v_pain_point_id uuid;
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  SELECT pp.id INTO v_pain_point_id
    FROM public.pain_points pp
    WHERE pp.id = (p_payload ->> 'painPointId')::uuid AND pp.research_session_id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pain point not found in session' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_embedded
    FROM public.persist_embedded_findings(p_session_id, p_payload -> 'evidence', p_payload -> 'claims');

  -- independentSourceCount is derived on read from the Domain_Layer; it has no column.
  UPDATE public.pain_points pp
    SET estimated_intensity = p_payload ->> 'estimatedIntensity',
        observed_frequency  = p_payload ->> 'observedFrequency',
        validation_status   = p_payload ->> 'validationStatus'
    WHERE pp.id = v_pain_point_id AND pp.research_session_id = p_session_id;

  INSERT INTO public.pain_point_evidence (research_session_id, pain_point_id, evidence_record_id)
  SELECT p_session_id, v_pain_point_id, e FROM unnest(v_embedded.o_evidence_ids) AS e
  ON CONFLICT (pain_point_id, evidence_record_id) DO NOTHING;
  INSERT INTO public.pain_point_claims (research_session_id, pain_point_id, claim_id)
  SELECT p_session_id, v_pain_point_id, c FROM unnest(v_embedded.o_claim_ids) AS c
  ON CONFLICT (pain_point_id, claim_id) DO NOTHING;

  PERFORM public.save_stage_checkpoint(p_session_id, p_checkpoint);
END
$$;

-- ===========================================================================
-- 4. Unit functions: Market Hunter
-- ===========================================================================

CREATE FUNCTION public.persist_competitor_unit(
  p_session_id uuid, p_payload jsonb, p_checkpoint jsonb
) RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_embedded record;
  v_competitor_id uuid;
  r_link record;
BEGIN
  PERFORM public.assert_research_session(p_session_id);

  -- Resolve every linked pain point inside the session before writing anything.
  FOR r_link IN
    SELECT x."painPointId" AS pain_point_id
    FROM jsonb_array_elements(coalesce(p_payload -> 'painPointLinks', '[]'::jsonb)) AS a(elem)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x("painPointId" uuid)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.pain_points pp
      WHERE pp.id = r_link.pain_point_id AND pp.research_session_id = p_session_id
    ) THEN
      RAISE EXCEPTION 'pain point not found in session' USING ERRCODE = 'P0002';
    END IF;
  END LOOP;

  SELECT * INTO v_embedded
    FROM public.persist_embedded_findings(p_session_id, p_payload -> 'evidence', p_payload -> 'claims');

  INSERT INTO public.competitors (
    research_session_id, name, name_key, website_url, competitor_type, features,
    business_model, limitations, pricing_status, pricing
  )
  SELECT p_session_id, x.name, x."nameKey", x."websiteUrl", x."competitorType",
         coalesce(x.features, '[]'::jsonb), x."businessModel",
         coalesce(x.limitations, '[]'::jsonb)::text, x."pricingStatus", x.pricing
  FROM jsonb_to_record(p_payload) AS x(
    name text, "nameKey" text, "websiteUrl" text, "competitorType" text, features jsonb,
    "businessModel" text, limitations jsonb, "pricingStatus" text, pricing text
  )
  ON CONFLICT (research_session_id, name_key) DO UPDATE SET updated_at = now()
  RETURNING id INTO v_competitor_id;

  INSERT INTO public.competitor_pain_points (
    research_session_id, competitor_id, pain_point_id, coverage, limitation_note
  )
  SELECT p_session_id, v_competitor_id, x."painPointId", x.coverage, x."limitationNote"
  FROM jsonb_array_elements(p_payload -> 'painPointLinks') AS a(elem)
  CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x(
    "painPointId" uuid, coverage text, "limitationNote" text
  )
  ON CONFLICT (competitor_id, pain_point_id) DO NOTHING;

  -- One Competitor_Analysis per pain point; the latest summary replaces the earlier one.
  INSERT INTO public.market_analyses (research_session_id, pain_point_id, summary)
  SELECT p_session_id, x."painPointId", x."analysisSummary"
  FROM jsonb_array_elements(p_payload -> 'painPointLinks') AS a(elem)
  CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x("painPointId" uuid, "analysisSummary" text)
  WHERE x."analysisSummary" IS NOT NULL
  ON CONFLICT (research_session_id, pain_point_id) WHERE pain_point_id IS NOT NULL
  DO UPDATE SET summary = EXCLUDED.summary;

  INSERT INTO public.competitor_claims (research_session_id, competitor_id, claim_id)
  SELECT p_session_id, v_competitor_id, c FROM unnest(v_embedded.o_claim_ids) AS c
  ON CONFLICT (competitor_id, claim_id) DO NOTHING;

  PERFORM public.save_stage_checkpoint(p_session_id, p_checkpoint);
  RETURN v_competitor_id;
END
$$;

-- The session-level Market_Context row (pain_point_id IS NULL). Indicators and the
-- ids of the claims that cite them are kept in audience_context.
CREATE FUNCTION public.persist_market_context(
  p_session_id uuid, p_payload jsonb, p_checkpoint jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_embedded record;
  r_indicator record;
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  FOR r_indicator IN
    SELECT x."sourceId" AS source_id
    FROM jsonb_array_elements(coalesce(p_payload -> 'indicators', '[]'::jsonb)) AS a(elem)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x("sourceId" uuid)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.sources s
      WHERE s.id = r_indicator.source_id AND s.research_session_id = p_session_id
    ) THEN
      RAISE EXCEPTION 'source not found in session' USING ERRCODE = 'P0002';
    END IF;
  END LOOP;

  SELECT * INTO v_embedded
    FROM public.persist_embedded_findings(p_session_id, p_payload -> 'evidence', p_payload -> 'claims');

  INSERT INTO public.market_analyses (research_session_id, pain_point_id, summary, audience_context)
  VALUES (
    p_session_id,
    NULL,
    'market_context',
    jsonb_build_object(
      'indicators', coalesce(p_payload -> 'indicators', '[]'::jsonb),
      'claimIds', to_jsonb(v_embedded.o_claim_ids)
    )
  )
  ON CONFLICT (research_session_id) WHERE pain_point_id IS NULL
  DO UPDATE SET audience_context = EXCLUDED.audience_context;

  PERFORM public.save_stage_checkpoint(p_session_id, p_checkpoint);
END
$$;

CREATE FUNCTION public.persist_market_gap_unit(
  p_session_id uuid, p_payload jsonb, p_checkpoint jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_embedded record;
  v_pain_point_id uuid;
  v_gap_id uuid;
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  SELECT pp.id INTO v_pain_point_id
    FROM public.pain_points pp
    WHERE pp.id = (p_payload ->> 'painPointId')::uuid AND pp.research_session_id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pain point not found in session' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_embedded
    FROM public.persist_embedded_findings(p_session_id, p_payload -> 'evidence', p_payload -> 'claims');

  INSERT INTO public.market_gaps (research_session_id, pain_point_id, title, description, dedupe_key)
  SELECT p_session_id, v_pain_point_id, x.title, x.description, x."dedupeKey"
  FROM jsonb_to_record(p_payload) AS x(title text, description text, "dedupeKey" text)
  ON CONFLICT (research_session_id, pain_point_id, dedupe_key) DO UPDATE SET updated_at = now()
  RETURNING id INTO v_gap_id;

  INSERT INTO public.market_gap_claims (research_session_id, market_gap_id, claim_id)
  SELECT p_session_id, v_gap_id, c FROM unnest(v_embedded.o_claim_ids) AS c
  ON CONFLICT (market_gap_id, claim_id) DO NOTHING;

  PERFORM public.save_stage_checkpoint(p_session_id, p_checkpoint);
END
$$;

-- ===========================================================================
-- 5. Unit functions: Opportunity Architect
-- ===========================================================================

CREATE FUNCTION public.persist_opportunity_unit(
  p_session_id uuid, p_payload jsonb, p_checkpoint jsonb
) RETURNS uuid
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_embedded record;
  v_pain_point_id uuid;
  v_opportunity_id uuid;
  v_id uuid;
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  SELECT pp.id INTO v_pain_point_id
    FROM public.pain_points pp
    WHERE pp.id = (p_payload ->> 'painPointId')::uuid AND pp.research_session_id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'pain point not found in session' USING ERRCODE = 'P0002';
  END IF;

  FOR v_id IN SELECT DISTINCT jsonb_array_elements_text(coalesce(p_payload -> 'marketGapIds', '[]'::jsonb))::uuid LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.market_gaps g WHERE g.id = v_id AND g.research_session_id = p_session_id
    ) THEN
      RAISE EXCEPTION 'market gap not found in session' USING ERRCODE = 'P0002';
    END IF;
  END LOOP;
  FOR v_id IN SELECT DISTINCT jsonb_array_elements_text(coalesce(p_payload -> 'competitorIds', '[]'::jsonb))::uuid LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.competitors c WHERE c.id = v_id AND c.research_session_id = p_session_id
    ) THEN
      RAISE EXCEPTION 'competitor not found in session' USING ERRCODE = 'P0002';
    END IF;
  END LOOP;
  FOR v_id IN SELECT DISTINCT jsonb_array_elements_text(coalesce(p_payload -> 'claimIds', '[]'::jsonb))::uuid LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.claims c WHERE c.id = v_id AND c.research_session_id = p_session_id
    ) THEN
      RAISE EXCEPTION 'claim not found in session' USING ERRCODE = 'P0002';
    END IF;
  END LOOP;

  -- Opportunity-owned claims are hypotheses or estimates only; they cite no evidence.
  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(coalesce(p_payload -> 'hypotheses', '[]'::jsonb)) AS a(elem)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x("claimType" text)
    WHERE x."claimType" IS DISTINCT FROM 'hypothesis' AND x."claimType" IS DISTINCT FROM 'estimate'
  ) THEN
    RAISE EXCEPTION 'an opportunity claim must be a hypothesis or an estimate' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_embedded
    FROM public.persist_embedded_findings(
      p_session_id,
      '[]'::jsonb,
      (
        SELECT coalesce(
          jsonb_agg(h.elem || jsonb_build_object('minIndependentSources', 1, 'evidence', '[]'::jsonb) ORDER BY h.ord),
          '[]'::jsonb
        )
        FROM jsonb_array_elements(coalesce(p_payload -> 'hypotheses', '[]'::jsonb)) WITH ORDINALITY AS h(elem, ord)
      )
    );

  INSERT INTO public.business_opportunities (
    research_session_id, pain_point_id, name, short_description, description, target_customers,
    proposed_solution, value_proposition, main_features, differentiation, business_model,
    monetization_strategy, pricing_hypotheses, go_to_market, initial_release_scope, feasibility,
    risks_assumptions, success_metrics, persona, dedupe_key
  )
  SELECT p_session_id, v_pain_point_id, x.name, x."shortDescription", x.description, x."targetCustomers",
         x."proposedSolution", x."valueProposition", coalesce(x."mainFeatures", '[]'::jsonb),
         x.differentiation, x."businessModel", x."monetizationStrategy", x."pricingHypotheses",
         x."goToMarketStrategy", x."initialReleaseScope", x."preliminaryFeasibility",
         coalesce(x."risksAndAssumptions", '[]'::jsonb)::text, coalesce(x."successMetrics", '[]'::jsonb)::text,
         nullif(x.persona, 'null'::jsonb), x."dedupeKey"
  FROM jsonb_to_record(p_payload) AS x(
    name text, "shortDescription" text, description text, "targetCustomers" text,
    "proposedSolution" text, "valueProposition" text, "mainFeatures" jsonb, differentiation text,
    "businessModel" text, "monetizationStrategy" text, "pricingHypotheses" text,
    "goToMarketStrategy" text, "initialReleaseScope" text, "preliminaryFeasibility" text,
    "risksAndAssumptions" jsonb, "successMetrics" jsonb, persona jsonb, "dedupeKey" text
  )
  ON CONFLICT (research_session_id, pain_point_id, dedupe_key) DO UPDATE SET updated_at = now()
  RETURNING id INTO v_opportunity_id;

  INSERT INTO public.opportunity_market_gaps (research_session_id, business_opportunity_id, market_gap_id)
  SELECT DISTINCT p_session_id, v_opportunity_id, g::uuid
  FROM jsonb_array_elements_text(coalesce(p_payload -> 'marketGapIds', '[]'::jsonb)) AS g
  ON CONFLICT (business_opportunity_id, market_gap_id) DO NOTHING;
  INSERT INTO public.opportunity_competitors (research_session_id, business_opportunity_id, competitor_id)
  SELECT DISTINCT p_session_id, v_opportunity_id, c::uuid
  FROM jsonb_array_elements_text(coalesce(p_payload -> 'competitorIds', '[]'::jsonb)) AS c
  ON CONFLICT (business_opportunity_id, competitor_id) DO NOTHING;
  INSERT INTO public.opportunity_claims (research_session_id, business_opportunity_id, claim_id)
  SELECT DISTINCT p_session_id, v_opportunity_id, c::uuid
  FROM jsonb_array_elements_text(coalesce(p_payload -> 'claimIds', '[]'::jsonb)) AS c
  ON CONFLICT (business_opportunity_id, claim_id) DO NOTHING;
  INSERT INTO public.opportunity_claims (research_session_id, business_opportunity_id, claim_id)
  SELECT p_session_id, v_opportunity_id, c FROM unnest(v_embedded.o_claim_ids) AS c
  ON CONFLICT (business_opportunity_id, claim_id) DO NOTHING;

  PERFORM public.save_stage_checkpoint(p_session_id, p_checkpoint);
  RETURN v_opportunity_id;
END
$$;

-- One opportunity_scores row per opportunity. Only the dimensions present in the
-- payload change; a null value means the score is unavailable.
CREATE FUNCTION public.persist_scores_unit(
  p_session_id uuid, p_payload jsonb, p_checkpoint jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  r_entry record;
  v_values jsonb;
  v_rationales jsonb;
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  FOR r_entry IN
    SELECT x."opportunityId" AS opportunity_id, x.scores
    FROM jsonb_array_elements(coalesce(p_payload -> 'opportunities', '[]'::jsonb)) AS a(elem)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x("opportunityId" uuid, scores jsonb)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.business_opportunities o
      WHERE o.id = r_entry.opportunity_id AND o.research_session_id = p_session_id
    ) THEN
      RAISE EXCEPTION 'opportunity not found in session' USING ERRCODE = 'P0002';
    END IF;
    IF EXISTS (
      SELECT 1
      FROM jsonb_array_elements(coalesce(r_entry.scores, '[]'::jsonb)) AS a(elem)
      CROSS JOIN LATERAL jsonb_to_record(a.elem) AS s(dimension text)
      WHERE s.dimension IS NULL OR s.dimension NOT IN (
        'frequency', 'pain_intensity', 'existing_spending', 'willingness_to_pay',
        'market_size', 'competition', 'accessibility', 'feasibility'
      )
    ) THEN
      RAISE EXCEPTION 'unknown score dimension' USING ERRCODE = '22023';
    END IF;

    SELECT coalesce(jsonb_object_agg(s.dimension, s.value), '{}'::jsonb),
           coalesce(jsonb_object_agg(s.dimension, s.rationale), '{}'::jsonb)
      INTO v_values, v_rationales
      FROM jsonb_array_elements(coalesce(r_entry.scores, '[]'::jsonb)) AS a(elem)
      CROSS JOIN LATERAL jsonb_to_record(a.elem) AS s(dimension text, value integer, rationale text);

    INSERT INTO public.opportunity_scores (business_opportunity_id)
    VALUES (r_entry.opportunity_id)
    ON CONFLICT (business_opportunity_id) DO NOTHING;

    UPDATE public.opportunity_scores os
      SET frequency          = CASE WHEN v_values ? 'frequency'          THEN (v_values ->> 'frequency')::smallint          ELSE os.frequency END,
          pain_intensity     = CASE WHEN v_values ? 'pain_intensity'     THEN (v_values ->> 'pain_intensity')::smallint     ELSE os.pain_intensity END,
          existing_spending  = CASE WHEN v_values ? 'existing_spending'  THEN (v_values ->> 'existing_spending')::smallint  ELSE os.existing_spending END,
          willingness_to_pay = CASE WHEN v_values ? 'willingness_to_pay' THEN (v_values ->> 'willingness_to_pay')::smallint ELSE os.willingness_to_pay END,
          market_size        = CASE WHEN v_values ? 'market_size'        THEN (v_values ->> 'market_size')::smallint        ELSE os.market_size END,
          competition        = CASE WHEN v_values ? 'competition'        THEN (v_values ->> 'competition')::smallint        ELSE os.competition END,
          accessibility      = CASE WHEN v_values ? 'accessibility'      THEN (v_values ->> 'accessibility')::smallint      ELSE os.accessibility END,
          feasibility        = CASE WHEN v_values ? 'feasibility'        THEN (v_values ->> 'feasibility')::smallint        ELSE os.feasibility END,
          rationale          = os.rationale || v_rationales
      WHERE os.business_opportunity_id = r_entry.opportunity_id;
  END LOOP;
  PERFORM public.save_stage_checkpoint(p_session_id, p_checkpoint);
END
$$;

-- ===========================================================================
-- 6. Unit functions: Evidence Auditor (status-changing; set ph.status_write)
-- ===========================================================================

-- Order inside the one transaction: flag, accessibility, duplicate marks, contradicting
-- links, claim statuses, checkpoint. The deferred triggers of migration 2 evaluate at
-- commit, so a verified claim without support rolls the whole batch back (23514).
CREATE FUNCTION public.apply_audit_batch(
  p_session_id uuid, p_batch jsonb, p_checkpoint jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  r_entry record;
  v_ids uuid[];
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  PERFORM set_config('ph.status_write', 'on', true);

  FOR r_entry IN
    SELECT x."sourceId" AS source_id, x.status
    FROM jsonb_array_elements(coalesce(p_batch -> 'accessibility', '[]'::jsonb)) AS a(elem)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x("sourceId" uuid, status text)
  LOOP
    IF r_entry.status IS NULL OR r_entry.status NOT IN ('accessible', 'inaccessible') THEN
      RAISE EXCEPTION 'invalid accessibility status' USING ERRCODE = '22023';
    END IF;
    UPDATE public.sources s
      SET accessibility_status = r_entry.status, accessibility_checked_at = now()
      WHERE s.id = r_entry.source_id AND s.research_session_id = p_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'source not found in session' USING ERRCODE = 'P0002';
    END IF;
  END LOOP;

  FOR r_entry IN
    SELECT x."sourceId" AS source_id, x."duplicateOfSourceId" AS duplicate_of_source_id
    FROM jsonb_array_elements(coalesce(p_batch -> 'duplicates', '[]'::jsonb)) AS a(elem)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x("sourceId" uuid, "duplicateOfSourceId" uuid)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.sources s
      WHERE s.id = r_entry.duplicate_of_source_id AND s.research_session_id = p_session_id
    ) THEN
      RAISE EXCEPTION 'source not found in session' USING ERRCODE = 'P0002';
    END IF;
    UPDATE public.sources s
      SET duplicate_of_source_id = r_entry.duplicate_of_source_id
      WHERE s.id = r_entry.source_id AND s.research_session_id = p_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'source not found in session' USING ERRCODE = 'P0002';
    END IF;
  END LOOP;

  -- A contradicting link overrides an existing supporting link of the same pair.
  -- A supporting upsert elsewhere never downgrades a contradicts link.
  FOR r_entry IN
    SELECT x."claimId" AS claim_id, x.evidence
    FROM jsonb_array_elements(coalesce(p_batch -> 'contradictions', '[]'::jsonb)) AS a(elem)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x("claimId" uuid, evidence jsonb)
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.claims c
      WHERE c.id = r_entry.claim_id AND c.research_session_id = p_session_id
    ) THEN
      RAISE EXCEPTION 'claim not found in session' USING ERRCODE = 'P0002';
    END IF;
    SELECT e.o_evidence_ids INTO v_ids
      FROM public.persist_embedded_findings(
        p_session_id, jsonb_build_array(r_entry.evidence), '[]'::jsonb
      ) AS e;
    INSERT INTO public.claim_evidence (research_session_id, claim_id, evidence_record_id, stance)
    VALUES (p_session_id, r_entry.claim_id, v_ids[1], 'contradicts')
    ON CONFLICT (claim_id, evidence_record_id) DO UPDATE SET stance = 'contradicts';
  END LOOP;

  FOR r_entry IN
    SELECT x."claimId" AS claim_id, x."auditStatus" AS audit_status
    FROM jsonb_array_elements(coalesce(p_batch -> 'claimStatuses', '[]'::jsonb)) AS a(elem)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x("claimId" uuid, "auditStatus" text)
  LOOP
    UPDATE public.claims c
      SET audit_status = r_entry.audit_status
      WHERE c.id = r_entry.claim_id AND c.research_session_id = p_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'claim not found in session' USING ERRCODE = 'P0002';
    END IF;
  END LOOP;

  PERFORM public.save_stage_checkpoint(p_session_id, p_checkpoint);
END
$$;

CREATE FUNCTION public.persist_opportunity_audit(
  p_session_id uuid, p_payload jsonb, p_checkpoint jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  r_entry record;
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  PERFORM set_config('ph.status_write', 'on', true);

  FOR r_entry IN
    SELECT x."opportunityId" AS opportunity_id, x."auditStatus" AS audit_status,
           x."confidenceLevel" AS confidence_level, x."findingCodes" AS finding_codes, x.summary
    FROM jsonb_array_elements(coalesce(p_payload -> 'audits', '[]'::jsonb)) AS a(elem)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x(
      "opportunityId" uuid, "auditStatus" text, "confidenceLevel" text, "findingCodes" jsonb, summary text
    )
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM public.business_opportunities o
      WHERE o.id = r_entry.opportunity_id AND o.research_session_id = p_session_id
    ) THEN
      RAISE EXCEPTION 'opportunity not found in session' USING ERRCODE = 'P0002';
    END IF;
    INSERT INTO public.opportunity_audits (
      business_opportunity_id, audit_status, confidence_level, finding_codes, findings
    ) VALUES (
      r_entry.opportunity_id, r_entry.audit_status, r_entry.confidence_level,
      ARRAY(SELECT jsonb_array_elements_text(coalesce(r_entry.finding_codes, '[]'::jsonb))),
      r_entry.summary
    )
    ON CONFLICT (business_opportunity_id) DO UPDATE
      SET audit_status     = EXCLUDED.audit_status,
          confidence_level = EXCLUDED.confidence_level,
          finding_codes    = EXCLUDED.finding_codes,
          findings         = EXCLUDED.findings;
  END LOOP;

  FOR r_entry IN
    SELECT x."painPointId" AS pain_point_id, x."confidenceLevel" AS confidence_level
    FROM jsonb_array_elements(coalesce(p_payload -> 'painPointConfidence', '[]'::jsonb)) AS a(elem)
    CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x("painPointId" uuid, "confidenceLevel" text)
  LOOP
    UPDATE public.pain_points pp
      SET confidence_level = r_entry.confidence_level
      WHERE pp.id = r_entry.pain_point_id AND pp.research_session_id = p_session_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'pain point not found in session' USING ERRCODE = 'P0002';
    END IF;
  END LOOP;

  PERFORM public.save_stage_checkpoint(p_session_id, p_checkpoint);
END
$$;

-- Flag, status, and checked-at in one statement. 'unchecked' is never written.
CREATE FUNCTION public.record_source_accessibility(
  p_session_id uuid, p_source_id uuid, p_status text
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('accessible', 'inaccessible') THEN
    RAISE EXCEPTION 'invalid accessibility status' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('ph.status_write', 'on', true);
  UPDATE public.sources s
    SET accessibility_status = p_status, accessibility_checked_at = now()
    WHERE s.id = p_source_id AND s.research_session_id = p_session_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'source not found in session' USING ERRCODE = 'P0002';
  END IF;
END
$$;

-- ===========================================================================
-- 7. Limitations and run details
-- ===========================================================================

-- Upsert by (session, stage, code); the stored count becomes the given count.
-- The stage and code CHECK constraints reject unknown values (23514).
CREATE FUNCTION public.record_research_limitations(
  p_session_id uuid, p_stage text, p_items jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  PERFORM public.assert_research_session(p_session_id);
  INSERT INTO public.research_limitations (research_session_id, stage, code, count)
  SELECT p_session_id, p_stage, x.code, coalesce(x.count, 1)
  FROM jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) AS a(elem)
  CROSS JOIN LATERAL jsonb_to_record(a.elem) AS x(code text, count integer)
  ON CONFLICT (research_session_id, stage, code) DO UPDATE SET count = EXCLUDED.count;
END
$$;

-- Updates only the single running row of the stage. Returns false when none exists.
-- Stores no prompt text and no response text (Requirement 21.7).
CREATE FUNCTION public.record_agent_run_details(
  p_session_id uuid, p_stage text, p_model text, p_prompt_version text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_run_id uuid;
BEGIN
  SELECT ar.id INTO v_run_id
    FROM public.agent_runs ar
    WHERE ar.research_session_id = p_session_id AND ar.stage = p_stage AND ar.status = 'running'
    ORDER BY ar.started_at DESC, ar.id
    LIMIT 1
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  UPDATE public.agent_runs ar
    SET model = p_model, prompt_version = p_prompt_version
    WHERE ar.id = v_run_id;
  RETURN true;
END
$$;

-- ===========================================================================
-- 8. Read helpers (STABLE, session-scoped by their callers)
-- ===========================================================================

-- A text column that holds a JSON array (written by the persist functions). Older or
-- plain text becomes a one-element array; null becomes an empty array.
CREATE FUNCTION public.json_text_array(p_text text) RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_text IS NULL OR btrim(p_text) = '' THEN
    RETURN '[]'::jsonb;
  END IF;
  IF left(btrim(p_text), 1) = '[' THEN
    RETURN p_text::jsonb;
  END IF;
  RETURN jsonb_build_array(p_text);
EXCEPTION WHEN invalid_text_representation THEN
  RETURN jsonb_build_array(p_text);
END
$$;

CREATE FUNCTION public.source_json(s public.sources) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'sourceId', s.id,
    'sourceType', s.source_type,
    'url', s.url,
    'canonicalUrl', s.canonical_url,
    'title', s.title,
    'publishedAt', s.published_at,
    'collectedAt', s.collected_at,
    'accessibility', s.accessibility_status,
    'contentHash', s.content_hash,
    'extractedContent', s.extracted_content,
    'duplicateOfSourceId', s.duplicate_of_source_id
  )
$$;

CREATE FUNCTION public.evidence_json(e public.evidence_records, p_stance text) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'evidenceId', e.id,
    'excerpt', e.excerpt,
    'excerptOrigin', e.excerpt_origin,
    'evidenceClass', e.evidence_class,
    'stance', p_stance,
    'source', (
      SELECT public.source_json(s) FROM public.sources s
      WHERE s.id = e.source_id AND s.research_session_id = e.research_session_id
    )
  )
$$;

CREATE FUNCTION public.claim_json(c public.claims) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'claimId', c.id,
    'statement', c.statement,
    'claimType', c.claim_type,
    'auditStatus', c.audit_status,
    'minIndependentSources', c.min_independent_sources,
    'evidenceIds', coalesce((
      SELECT jsonb_agg(ce.evidence_record_id ORDER BY ce.created_at, ce.id)
      FROM public.claim_evidence ce
      WHERE ce.claim_id = c.id AND ce.research_session_id = c.research_session_id
    ), '[]'::jsonb)
  )
$$;

-- Claims in the order of the given id array, inside one session.
CREATE FUNCTION public.claims_json_by_ids(p_session_id uuid, p_claim_ids uuid[]) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(public.claim_json(c) ORDER BY i.ord), '[]'::jsonb)
  FROM unnest(p_claim_ids) WITH ORDINALITY AS i(claim_id, ord)
  JOIN public.claims c ON c.id = i.claim_id AND c.research_session_id = p_session_id
$$;

-- Each evidence record linked to any of the claims, once, in creation order.
CREATE FUNCTION public.evidence_of_claims_json(p_session_id uuid, p_claim_ids uuid[]) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(public.evidence_json(e, NULL) ORDER BY e.created_at, e.id), '[]'::jsonb)
  FROM public.evidence_records e
  WHERE e.research_session_id = p_session_id
    AND e.id IN (
      SELECT ce.evidence_record_id FROM public.claim_evidence ce
      WHERE ce.research_session_id = p_session_id AND ce.claim_id = ANY (p_claim_ids)
    )
$$;

CREATE FUNCTION public.pain_point_json(pp public.pain_points) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'painPointId', pp.id,
    'title', pp.title,
    'description', pp.description,
    'category', pp.category,
    'validationStatus', pp.validation_status,
    'observedFrequency', pp.observed_frequency,
    'estimatedIntensity', pp.estimated_intensity,
    'claims', public.claims_json_by_ids(
      pp.research_session_id,
      ARRAY(
        SELECT l.claim_id FROM public.pain_point_claims l
        WHERE l.pain_point_id = pp.id AND l.research_session_id = pp.research_session_id
        ORDER BY l.created_at, l.id
      )
    ),
    'evidence', coalesce((
      SELECT jsonb_agg(public.evidence_json(e, NULL) ORDER BY e.created_at, e.id)
      FROM public.pain_point_evidence l
      JOIN public.evidence_records e
        ON e.id = l.evidence_record_id AND e.research_session_id = l.research_session_id
      WHERE l.pain_point_id = pp.id AND l.research_session_id = pp.research_session_id
    ), '[]'::jsonb)
  )
$$;

-- One Competitor row as it applies to one Pain_Point.
CREATE FUNCTION public.competitor_json(c public.competitors, p_pain_point_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH claim_ids AS (
    SELECT ARRAY(
      SELECT l.claim_id FROM public.competitor_claims l
      WHERE l.competitor_id = c.id AND l.research_session_id = c.research_session_id
      ORDER BY l.created_at, l.id
    ) AS ids
  )
  SELECT jsonb_build_object(
    'competitorId', c.id,
    'painPointId', p_pain_point_id,
    'name', c.name,
    'competitorType', c.competitor_type,
    'websiteUrl', c.website_url,
    'features', c.features,
    'businessModel', c.business_model,
    'limitations', public.json_text_array(c.limitations),
    'coverage', coalesce((
      SELECT cpp.coverage FROM public.competitor_pain_points cpp
      WHERE cpp.competitor_id = c.id AND cpp.pain_point_id = p_pain_point_id
        AND cpp.research_session_id = c.research_session_id
    ), 'none'),
    'limitationNote', (
      SELECT cpp.limitation_note FROM public.competitor_pain_points cpp
      WHERE cpp.competitor_id = c.id AND cpp.pain_point_id = p_pain_point_id
        AND cpp.research_session_id = c.research_session_id
    ),
    'pricingStatus', c.pricing_status,
    'pricing', c.pricing,
    'claims', public.claims_json_by_ids(c.research_session_id, (SELECT ids FROM claim_ids)),
    'evidence', public.evidence_of_claims_json(c.research_session_id, (SELECT ids FROM claim_ids))
  )
$$;

CREATE FUNCTION public.market_gap_json(g public.market_gaps) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH claim_ids AS (
    SELECT ARRAY(
      SELECT l.claim_id FROM public.market_gap_claims l
      WHERE l.market_gap_id = g.id AND l.research_session_id = g.research_session_id
      ORDER BY l.created_at, l.id
    ) AS ids
  )
  SELECT jsonb_build_object(
    'marketGapId', g.id,
    'painPointId', g.pain_point_id,
    'title', g.title,
    'description', g.description,
    'claims', public.claims_json_by_ids(g.research_session_id, (SELECT ids FROM claim_ids)),
    'evidence', public.evidence_of_claims_json(g.research_session_id, (SELECT ids FROM claim_ids))
  )
$$;

-- The card of one Opportunity. The source indicator lists each Pool_Source cited by
-- the evidence of the Opportunity's claims.
CREATE FUNCTION public.opportunity_card_json(o public.business_opportunities) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'opportunityId', o.id,
    'painPointId', o.pain_point_id,
    'painPointTitle', (
      SELECT pp.title FROM public.pain_points pp
      WHERE pp.id = o.pain_point_id AND pp.research_session_id = o.research_session_id
    ),
    'name', o.name,
    'shortDescription', coalesce(o.short_description, left(o.description, 500)),
    'auditStatus', (
      SELECT a.audit_status FROM public.opportunity_audits a WHERE a.business_opportunity_id = o.id
    ),
    'sources', coalesce((
      SELECT jsonb_agg(jsonb_build_object('sourceId', s.id, 'sourceType', s.source_type)
                       ORDER BY s.canonical_url, s.id)
      FROM public.sources s
      WHERE s.research_session_id = o.research_session_id
        AND s.id IN (
          SELECT e.source_id
          FROM public.opportunity_claims oc
          JOIN public.claim_evidence ce
            ON ce.claim_id = oc.claim_id AND ce.research_session_id = oc.research_session_id
          JOIN public.evidence_records e
            ON e.id = ce.evidence_record_id AND e.research_session_id = ce.research_session_id
          WHERE oc.business_opportunity_id = o.id AND oc.research_session_id = o.research_session_id
        )
    ), '[]'::jsonb)
  )
$$;

CREATE FUNCTION public.opportunity_cards_json(p_session_id uuid, p_pain_point_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(public.opportunity_card_json(o) ORDER BY o.created_at, o.id), '[]'::jsonb)
  FROM public.business_opportunities o
  WHERE o.research_session_id = p_session_id
    AND (p_pain_point_id IS NULL OR o.pain_point_id = p_pain_point_id)
$$;

-- Competitors that address one Pain_Point, and Market_Gaps of one Pain_Point.
CREATE FUNCTION public.competitors_of_pain_point_json(p_session_id uuid, p_pain_point_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(public.competitor_json(c, p_pain_point_id) ORDER BY l.created_at, l.id), '[]'::jsonb)
  FROM public.competitor_pain_points l
  JOIN public.competitors c ON c.id = l.competitor_id AND c.research_session_id = l.research_session_id
  WHERE l.research_session_id = p_session_id AND l.pain_point_id = p_pain_point_id
$$;

CREATE FUNCTION public.market_gaps_of_pain_point_json(p_session_id uuid, p_pain_point_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(public.market_gap_json(g) ORDER BY g.created_at, g.id), '[]'::jsonb)
  FROM public.market_gaps g
  WHERE g.research_session_id = p_session_id AND g.pain_point_id = p_pain_point_id
$$;

-- ===========================================================================
-- 9. The nine read functions of the ResultsReader (STABLE, session-scoped, jsonb)
--    An id outside p_session_id answers like a missing one.
-- ===========================================================================

CREATE FUNCTION public.read_overview(p_session_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'audienceProfile', (
      SELECT jsonb_build_object(
        'summary', ap.summary,
        'segments', ap.segments,
        'communities', ap.communities,
        'vocabulary', ap.vocabulary,
        'queryPlan', ap.query_plan,
        'marketPhrases', ap.market_phrases,
        'builtWithoutEvidence', ap.built_without_evidence
      )
      FROM public.audience_profiles ap WHERE ap.research_session_id = p_session_id
    ),
    'painPoints', coalesce((
      SELECT jsonb_agg(public.pain_point_json(pp) ORDER BY pp.created_at, pp.id)
      FROM public.pain_points pp WHERE pp.research_session_id = p_session_id
    ), '[]'::jsonb),
    'opportunities', public.opportunity_cards_json(p_session_id, NULL),
    'limitations', coalesce((
      SELECT jsonb_agg(jsonb_build_object('stage', l.stage, 'code', l.code, 'count', l.count)
                       ORDER BY l.stage, l.code)
      FROM public.research_limitations l WHERE l.research_session_id = p_session_id
    ), '[]'::jsonb),
    'competitorCount', (
      SELECT count(*) FROM public.competitors c WHERE c.research_session_id = p_session_id
    ),
    'claimCountsByAuditStatus', jsonb_build_object(
      'verified', (SELECT count(*) FROM public.claims c WHERE c.research_session_id = p_session_id AND c.audit_status = 'verified'),
      'partially_supported', (SELECT count(*) FROM public.claims c WHERE c.research_session_id = p_session_id AND c.audit_status = 'partially_supported'),
      'unsupported', (SELECT count(*) FROM public.claims c WHERE c.research_session_id = p_session_id AND c.audit_status = 'unsupported'),
      'contradicted', (SELECT count(*) FROM public.claims c WHERE c.research_session_id = p_session_id AND c.audit_status = 'contradicted'),
      'needs_review', (SELECT count(*) FROM public.claims c WHERE c.research_session_id = p_session_id AND c.audit_status = 'needs_review')
    )
  )
$$;

CREATE FUNCTION public.read_pain_points(p_session_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'painPoints', coalesce((
      SELECT jsonb_agg(public.pain_point_json(pp) ORDER BY pp.created_at, pp.id)
      FROM public.pain_points pp WHERE pp.research_session_id = p_session_id
    ), '[]'::jsonb)
  )
$$;

CREATE FUNCTION public.read_pain_point_detail(p_session_id uuid, p_pain_point_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'painPoint', public.pain_point_json(pp),
    'competitors', public.competitors_of_pain_point_json(p_session_id, pp.id),
    'marketGaps', public.market_gaps_of_pain_point_json(p_session_id, pp.id),
    'opportunities', public.opportunity_cards_json(p_session_id, pp.id)
  )
  FROM public.pain_points pp
  WHERE pp.id = p_pain_point_id AND pp.research_session_id = p_session_id
$$;

CREATE FUNCTION public.read_market_analysis(p_session_id uuid, p_pain_point_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH scope AS (
    SELECT pp.id, pp.created_at
    FROM public.pain_points pp
    WHERE pp.research_session_id = p_session_id
      AND (p_pain_point_id IS NULL OR pp.id = p_pain_point_id)
  )
  SELECT jsonb_build_object(
    'analyses', coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'painPointId', sc.id,
          'summary', (
            SELECT ma.summary FROM public.market_analyses ma
            WHERE ma.research_session_id = p_session_id AND ma.pain_point_id = sc.id
          ),
          'competitors', public.competitors_of_pain_point_json(p_session_id, sc.id),
          'marketGaps', public.market_gaps_of_pain_point_json(p_session_id, sc.id)
        )
        ORDER BY sc.created_at, sc.id
      )
      FROM scope sc
    ), '[]'::jsonb),
    'marketContext', (
      SELECT jsonb_build_object(
        'indicators', coalesce((
          SELECT jsonb_agg(
            jsonb_build_object(
              'indicatorCode', i."indicatorCode",
              'countryCode', i."countryCode",
              'year', i."year",
              'value', i."value",
              'source', public.source_json(s)
            )
            ORDER BY a.ord
          )
          FROM jsonb_array_elements(ma.audience_context -> 'indicators') WITH ORDINALITY AS a(elem, ord)
          CROSS JOIN LATERAL jsonb_to_record(a.elem) AS i(
            "indicatorCode" text, "countryCode" text, "year" integer, "value" numeric, "sourceId" uuid
          )
          JOIN public.sources s ON s.id = i."sourceId" AND s.research_session_id = p_session_id
        ), '[]'::jsonb),
        'claims', public.claims_json_by_ids(
          p_session_id,
          ARRAY(
            SELECT jsonb_array_elements_text(coalesce(ma.audience_context -> 'claimIds', '[]'::jsonb))::uuid
          )
        )
      )
      FROM public.market_analyses ma
      WHERE ma.research_session_id = p_session_id
        AND ma.pain_point_id IS NULL
        AND (p_pain_point_id IS NULL OR EXISTS (SELECT 1 FROM scope))
    )
  )
$$;

CREATE FUNCTION public.read_opportunities(p_session_id uuid, p_pain_point_id uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT jsonb_build_object('opportunities', public.opportunity_cards_json(p_session_id, p_pain_point_id))
$$;

CREATE FUNCTION public.read_opportunity_detail(p_session_id uuid, p_opportunity_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH claim_ids AS (
    SELECT ARRAY(
      SELECT l.claim_id FROM public.opportunity_claims l
      WHERE l.business_opportunity_id = p_opportunity_id AND l.research_session_id = p_session_id
      ORDER BY l.created_at, l.id
    ) AS ids
  )
  SELECT jsonb_build_object(
    'opportunityId', o.id,
    'painPointId', o.pain_point_id,
    'painPointTitle', coalesce((
      SELECT pp.title FROM public.pain_points pp
      WHERE pp.id = o.pain_point_id AND pp.research_session_id = p_session_id
    ), ''),
    'name', o.name,
    'description', o.description,
    'targetCustomers', o.target_customers,
    'proposedSolution', o.proposed_solution,
    'valueProposition', o.value_proposition,
    'mainFeatures', o.main_features,
    'differentiation', o.differentiation,
    'businessModel', o.business_model,
    'monetizationStrategy', o.monetization_strategy,
    'pricingHypotheses', o.pricing_hypotheses,
    'goToMarketStrategy', o.go_to_market,
    'initialReleaseScope', o.initial_release_scope,
    'preliminaryFeasibility', o.feasibility,
    'risksAndAssumptions', public.json_text_array(o.risks_assumptions),
    'successMetrics', public.json_text_array(o.success_metrics),
    'auditStatus', (
      SELECT a.audit_status FROM public.opportunity_audits a WHERE a.business_opportunity_id = o.id
    ),
    'persona', o.persona,
    'scores', coalesce((
      SELECT jsonb_agg(
        jsonb_build_object('dimension', d.dimension, 'value', d.score, 'rationale', os.rationale ->> d.dimension)
        ORDER BY d.n
      )
      FROM public.opportunity_scores os
      CROSS JOIN LATERAL (VALUES
        (1, 'frequency', os.frequency),
        (2, 'pain_intensity', os.pain_intensity),
        (3, 'existing_spending', os.existing_spending),
        (4, 'willingness_to_pay', os.willingness_to_pay),
        (5, 'market_size', os.market_size),
        (6, 'competition', os.competition),
        (7, 'accessibility', os.accessibility),
        (8, 'feasibility', os.feasibility)
      ) AS d(n, dimension, score)
      WHERE os.business_opportunity_id = o.id
        AND (d.score IS NOT NULL OR os.rationale ? d.dimension)
    ), '[]'::jsonb),
    'competitors', coalesce((
      SELECT jsonb_agg(public.competitor_json(c, o.pain_point_id) ORDER BY l.created_at, l.id)
      FROM public.opportunity_competitors l
      JOIN public.competitors c ON c.id = l.competitor_id AND c.research_session_id = l.research_session_id
      WHERE l.business_opportunity_id = o.id AND l.research_session_id = p_session_id
    ), '[]'::jsonb),
    'marketGaps', coalesce((
      SELECT jsonb_agg(public.market_gap_json(g) ORDER BY l.created_at, l.id)
      FROM public.opportunity_market_gaps l
      JOIN public.market_gaps g ON g.id = l.market_gap_id AND g.research_session_id = l.research_session_id
      WHERE l.business_opportunity_id = o.id AND l.research_session_id = p_session_id
    ), '[]'::jsonb),
    'claims', public.claims_json_by_ids(p_session_id, (SELECT ids FROM claim_ids)),
    'evidence', public.evidence_of_claims_json(p_session_id, (SELECT ids FROM claim_ids))
  )
  FROM public.business_opportunities o
  WHERE o.id = p_opportunity_id AND o.research_session_id = p_session_id
$$;

-- Keyset pagination on (created_at, id). The cursor is opaque to callers:
-- '<UTC timestamp, microseconds>|<evidence id>'. A claim or opportunity scope also
-- reports the stance of its links ('contradicts' wins over 'supports').
CREATE FUNCTION public.read_evidence_page(
  p_session_id uuid,
  p_kind       text,
  p_filter_id  uuid,
  p_limit      integer,
  p_cursor     text
) RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_limit    integer := greatest(coalesce(p_limit, 0), 0);
  v_after_ts timestamptz;
  v_after_id uuid;
  v_items    jsonb;
  v_total    bigint;
  v_next     text;
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('all', 'claim', 'painPoint', 'opportunity') THEN
    RAISE EXCEPTION 'unknown evidence filter' USING ERRCODE = '22023';
  END IF;
  IF p_cursor IS NOT NULL THEN
    v_after_ts := (split_part(p_cursor, '|', 1) || '+00')::timestamptz;
    v_after_id := split_part(p_cursor, '|', 2)::uuid;
  END IF;

  SELECT coalesce(jsonb_agg(x.item ORDER BY x.rn) FILTER (WHERE x.rn <= v_limit), '[]'::jsonb),
         count(*),
         max(x.cursor) FILTER (WHERE x.rn = v_limit)
    INTO v_items, v_total, v_next
    FROM (
      SELECT row_number() OVER (ORDER BY e.created_at, e.id) AS rn,
             to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '|' || e.id::text AS cursor,
             public.evidence_json(
               e,
               CASE
                 WHEN p_kind = 'claim' THEN (
                   SELECT CASE WHEN bool_or(ce.stance = 'contradicts') THEN 'contradicts' ELSE 'supports' END
                   FROM public.claim_evidence ce
                   WHERE ce.evidence_record_id = e.id AND ce.claim_id = p_filter_id
                     AND ce.research_session_id = p_session_id
                 )
                 WHEN p_kind = 'opportunity' THEN (
                   SELECT CASE WHEN bool_or(ce.stance = 'contradicts') THEN 'contradicts' ELSE 'supports' END
                   FROM public.claim_evidence ce
                   JOIN public.opportunity_claims oc
                     ON oc.claim_id = ce.claim_id AND oc.research_session_id = ce.research_session_id
                   WHERE ce.evidence_record_id = e.id AND oc.business_opportunity_id = p_filter_id
                     AND ce.research_session_id = p_session_id
                 )
                 ELSE NULL
               END
             ) AS item
      FROM public.evidence_records e
      WHERE e.research_session_id = p_session_id
        AND (v_after_ts IS NULL OR (e.created_at, e.id) > (v_after_ts, v_after_id))
        AND (
          p_kind = 'all'
          OR (p_kind = 'claim' AND EXISTS (
            SELECT 1 FROM public.claim_evidence ce
            WHERE ce.evidence_record_id = e.id AND ce.claim_id = p_filter_id
              AND ce.research_session_id = p_session_id))
          OR (p_kind = 'painPoint' AND EXISTS (
            SELECT 1 FROM public.pain_point_evidence l
            WHERE l.evidence_record_id = e.id AND l.pain_point_id = p_filter_id
              AND l.research_session_id = p_session_id))
          OR (p_kind = 'opportunity' AND EXISTS (
            SELECT 1 FROM public.claim_evidence ce
            JOIN public.opportunity_claims oc
              ON oc.claim_id = ce.claim_id AND oc.research_session_id = ce.research_session_id
            WHERE ce.evidence_record_id = e.id AND oc.business_opportunity_id = p_filter_id
              AND ce.research_session_id = p_session_id))
        )
      ORDER BY e.created_at, e.id
      LIMIT v_limit + 1
    ) x;

  RETURN jsonb_build_object(
    'items', v_items,
    'nextCursor', CASE WHEN v_limit > 0 AND v_total > v_limit THEN to_jsonb(v_next) ELSE 'null'::jsonb END
  );
END
$$;

CREATE FUNCTION public.read_opportunity_audit(p_session_id uuid, p_opportunity_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH claim_ids AS (
    SELECT ARRAY(
      SELECT l.claim_id FROM public.opportunity_claims l
      WHERE l.business_opportunity_id = p_opportunity_id AND l.research_session_id = p_session_id
      ORDER BY l.created_at, l.id
    ) AS ids
  ),
  cited AS (
    SELECT e.id, e.created_at, e.source_id, e.excerpt, e.research_session_id,
           bool_or(ce.stance = 'contradicts') AS is_contradicting
    FROM public.claim_evidence ce
    JOIN public.evidence_records e
      ON e.id = ce.evidence_record_id AND e.research_session_id = ce.research_session_id
    WHERE ce.research_session_id = p_session_id AND ce.claim_id IN (SELECT unnest(ids) FROM claim_ids)
    GROUP BY e.id
  )
  SELECT jsonb_build_object(
    'opportunityId', o.id,
    'auditStatus', a.audit_status,
    'confidenceLevel', a.confidence_level,
    'findingCodes', to_jsonb(a.finding_codes),
    'summary', coalesce(a.findings, ''),
    'claims', public.claims_json_by_ids(p_session_id, (SELECT ids FROM claim_ids)),
    'contradictingEvidence', coalesce((
      SELECT jsonb_agg(public.evidence_json(e, 'contradicts') ORDER BY e.created_at, e.id)
      FROM cited ci JOIN public.evidence_records e ON e.id = ci.id
      WHERE ci.is_contradicting
    ), '[]'::jsonb),
    'sources', coalesce((
      SELECT jsonb_agg(public.source_json(s) ORDER BY s.canonical_url, s.id)
      FROM public.sources s
      WHERE s.research_session_id = p_session_id AND s.id IN (SELECT ci.source_id FROM cited ci)
    ), '[]'::jsonb),
    'excerptsBySource', coalesce((
      SELECT jsonb_agg(
        jsonb_build_object('sourceId', g.source_id, 'excerpts', g.excerpts) ORDER BY g.canonical_url, g.source_id
      )
      FROM (
        SELECT ci.source_id, s.canonical_url,
               jsonb_agg(ci.excerpt ORDER BY ci.created_at, ci.id) AS excerpts
        FROM cited ci
        JOIN public.sources s ON s.id = ci.source_id AND s.research_session_id = p_session_id
        GROUP BY ci.source_id, s.canonical_url
      ) g
    ), '[]'::jsonb)
  )
  FROM public.business_opportunities o
  JOIN public.opportunity_audits a ON a.business_opportunity_id = o.id
  WHERE o.id = p_opportunity_id AND o.research_session_id = p_session_id
$$;

CREATE FUNCTION public.read_trace_bundle(p_session_id uuid, p_opportunity_id uuid) RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH claim_ids AS (
    SELECT ARRAY(
      SELECT l.claim_id FROM public.opportunity_claims l
      WHERE l.business_opportunity_id = p_opportunity_id AND l.research_session_id = p_session_id
      ORDER BY l.created_at, l.id
    ) AS ids
  ),
  cited AS (
    SELECT e.id, e.created_at, e.source_id, e.excerpt, e.excerpt_origin, e.evidence_class,
           array_agg(ce.claim_id ORDER BY ce.created_at, ce.id) AS claim_ids
    FROM public.claim_evidence ce
    JOIN public.evidence_records e
      ON e.id = ce.evidence_record_id AND e.research_session_id = ce.research_session_id
    WHERE ce.research_session_id = p_session_id AND ce.claim_id IN (SELECT unnest(ids) FROM claim_ids)
    GROUP BY e.id
  )
  SELECT jsonb_build_object(
    'opportunityId', o.id,
    'painPoint', jsonb_build_object(
      'painPointId', pp.id, 'title', pp.title, 'description', pp.description
    ),
    'claims', coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'claimId', c.id, 'statement', c.statement, 'claimType', c.claim_type, 'auditStatus', c.audit_status
        )
        ORDER BY i.ord
      )
      FROM unnest((SELECT ids FROM claim_ids)) WITH ORDINALITY AS i(claim_id, ord)
      JOIN public.claims c ON c.id = i.claim_id AND c.research_session_id = p_session_id
    ), '[]'::jsonb),
    'evidence', coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'evidenceId', ci.id,
          'sourceId', ci.source_id,
          'claimIds', to_jsonb(ci.claim_ids),
          'excerpt', ci.excerpt,
          'excerptOrigin', ci.excerpt_origin,
          'evidenceClass', ci.evidence_class
        )
        ORDER BY ci.created_at, ci.id
      )
      FROM cited ci
    ), '[]'::jsonb),
    'sources', coalesce((
      SELECT jsonb_agg(
        jsonb_build_object(
          'sourceId', s.id,
          'sourceType', s.source_type,
          'url', s.url,
          'title', s.title,
          'publishedAt', s.published_at,
          'accessibility', s.accessibility_status
        )
        ORDER BY s.canonical_url, s.id
      )
      FROM public.sources s
      WHERE s.research_session_id = p_session_id AND s.id IN (SELECT ci.source_id FROM cited ci)
    ), '[]'::jsonb)
  )
  FROM public.business_opportunities o
  JOIN public.pain_points pp
    ON pp.id = o.pain_point_id AND pp.research_session_id = o.research_session_id
  WHERE o.id = p_opportunity_id AND o.research_session_id = p_session_id
$$;

-- ===========================================================================
-- 10. Privileges: service_role only (Requirement 7.8)
-- ===========================================================================

REVOKE ALL ON FUNCTION
  public.assert_research_session(uuid),
  public.save_stage_checkpoint(uuid, jsonb),
  public.complete_stage_checkpoint(uuid, text),
  public.persist_embedded_findings(uuid, jsonb, jsonb),
  public.persist_audience_profile(uuid, jsonb, jsonb),
  public.persist_pain_point_unit(uuid, jsonb, jsonb),
  public.persist_validation_unit(uuid, jsonb, jsonb),
  public.persist_competitor_unit(uuid, jsonb, jsonb),
  public.persist_market_context(uuid, jsonb, jsonb),
  public.persist_market_gap_unit(uuid, jsonb, jsonb),
  public.persist_opportunity_unit(uuid, jsonb, jsonb),
  public.persist_scores_unit(uuid, jsonb, jsonb),
  public.apply_audit_batch(uuid, jsonb, jsonb),
  public.persist_opportunity_audit(uuid, jsonb, jsonb),
  public.record_source_accessibility(uuid, uuid, text),
  public.record_research_limitations(uuid, text, jsonb),
  public.record_agent_run_details(uuid, text, text, text),
  public.json_text_array(text),
  public.source_json(public.sources),
  public.evidence_json(public.evidence_records, text),
  public.claim_json(public.claims),
  public.claims_json_by_ids(uuid, uuid[]),
  public.evidence_of_claims_json(uuid, uuid[]),
  public.pain_point_json(public.pain_points),
  public.competitor_json(public.competitors, uuid),
  public.market_gap_json(public.market_gaps),
  public.opportunity_card_json(public.business_opportunities),
  public.opportunity_cards_json(uuid, uuid),
  public.competitors_of_pain_point_json(uuid, uuid),
  public.market_gaps_of_pain_point_json(uuid, uuid),
  public.read_overview(uuid),
  public.read_pain_points(uuid),
  public.read_pain_point_detail(uuid, uuid),
  public.read_market_analysis(uuid, uuid),
  public.read_opportunities(uuid, uuid),
  public.read_opportunity_detail(uuid, uuid),
  public.read_evidence_page(uuid, text, uuid, integer, text),
  public.read_opportunity_audit(uuid, uuid),
  public.read_trace_bundle(uuid, uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.assert_research_session(uuid),
  public.save_stage_checkpoint(uuid, jsonb),
  public.complete_stage_checkpoint(uuid, text),
  public.persist_embedded_findings(uuid, jsonb, jsonb),
  public.persist_audience_profile(uuid, jsonb, jsonb),
  public.persist_pain_point_unit(uuid, jsonb, jsonb),
  public.persist_validation_unit(uuid, jsonb, jsonb),
  public.persist_competitor_unit(uuid, jsonb, jsonb),
  public.persist_market_context(uuid, jsonb, jsonb),
  public.persist_market_gap_unit(uuid, jsonb, jsonb),
  public.persist_opportunity_unit(uuid, jsonb, jsonb),
  public.persist_scores_unit(uuid, jsonb, jsonb),
  public.apply_audit_batch(uuid, jsonb, jsonb),
  public.persist_opportunity_audit(uuid, jsonb, jsonb),
  public.record_source_accessibility(uuid, uuid, text),
  public.record_research_limitations(uuid, text, jsonb),
  public.record_agent_run_details(uuid, text, text, text),
  public.json_text_array(text),
  public.source_json(public.sources),
  public.evidence_json(public.evidence_records, text),
  public.claim_json(public.claims),
  public.claims_json_by_ids(uuid, uuid[]),
  public.evidence_of_claims_json(uuid, uuid[]),
  public.pain_point_json(public.pain_points),
  public.competitor_json(public.competitors, uuid),
  public.market_gap_json(public.market_gaps),
  public.opportunity_card_json(public.business_opportunities),
  public.opportunity_cards_json(uuid, uuid),
  public.competitors_of_pain_point_json(uuid, uuid),
  public.market_gaps_of_pain_point_json(uuid, uuid),
  public.read_overview(uuid),
  public.read_pain_points(uuid),
  public.read_pain_point_detail(uuid, uuid),
  public.read_market_analysis(uuid, uuid),
  public.read_opportunities(uuid, uuid),
  public.read_opportunity_detail(uuid, uuid),
  public.read_evidence_page(uuid, text, uuid, integer, text),
  public.read_opportunity_audit(uuid, uuid),
  public.read_trace_bundle(uuid, uuid)
TO service_role;
