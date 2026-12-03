-- Problem Hunter: Evidence and Opportunities (Spec 05), migration 1 of 3:
-- traceability schema (Requirements 6 and 7).
--
-- Sorts after the Spec 04 migrations (the last one is 20261204001000). Edits no
-- earlier migration. Every column added to an existing table is added nullable
-- (or with a constant default), backfilled from the parent row, then set NOT NULL,
-- so the file applies to a database that already holds rows. No statement here
-- loses data; replacing a single-column foreign key drops a constraint only, and
-- the composite replacement is created in this same file.
--
-- Session scope (Decision D6): every parent table gets UNIQUE (id, research_session_id)
-- and every link references each parent through (parent_id, research_session_id),
-- so the database rejects a link that joins two Research_Sessions.
--
-- No foreign key joins a cache table to any table of this spec (Requirement 6.15).

-- ===========================================================================
-- 1. Parent keys for composite foreign keys (Requirement 7.1)
-- ===========================================================================

ALTER TABLE public.sources
  ADD CONSTRAINT sources_id_session_unique UNIQUE (id, research_session_id);
ALTER TABLE public.claims
  ADD CONSTRAINT claims_id_session_unique UNIQUE (id, research_session_id);
ALTER TABLE public.pain_points
  ADD CONSTRAINT pain_points_id_session_unique UNIQUE (id, research_session_id);
ALTER TABLE public.competitors
  ADD CONSTRAINT competitors_id_session_unique UNIQUE (id, research_session_id);
ALTER TABLE public.market_gaps
  ADD CONSTRAINT market_gaps_id_session_unique UNIQUE (id, research_session_id);
ALTER TABLE public.market_analyses
  ADD CONSTRAINT market_analyses_id_session_unique UNIQUE (id, research_session_id);
ALTER TABLE public.business_opportunities
  ADD CONSTRAINT business_opportunities_id_session_unique UNIQUE (id, research_session_id);

-- ===========================================================================
-- 2. sources: accessibility and duplicate marks (Requirements 6.5, 7.2)
-- ===========================================================================

ALTER TABLE public.sources
  ADD COLUMN accessibility_status     text        NOT NULL DEFAULT 'unchecked',
  ADD COLUMN accessibility_checked_at timestamptz,
  ADD COLUMN duplicate_of_source_id   uuid,
  ADD CONSTRAINT sources_accessibility_status_check
    CHECK (accessibility_status IN ('unchecked', 'accessible', 'inaccessible')),
  ADD CONSTRAINT sources_not_duplicate_of_self
    CHECK (duplicate_of_source_id IS NULL OR duplicate_of_source_id <> id),
  -- Column-list SET NULL keeps research_session_id intact when the original goes away.
  ADD CONSTRAINT sources_duplicate_of_session_fk
    FOREIGN KEY (duplicate_of_source_id, research_session_id)
    REFERENCES public.sources (id, research_session_id)
    ON DELETE SET NULL (duplicate_of_source_id);

CREATE INDEX sources_duplicate_of_source_id_idx ON public.sources (duplicate_of_source_id);

-- ===========================================================================
-- 3. evidence_records: session column, excerpt origin and hash (Requirement 6.5)
-- ===========================================================================

ALTER TABLE public.evidence_records
  ADD COLUMN research_session_id uuid,
  ADD COLUMN excerpt_origin      text,
  ADD COLUMN excerpt_hash        text;

UPDATE public.evidence_records er
  SET research_session_id = s.research_session_id
  FROM public.sources s
  WHERE s.id = er.source_id AND er.research_session_id IS NULL;

-- The origin of a pre-existing row is unknown, so the conservative value is used:
-- a search_snippet can never support a verified claim (Requirement 8.1).
-- The hash uses the same normalization as the application (INT-2): collapse
-- whitespace runs, trim, SHA-256 over UTF-8.
UPDATE public.evidence_records
  SET excerpt_origin = 'search_snippet',
      excerpt_hash   = encode(
        sha256(convert_to(btrim(regexp_replace(excerpt, '\s+', ' ', 'g')), 'UTF8')), 'hex')
  WHERE excerpt_origin IS NULL OR excerpt_hash IS NULL;

ALTER TABLE public.evidence_records
  ALTER COLUMN research_session_id SET NOT NULL,
  ALTER COLUMN excerpt_origin      SET NOT NULL,
  ALTER COLUMN excerpt_hash        SET NOT NULL,
  ADD CONSTRAINT evidence_records_excerpt_origin_check
    CHECK (excerpt_origin IN ('extracted_content', 'search_snippet')),
  ADD CONSTRAINT evidence_records_excerpt_length_check
    CHECK (char_length(excerpt) BETWEEN 1 AND 2000),
  ADD CONSTRAINT evidence_records_id_session_unique UNIQUE (id, research_session_id),
  ADD CONSTRAINT evidence_records_source_excerpt_unique UNIQUE (source_id, excerpt_hash);

ALTER TABLE public.evidence_records DROP CONSTRAINT evidence_records_source_id_fkey;
ALTER TABLE public.evidence_records
  ADD CONSTRAINT evidence_records_source_session_fk
    FOREIGN KEY (source_id, research_session_id)
    REFERENCES public.sources (id, research_session_id) ON DELETE CASCADE;

CREATE INDEX evidence_records_research_session_id_idx ON public.evidence_records (research_session_id);

-- ===========================================================================
-- 4. claims (Requirements 6.6, 6.10)
-- ===========================================================================

ALTER TABLE public.claims
  ADD COLUMN dedupe_key              text,
  ADD COLUMN min_independent_sources smallint NOT NULL DEFAULT 1;

UPDATE public.claims SET dedupe_key = id::text WHERE dedupe_key IS NULL;

ALTER TABLE public.claims
  ALTER COLUMN dedupe_key SET NOT NULL,
  ADD CONSTRAINT claims_session_dedupe_key_unique UNIQUE (research_session_id, dedupe_key),
  ADD CONSTRAINT claims_min_independent_sources_check CHECK (min_independent_sources > 0),
  -- Decision D5: only a documented fact can be verified.
  ADD CONSTRAINT claims_verified_is_fact CHECK (audit_status <> 'verified' OR claim_type = 'fact');

-- ===========================================================================
-- 5. pain_points (Requirement 6.6)
-- ===========================================================================

ALTER TABLE public.pain_points
  ADD COLUMN dedupe_key        text,
  ADD COLUMN validation_status text NOT NULL DEFAULT 'candidate';

UPDATE public.pain_points SET dedupe_key = id::text WHERE dedupe_key IS NULL;

ALTER TABLE public.pain_points
  ALTER COLUMN dedupe_key SET NOT NULL,
  ADD CONSTRAINT pain_points_session_dedupe_key_unique UNIQUE (research_session_id, dedupe_key),
  ADD CONSTRAINT pain_points_validation_status_check
    CHECK (validation_status IN ('candidate', 'validated', 'weak')),
  ADD CONSTRAINT pain_points_observed_frequency_check
    CHECK (observed_frequency IN ('isolated', 'recurring', 'widespread')),
  ADD CONSTRAINT pain_points_estimated_intensity_check
    CHECK (estimated_intensity IN ('low', 'medium', 'high')),
  ADD CONSTRAINT pain_points_confidence_level_check
    CHECK (confidence_level IN ('low', 'medium', 'high'));

-- ===========================================================================
-- 6. competitors (Requirement 6.7)
-- ===========================================================================

ALTER TABLE public.competitors
  ADD COLUMN pricing_status text NOT NULL DEFAULT 'unavailable',
  ADD COLUMN name_key       text;

UPDATE public.competitors
  SET pricing_status = 'documented'
  WHERE pricing IS NOT NULL AND btrim(pricing) <> '';
-- A blank pricing text is not documented pricing: store it as unavailable.
UPDATE public.competitors
  SET pricing = NULL
  WHERE pricing IS NOT NULL AND btrim(pricing) = '';

UPDATE public.competitors
  SET name_key = lower(btrim(regexp_replace(name, '\s+', ' ', 'g')))
  WHERE name_key IS NULL;

ALTER TABLE public.competitors
  ALTER COLUMN name_key SET NOT NULL,
  ADD CONSTRAINT competitors_session_name_key_unique UNIQUE (research_session_id, name_key),
  ADD CONSTRAINT competitors_pricing_status_check
    CHECK (pricing_status IN ('documented', 'unavailable')),
  ADD CONSTRAINT competitors_pricing_documented
    CHECK (pricing_status <> 'documented' OR pricing IS NOT NULL);

-- ===========================================================================
-- 7. opportunity_audits (Requirement 6.8)
-- ===========================================================================

ALTER TABLE public.opportunity_audits
  ADD COLUMN confidence_level text,
  ADD COLUMN finding_codes    text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT opportunity_audits_confidence_level_check
    CHECK (confidence_level IN ('low', 'medium', 'high')),
  ADD CONSTRAINT opportunity_audits_findings_length_check
    CHECK (char_length(findings) <= 1000),
  ADD CONSTRAINT opportunity_audits_opportunity_unique UNIQUE (business_opportunity_id);

-- ===========================================================================
-- 8. New link and support tables (Requirements 6.2, 6.3, 6.9, 7.1, 7.2)
--    Link tables carry created_at only; tables with mutable columns also carry
--    updated_at and the set_updated_at trigger (Requirement 6.13).
-- ===========================================================================

CREATE TABLE public.claim_evidence (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  claim_id            uuid        NOT NULL,
  evidence_record_id  uuid        NOT NULL,
  stance              text        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT claim_evidence_unique UNIQUE (claim_id, evidence_record_id),
  CONSTRAINT claim_evidence_stance_check CHECK (stance IN ('supports', 'contradicts')),
  CONSTRAINT claim_evidence_claim_session_fk FOREIGN KEY (claim_id, research_session_id)
    REFERENCES public.claims (id, research_session_id) ON DELETE CASCADE,
  CONSTRAINT claim_evidence_evidence_session_fk FOREIGN KEY (evidence_record_id, research_session_id)
    REFERENCES public.evidence_records (id, research_session_id) ON DELETE CASCADE
);

CREATE TABLE public.pain_point_claims (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  pain_point_id       uuid        NOT NULL,
  claim_id            uuid        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pain_point_claims_unique UNIQUE (pain_point_id, claim_id),
  CONSTRAINT pain_point_claims_pain_point_session_fk FOREIGN KEY (pain_point_id, research_session_id)
    REFERENCES public.pain_points (id, research_session_id) ON DELETE CASCADE,
  CONSTRAINT pain_point_claims_claim_session_fk FOREIGN KEY (claim_id, research_session_id)
    REFERENCES public.claims (id, research_session_id) ON DELETE CASCADE
);

CREATE TABLE public.competitor_pain_points (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  competitor_id       uuid        NOT NULL,
  pain_point_id       uuid        NOT NULL,
  coverage            text        NOT NULL,
  limitation_note     text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT competitor_pain_points_unique UNIQUE (competitor_id, pain_point_id),
  CONSTRAINT competitor_pain_points_coverage_check CHECK (coverage IN ('none', 'partial', 'full')),
  CONSTRAINT competitor_pain_points_note_length_check
    CHECK (limitation_note IS NULL OR char_length(limitation_note) <= 500),
  CONSTRAINT competitor_pain_points_competitor_session_fk FOREIGN KEY (competitor_id, research_session_id)
    REFERENCES public.competitors (id, research_session_id) ON DELETE CASCADE,
  CONSTRAINT competitor_pain_points_pain_point_session_fk FOREIGN KEY (pain_point_id, research_session_id)
    REFERENCES public.pain_points (id, research_session_id) ON DELETE CASCADE
);

CREATE TABLE public.competitor_claims (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  competitor_id       uuid        NOT NULL,
  claim_id            uuid        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT competitor_claims_unique UNIQUE (competitor_id, claim_id),
  CONSTRAINT competitor_claims_competitor_session_fk FOREIGN KEY (competitor_id, research_session_id)
    REFERENCES public.competitors (id, research_session_id) ON DELETE CASCADE,
  CONSTRAINT competitor_claims_claim_session_fk FOREIGN KEY (claim_id, research_session_id)
    REFERENCES public.claims (id, research_session_id) ON DELETE CASCADE
);

CREATE TABLE public.market_gap_claims (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  market_gap_id       uuid        NOT NULL,
  claim_id            uuid        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT market_gap_claims_unique UNIQUE (market_gap_id, claim_id),
  CONSTRAINT market_gap_claims_gap_session_fk FOREIGN KEY (market_gap_id, research_session_id)
    REFERENCES public.market_gaps (id, research_session_id) ON DELETE CASCADE,
  CONSTRAINT market_gap_claims_claim_session_fk FOREIGN KEY (claim_id, research_session_id)
    REFERENCES public.claims (id, research_session_id) ON DELETE CASCADE
);

CREATE TABLE public.opportunity_market_gaps (
  id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id     uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  business_opportunity_id uuid        NOT NULL,
  market_gap_id           uuid        NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opportunity_market_gaps_unique UNIQUE (business_opportunity_id, market_gap_id),
  CONSTRAINT opportunity_market_gaps_opportunity_session_fk
    FOREIGN KEY (business_opportunity_id, research_session_id)
    REFERENCES public.business_opportunities (id, research_session_id) ON DELETE CASCADE,
  CONSTRAINT opportunity_market_gaps_gap_session_fk FOREIGN KEY (market_gap_id, research_session_id)
    REFERENCES public.market_gaps (id, research_session_id) ON DELETE CASCADE
);

CREATE TABLE public.opportunity_competitors (
  id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id     uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  business_opportunity_id uuid        NOT NULL,
  competitor_id           uuid        NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opportunity_competitors_unique UNIQUE (business_opportunity_id, competitor_id),
  CONSTRAINT opportunity_competitors_opportunity_session_fk
    FOREIGN KEY (business_opportunity_id, research_session_id)
    REFERENCES public.business_opportunities (id, research_session_id) ON DELETE CASCADE,
  CONSTRAINT opportunity_competitors_competitor_session_fk FOREIGN KEY (competitor_id, research_session_id)
    REFERENCES public.competitors (id, research_session_id) ON DELETE CASCADE
);

-- One AI-synthesized interpretation per Research_Session.
CREATE TABLE public.audience_profiles (
  id                     uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id    uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  summary                text        NOT NULL,
  segments               jsonb       NOT NULL DEFAULT '[]'::jsonb,
  communities            jsonb       NOT NULL DEFAULT '[]'::jsonb,
  vocabulary             jsonb       NOT NULL DEFAULT '[]'::jsonb,
  query_plan             jsonb       NOT NULL DEFAULT '[]'::jsonb,
  market_phrases         jsonb       NOT NULL DEFAULT '[]'::jsonb,
  built_without_evidence boolean     NOT NULL DEFAULT false,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT audience_profiles_session_unique UNIQUE (research_session_id)
);

CREATE TABLE public.research_limitations (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  stage               text        NOT NULL,
  code                text        NOT NULL,
  count               integer     NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT research_limitations_session_stage_code_unique UNIQUE (research_session_id, stage, code),
  CONSTRAINT research_limitations_stage_check
    CHECK (stage IN (
      'audience_research', 'pain_discovery', 'pain_validation', 'market_research',
      'market_gap_analysis', 'opportunity_generation', 'opportunity_evaluation', 'evidence_audit'
    )),
  CONSTRAINT research_limitations_code_check
    CHECK (code IN (
      'allotment_exhausted', 'stage_truncated', 'single_source_type', 'no_sources_found',
      'insufficient_evidence', 'items_discarded', 'no_validated_pain_points', 'no_gap_found',
      'no_economic_context', 'commercial_viability_unproven', 'persona_rejected', 'audit_incomplete'
    )),
  CONSTRAINT research_limitations_count_check CHECK (count >= 0)
);

CREATE TABLE public.stage_checkpoints (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  stage               text        NOT NULL,
  version             integer     NOT NULL DEFAULT 1,
  sequence            integer     NOT NULL DEFAULT 0,
  state               jsonb       NOT NULL,
  is_complete         boolean     NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stage_checkpoints_session_stage_unique UNIQUE (research_session_id, stage),
  CONSTRAINT stage_checkpoints_stage_check
    CHECK (stage IN (
      'audience_research', 'pain_discovery', 'pain_validation', 'market_research',
      'market_gap_analysis', 'opportunity_generation', 'opportunity_evaluation', 'evidence_audit'
    )),
  CONSTRAINT stage_checkpoints_version_check CHECK (version >= 1),
  CONSTRAINT stage_checkpoints_sequence_check CHECK (sequence >= 0)
);

-- ===========================================================================
-- 9. Existing link tables: session column, backfill, composite keys (Requirement 7.3)
-- ===========================================================================

ALTER TABLE public.pain_point_evidence ADD COLUMN research_session_id uuid;
UPDATE public.pain_point_evidence ppe
  SET research_session_id = pp.research_session_id
  FROM public.pain_points pp
  WHERE pp.id = ppe.pain_point_id AND ppe.research_session_id IS NULL;

ALTER TABLE public.opportunity_claims ADD COLUMN research_session_id uuid;
UPDATE public.opportunity_claims oc
  SET research_session_id = bo.research_session_id
  FROM public.business_opportunities bo
  WHERE bo.id = oc.business_opportunity_id AND oc.research_session_id IS NULL;

-- The two rows below can only differ from the parent's session if the data was
-- already inconsistent; the composite keys then fail loudly instead of hiding it.
ALTER TABLE public.pain_point_evidence
  ALTER COLUMN research_session_id SET NOT NULL,
  DROP CONSTRAINT pain_point_evidence_pain_point_id_fkey,
  DROP CONSTRAINT pain_point_evidence_evidence_record_id_fkey,
  ADD CONSTRAINT pain_point_evidence_session_fk
    FOREIGN KEY (research_session_id) REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  ADD CONSTRAINT pain_point_evidence_pain_point_session_fk
    FOREIGN KEY (pain_point_id, research_session_id)
    REFERENCES public.pain_points (id, research_session_id) ON DELETE CASCADE,
  ADD CONSTRAINT pain_point_evidence_evidence_session_fk
    FOREIGN KEY (evidence_record_id, research_session_id)
    REFERENCES public.evidence_records (id, research_session_id) ON DELETE CASCADE;

ALTER TABLE public.opportunity_claims
  ALTER COLUMN research_session_id SET NOT NULL,
  DROP CONSTRAINT opportunity_claims_business_opportunity_id_fkey,
  DROP CONSTRAINT opportunity_claims_claim_id_fkey,
  ADD CONSTRAINT opportunity_claims_session_fk
    FOREIGN KEY (research_session_id) REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  ADD CONSTRAINT opportunity_claims_opportunity_session_fk
    FOREIGN KEY (business_opportunity_id, research_session_id)
    REFERENCES public.business_opportunities (id, research_session_id) ON DELETE CASCADE,
  ADD CONSTRAINT opportunity_claims_claim_session_fk
    FOREIGN KEY (claim_id, research_session_id)
    REFERENCES public.claims (id, research_session_id) ON DELETE CASCADE;

CREATE INDEX pain_point_evidence_research_session_id_idx ON public.pain_point_evidence (research_session_id);
CREATE INDEX opportunity_claims_research_session_id_idx  ON public.opportunity_claims (research_session_id);

-- ===========================================================================
-- 10. market_gaps and business_opportunities: title, dedupe key, persona,
--     NOT NULL pain_point_id (Requirement 6.4, INT-1), composite keys
-- ===========================================================================

ALTER TABLE public.market_gaps
  ADD COLUMN title      text,
  ADD COLUMN dedupe_key text;
UPDATE public.market_gaps
  SET title = left(btrim(description), 120)
  WHERE title IS NULL;
UPDATE public.market_gaps SET dedupe_key = id::text WHERE dedupe_key IS NULL;

ALTER TABLE public.business_opportunities
  ADD COLUMN persona    jsonb,
  ADD COLUMN dedupe_key text;
UPDATE public.business_opportunities SET dedupe_key = id::text WHERE dedupe_key IS NULL;

-- INT-1: infer a missing pain_point_id only when exactly one pain point can be
-- named, first from the opportunity's own claims, then from a session that holds
-- a single pain point. Nothing is deleted. A null that stays unresolved aborts
-- the migration with a message, and the transaction rolls back.
UPDATE public.business_opportunities bo
  SET pain_point_id = inferred.pain_point_id
  FROM (
    SELECT oc.business_opportunity_id, min(ppc.pain_point_id::text)::uuid AS pain_point_id
    FROM public.opportunity_claims oc
    JOIN public.pain_point_claims ppc ON ppc.claim_id = oc.claim_id
    GROUP BY oc.business_opportunity_id
    HAVING count(DISTINCT ppc.pain_point_id) = 1
  ) inferred
  WHERE bo.id = inferred.business_opportunity_id AND bo.pain_point_id IS NULL;

UPDATE public.business_opportunities bo
  SET pain_point_id = sole.id
  FROM (
    SELECT research_session_id, min(id::text)::uuid AS id
    FROM public.pain_points
    GROUP BY research_session_id
    HAVING count(*) = 1
  ) sole
  WHERE bo.research_session_id = sole.research_session_id AND bo.pain_point_id IS NULL;

UPDATE public.market_gaps g
  SET pain_point_id = sole.id
  FROM (
    SELECT research_session_id, min(id::text)::uuid AS id
    FROM public.pain_points
    GROUP BY research_session_id
    HAVING count(*) = 1
  ) sole
  WHERE g.research_session_id = sole.research_session_id AND g.pain_point_id IS NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.business_opportunities WHERE pain_point_id IS NULL) THEN
    RAISE EXCEPTION 'evidence_opportunities_schema: business_opportunities rows have no resolvable pain_point_id; resolve them manually'
      USING ERRCODE = '23502';
  END IF;
  IF EXISTS (SELECT 1 FROM public.market_gaps WHERE pain_point_id IS NULL) THEN
    RAISE EXCEPTION 'evidence_opportunities_schema: market_gaps rows have no resolvable pain_point_id; resolve them manually'
      USING ERRCODE = '23502';
  END IF;
END
$$;

ALTER TABLE public.market_gaps
  ALTER COLUMN title         SET NOT NULL,
  ALTER COLUMN dedupe_key    SET NOT NULL,
  ALTER COLUMN pain_point_id SET NOT NULL,
  DROP CONSTRAINT market_gaps_pain_point_id_fkey,
  ADD CONSTRAINT market_gaps_pain_point_session_fk
    FOREIGN KEY (pain_point_id, research_session_id)
    REFERENCES public.pain_points (id, research_session_id) ON DELETE CASCADE,
  ADD CONSTRAINT market_gaps_session_pain_point_dedupe_unique
    UNIQUE (research_session_id, pain_point_id, dedupe_key);

ALTER TABLE public.business_opportunities
  ALTER COLUMN dedupe_key    SET NOT NULL,
  ALTER COLUMN pain_point_id SET NOT NULL,
  DROP CONSTRAINT business_opportunities_pain_point_id_fkey,
  ADD CONSTRAINT business_opportunities_pain_point_session_fk
    FOREIGN KEY (pain_point_id, research_session_id)
    REFERENCES public.pain_points (id, research_session_id) ON DELETE CASCADE,
  ADD CONSTRAINT business_opportunities_session_pain_point_dedupe_unique
    UNIQUE (research_session_id, pain_point_id, dedupe_key);

-- market_analyses.pain_point_id stays nullable: the null row is the session-level
-- Market_Context. The default MATCH SIMPLE skips the composite check for it.
ALTER TABLE public.market_analyses
  DROP CONSTRAINT market_analyses_pain_point_id_fkey,
  ADD CONSTRAINT market_analyses_pain_point_session_fk
    FOREIGN KEY (pain_point_id, research_session_id)
    REFERENCES public.pain_points (id, research_session_id) ON DELETE CASCADE;

-- One Competitor_Analysis per pain point, one Market_Context per session.
CREATE UNIQUE INDEX market_analyses_session_pain_point_unique
  ON public.market_analyses (research_session_id, pain_point_id)
  WHERE pain_point_id IS NOT NULL;
CREATE UNIQUE INDEX market_analyses_session_context_unique
  ON public.market_analyses (research_session_id)
  WHERE pain_point_id IS NULL;

-- ===========================================================================
-- 11. Indexes for every new foreign key column (cascades and joins need them)
--     Unique pairs already index the first column of each pair.
-- ===========================================================================

CREATE INDEX claim_evidence_research_session_id_idx            ON public.claim_evidence (research_session_id);
CREATE INDEX claim_evidence_evidence_record_id_idx             ON public.claim_evidence (evidence_record_id);
CREATE INDEX pain_point_claims_research_session_id_idx         ON public.pain_point_claims (research_session_id);
CREATE INDEX pain_point_claims_claim_id_idx                    ON public.pain_point_claims (claim_id);
CREATE INDEX competitor_pain_points_research_session_id_idx    ON public.competitor_pain_points (research_session_id);
CREATE INDEX competitor_pain_points_pain_point_id_idx          ON public.competitor_pain_points (pain_point_id);
CREATE INDEX competitor_claims_research_session_id_idx         ON public.competitor_claims (research_session_id);
CREATE INDEX competitor_claims_claim_id_idx                    ON public.competitor_claims (claim_id);
CREATE INDEX market_gap_claims_research_session_id_idx         ON public.market_gap_claims (research_session_id);
CREATE INDEX market_gap_claims_claim_id_idx                    ON public.market_gap_claims (claim_id);
CREATE INDEX opportunity_market_gaps_research_session_id_idx   ON public.opportunity_market_gaps (research_session_id);
CREATE INDEX opportunity_market_gaps_market_gap_id_idx         ON public.opportunity_market_gaps (market_gap_id);
CREATE INDEX opportunity_competitors_research_session_id_idx   ON public.opportunity_competitors (research_session_id);
CREATE INDEX opportunity_competitors_competitor_id_idx         ON public.opportunity_competitors (competitor_id);
CREATE INDEX research_limitations_research_session_id_idx      ON public.research_limitations (research_session_id);
-- audience_profiles and stage_checkpoints are indexed by their session unique keys.

-- ===========================================================================
-- 12. updated_at triggers, Row Level Security with no policy, privileges
--     (Requirements 6.12, 6.13)
-- ===========================================================================

CREATE TRIGGER claim_evidence_set_updated_at BEFORE UPDATE ON public.claim_evidence
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER competitor_pain_points_set_updated_at BEFORE UPDATE ON public.competitor_pain_points
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER audience_profiles_set_updated_at BEFORE UPDATE ON public.audience_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER research_limitations_set_updated_at BEFORE UPDATE ON public.research_limitations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER stage_checkpoints_set_updated_at BEFORE UPDATE ON public.stage_checkpoints
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.claim_evidence          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pain_point_claims       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.competitor_pain_points  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.competitor_claims       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_gap_claims       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunity_market_gaps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunity_competitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audience_profiles       ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_limitations    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stage_checkpoints       ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.claim_evidence,
  public.pain_point_claims,
  public.competitor_pain_points,
  public.competitor_claims,
  public.market_gap_claims,
  public.opportunity_market_gaps,
  public.opportunity_competitors,
  public.audience_profiles,
  public.research_limitations,
  public.stage_checkpoints
FROM anon, authenticated;
