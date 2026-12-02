-- Problem Hunter: Initial_Schema (Foundation spec, task 5.2).
-- Structure only: tables and constraints. No seed data, no business logic.
-- Task 5.3 appends, in this same file: the updated_at trigger, RLS enablement
-- and privilege revocation.
--
-- Conventions:
--   * Enumerated values are stored as snake_case text with CHECK constraints.
--   * research_sessions is the root of the ownership chain; children cascade on delete.
--   * Cache tables have NO foreign keys to or from Evidence tables, so cache
--     expiry or invalidation can never delete evidence.

-- ===========================================================================
-- 1. Identity and ownership
-- ===========================================================================

-- Temporary visitor sessions. Only a hash of the access credential is stored.
CREATE TABLE public.anonymous_sessions (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  credential_hash text        NOT NULL,
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT anonymous_sessions_credential_hash_unique UNIQUE (credential_hash)
);

CREATE TABLE public.research_sessions (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid        REFERENCES auth.users (id) ON DELETE CASCADE,
  anonymous_session_id uuid        REFERENCES public.anonymous_sessions (id) ON DELETE CASCADE,
  audience             text        NOT NULL,
  region               text        NOT NULL,
  industry             text,
  languages            text[]      NOT NULL,
  status               text        NOT NULL DEFAULT 'pending',
  is_saved             boolean     NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT research_sessions_owner_present
    CHECK (user_id IS NOT NULL OR anonymous_session_id IS NOT NULL),
  CONSTRAINT research_sessions_status_check
    CHECK (status IN (
      'pending',
      'audience_research',
      'pain_discovery',
      'pain_validation',
      'market_research',
      'market_gap_analysis',
      'opportunity_generation',
      'opportunity_evaluation',
      'evidence_audit',
      'completed',
      'failed'
    )),
  CONSTRAINT research_sessions_languages_not_empty
    CHECK (cardinality(languages) > 0)
);

-- ===========================================================================
-- 2. Execution tracking (internal tables)
-- ===========================================================================

CREATE TABLE public.research_jobs (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  stage               text        NOT NULL,
  state               text        NOT NULL DEFAULT 'queued',
  attempts            integer     NOT NULL DEFAULT 0,
  last_error          text,
  started_at          timestamptz,
  finished_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT research_jobs_state_check
    CHECK (state IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  CONSTRAINT research_jobs_stage_check
    CHECK (stage IN (
      'audience_research',
      'pain_discovery',
      'pain_validation',
      'market_research',
      'market_gap_analysis',
      'opportunity_generation',
      'opportunity_evaluation',
      'evidence_audit'
    )),
  CONSTRAINT research_jobs_attempts_non_negative CHECK (attempts >= 0),
  CONSTRAINT research_jobs_session_stage_unique UNIQUE (research_session_id, stage)
);

CREATE TABLE public.agent_runs (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  agent_type          text        NOT NULL,
  stage               text,
  model               text,
  prompt_version      text,
  status              text        NOT NULL DEFAULT 'running',
  error_summary       text,
  started_at          timestamptz NOT NULL DEFAULT now(),
  finished_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agent_runs_agent_type_check
    CHECK (agent_type IN ('pain_hunter', 'market_hunter', 'opportunity_architect', 'evidence_auditor')),
  CONSTRAINT agent_runs_status_check
    CHECK (status IN ('running', 'completed', 'failed'))
);

-- ===========================================================================
-- 3. Evidence registry
-- ===========================================================================

CREATE TABLE public.sources (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  url                 text        NOT NULL,
  canonical_url       text        NOT NULL,
  source_type         text        NOT NULL,
  title               text,
  published_at        timestamptz,
  collected_at        timestamptz NOT NULL DEFAULT now(),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sources_session_canonical_url_unique UNIQUE (research_session_id, canonical_url)
);

CREATE TABLE public.evidence_records (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id      uuid        NOT NULL REFERENCES public.sources (id) ON DELETE CASCADE,
  excerpt        text        NOT NULL,
  content_hash   text        NOT NULL,
  evidence_class text        NOT NULL DEFAULT 'direct',
  collected_at   timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT evidence_records_class_check
    CHECK (evidence_class IN ('direct', 'commercial', 'contextual'))
);

CREATE TABLE public.claims (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  statement           text        NOT NULL,
  claim_type          text        NOT NULL DEFAULT 'interpretation',
  audit_status        text        NOT NULL DEFAULT 'needs_review',
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT claims_claim_type_check
    CHECK (claim_type IN ('fact', 'interpretation', 'estimate', 'hypothesis')),
  CONSTRAINT claims_audit_status_check
    CHECK (audit_status IN ('verified', 'partially_supported', 'unsupported', 'contradicted', 'needs_review'))
);

-- ===========================================================================
-- 4. Pain points and market intelligence
-- ===========================================================================

CREATE TABLE public.pain_points (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  title               text        NOT NULL,
  description         text        NOT NULL,
  affected_audience   text,
  category            text,
  observed_frequency  text,
  estimated_intensity text,
  consequences        text,
  current_solutions   text,
  confidence_level    text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.pain_point_evidence (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  pain_point_id      uuid        NOT NULL REFERENCES public.pain_points (id) ON DELETE CASCADE,
  evidence_record_id uuid        NOT NULL REFERENCES public.evidence_records (id) ON DELETE CASCADE,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT pain_point_evidence_unique UNIQUE (pain_point_id, evidence_record_id)
);

CREATE TABLE public.competitors (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  name                text        NOT NULL,
  website_url         text,
  competitor_type     text        NOT NULL DEFAULT 'direct',
  description         text,
  features            jsonb       NOT NULL DEFAULT '[]'::jsonb,
  pricing             text,
  business_model      text,
  limitations         text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT competitors_type_check CHECK (competitor_type IN ('direct', 'indirect'))
);

CREATE TABLE public.market_analyses (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  pain_point_id       uuid        REFERENCES public.pain_points (id) ON DELETE CASCADE,
  summary             text        NOT NULL,
  audience_context    jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.market_gaps (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  pain_point_id       uuid        REFERENCES public.pain_points (id) ON DELETE CASCADE,
  description         text        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- ===========================================================================
-- 5. Opportunities
-- ===========================================================================

CREATE TABLE public.business_opportunities (
  id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  research_session_id   uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  pain_point_id         uuid        REFERENCES public.pain_points (id) ON DELETE CASCADE,
  name                  text        NOT NULL,
  description           text        NOT NULL,
  target_customers      text,
  proposed_solution     text,
  value_proposition     text,
  main_features         jsonb       NOT NULL DEFAULT '[]'::jsonb,
  differentiation       text,
  business_model        text,
  monetization_strategy text,
  pricing_hypotheses    text,
  go_to_market          text,
  initial_release_scope text,
  feasibility           text,
  risks_assumptions     text,
  success_metrics       text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.opportunity_claims (
  id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  business_opportunity_id uuid        NOT NULL REFERENCES public.business_opportunities (id) ON DELETE CASCADE,
  claim_id                uuid        NOT NULL REFERENCES public.claims (id) ON DELETE CASCADE,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opportunity_claims_unique UNIQUE (business_opportunity_id, claim_id)
);

-- One evaluation per opportunity; each dimension is an AI estimate on 0-100.
CREATE TABLE public.opportunity_scores (
  id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  business_opportunity_id uuid        NOT NULL UNIQUE REFERENCES public.business_opportunities (id) ON DELETE CASCADE,
  frequency               smallint,
  pain_intensity          smallint,
  existing_spending       smallint,
  willingness_to_pay      smallint,
  market_size             smallint,
  competition             smallint,
  accessibility           smallint,
  feasibility             smallint,
  rationale               jsonb       NOT NULL DEFAULT '{}'::jsonb,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opportunity_scores_range_check CHECK (
    (frequency          IS NULL OR frequency          BETWEEN 0 AND 100) AND
    (pain_intensity     IS NULL OR pain_intensity     BETWEEN 0 AND 100) AND
    (existing_spending  IS NULL OR existing_spending  BETWEEN 0 AND 100) AND
    (willingness_to_pay IS NULL OR willingness_to_pay BETWEEN 0 AND 100) AND
    (market_size        IS NULL OR market_size        BETWEEN 0 AND 100) AND
    (competition        IS NULL OR competition        BETWEEN 0 AND 100) AND
    (accessibility      IS NULL OR accessibility      BETWEEN 0 AND 100) AND
    (feasibility        IS NULL OR feasibility        BETWEEN 0 AND 100)
  )
);

CREATE TABLE public.opportunity_audits (
  id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  business_opportunity_id uuid        NOT NULL REFERENCES public.business_opportunities (id) ON DELETE CASCADE,
  audit_status            text        NOT NULL DEFAULT 'needs_review',
  findings                text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opportunity_audits_audit_status_check
    CHECK (audit_status IN ('verified', 'partially_supported', 'unsupported', 'contradicted', 'needs_review'))
);

-- ===========================================================================
-- 6. Cache tables (infrastructure only: no FK to or from Evidence tables)
-- ===========================================================================

CREATE TABLE public.search_cache (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  cache_key  text        NOT NULL,
  query      text        NOT NULL,
  provider   text        NOT NULL,
  response   jsonb       NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  hit_count  integer     NOT NULL DEFAULT 0,
  CONSTRAINT search_cache_cache_key_unique UNIQUE (cache_key),
  CONSTRAINT search_cache_hit_count_check CHECK (hit_count >= 0)
);

CREATE TABLE public.extraction_cache (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  canonical_url     text        NOT NULL,
  provider          text        NOT NULL,
  extracted_content text        NOT NULL,
  content_hash      text        NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  hit_count         integer     NOT NULL DEFAULT 0,
  CONSTRAINT extraction_cache_url_provider_unique UNIQUE (canonical_url, provider),
  CONSTRAINT extraction_cache_hit_count_check CHECK (hit_count >= 0)
);

CREATE TABLE public.ai_analysis_cache (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  cache_key      text        NOT NULL,
  agent_type     text        NOT NULL,
  model          text        NOT NULL,
  prompt_version text        NOT NULL,
  result         jsonb       NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  hit_count      integer     NOT NULL DEFAULT 0,
  CONSTRAINT ai_analysis_cache_cache_key_unique UNIQUE (cache_key),
  CONSTRAINT ai_analysis_cache_hit_count_check CHECK (hit_count >= 0)
);

CREATE TABLE public.cache_locks (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  cache_key  text        NOT NULL,
  lock_owner text        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT cache_locks_cache_key_unique UNIQUE (cache_key)
);

-- ===========================================================================
-- 7. Indexes for foreign keys and expiry lookups
-- ===========================================================================

CREATE INDEX research_sessions_user_id_idx            ON public.research_sessions (user_id);
CREATE INDEX research_sessions_anonymous_session_idx  ON public.research_sessions (anonymous_session_id);
CREATE INDEX anonymous_sessions_expires_at_idx        ON public.anonymous_sessions (expires_at);
CREATE INDEX agent_runs_research_session_id_idx       ON public.agent_runs (research_session_id);
CREATE INDEX sources_research_session_id_idx          ON public.sources (research_session_id);
CREATE INDEX evidence_records_source_id_idx           ON public.evidence_records (source_id);
CREATE INDEX claims_research_session_id_idx           ON public.claims (research_session_id);
CREATE INDEX pain_points_research_session_id_idx      ON public.pain_points (research_session_id);
CREATE INDEX pain_point_evidence_evidence_idx         ON public.pain_point_evidence (evidence_record_id);
CREATE INDEX competitors_research_session_id_idx      ON public.competitors (research_session_id);
CREATE INDEX market_analyses_research_session_id_idx  ON public.market_analyses (research_session_id);
CREATE INDEX market_analyses_pain_point_id_idx        ON public.market_analyses (pain_point_id);
CREATE INDEX market_gaps_research_session_id_idx      ON public.market_gaps (research_session_id);
CREATE INDEX market_gaps_pain_point_id_idx            ON public.market_gaps (pain_point_id);
CREATE INDEX business_opportunities_session_idx       ON public.business_opportunities (research_session_id);
CREATE INDEX business_opportunities_pain_point_idx    ON public.business_opportunities (pain_point_id);
CREATE INDEX opportunity_claims_claim_id_idx          ON public.opportunity_claims (claim_id);
CREATE INDEX opportunity_audits_opportunity_idx       ON public.opportunity_audits (business_opportunity_id);
CREATE INDEX search_cache_expires_at_idx              ON public.search_cache (expires_at);
CREATE INDEX extraction_cache_expires_at_idx          ON public.extraction_cache (expires_at);
CREATE INDEX ai_analysis_cache_expires_at_idx         ON public.ai_analysis_cache (expires_at);
CREATE INDEX cache_locks_expires_at_idx               ON public.cache_locks (expires_at);

-- ===========================================================================
-- (Sections 8-10 below: updated_at trigger, RLS enablement, privileges.)
-- ===========================================================================

-- ===========================================================================
-- 8. updated_at maintenance
-- ===========================================================================

-- Fixed search_path so the function cannot be hijacked through a caller-controlled path.
CREATE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC;

CREATE TRIGGER anonymous_sessions_set_updated_at BEFORE UPDATE ON public.anonymous_sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER research_sessions_set_updated_at BEFORE UPDATE ON public.research_sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER research_jobs_set_updated_at BEFORE UPDATE ON public.research_jobs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER agent_runs_set_updated_at BEFORE UPDATE ON public.agent_runs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER sources_set_updated_at BEFORE UPDATE ON public.sources
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER evidence_records_set_updated_at BEFORE UPDATE ON public.evidence_records
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER claims_set_updated_at BEFORE UPDATE ON public.claims
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER pain_points_set_updated_at BEFORE UPDATE ON public.pain_points
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER competitors_set_updated_at BEFORE UPDATE ON public.competitors
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER market_analyses_set_updated_at BEFORE UPDATE ON public.market_analyses
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER market_gaps_set_updated_at BEFORE UPDATE ON public.market_gaps
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER business_opportunities_set_updated_at BEFORE UPDATE ON public.business_opportunities
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER opportunity_scores_set_updated_at BEFORE UPDATE ON public.opportunity_scores
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER opportunity_audits_set_updated_at BEFORE UPDATE ON public.opportunity_audits
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER search_cache_set_updated_at BEFORE UPDATE ON public.search_cache
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER extraction_cache_set_updated_at BEFORE UPDATE ON public.extraction_cache
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER ai_analysis_cache_set_updated_at BEFORE UPDATE ON public.ai_analysis_cache
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER cache_locks_set_updated_at BEFORE UPDATE ON public.cache_locks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ===========================================================================
-- 9. Row Level Security: enabled on every table, deliberately NO policies.
--    With no permissive policy, anon and authenticated are denied by default.
--    Policies are added by later specs.
-- ===========================================================================

ALTER TABLE public.anonymous_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.research_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evidence_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pain_points ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.competitors ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_analyses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_gaps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_opportunities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunity_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunity_audits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.search_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.extraction_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_analysis_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cache_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pain_point_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.opportunity_claims ENABLE ROW LEVEL SECURITY;

-- ===========================================================================
-- 10. Privileges (defense in depth: deny must hold even if RLS is disabled)
-- ===========================================================================

-- Future tables created by this role must not inherit grants for anon.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon;

-- Internal tables: never reachable through client-facing APIs.
REVOKE ALL ON TABLE
  public.search_cache,
  public.extraction_cache,
  public.ai_analysis_cache,
  public.cache_locks,
  public.research_jobs,
  public.agent_runs
FROM anon, authenticated;

-- Every Initial_Schema table: remove the grants Supabase applies by default.
REVOKE ALL ON TABLE
  public.anonymous_sessions,
  public.research_sessions,
  public.research_jobs,
  public.agent_runs,
  public.sources,
  public.evidence_records,
  public.claims,
  public.pain_points,
  public.competitors,
  public.market_analyses,
  public.market_gaps,
  public.business_opportunities,
  public.opportunity_scores,
  public.opportunity_audits,
  public.search_cache,
  public.extraction_cache,
  public.ai_analysis_cache,
  public.cache_locks,
  public.pain_point_evidence,
  public.opportunity_claims
FROM anon, authenticated;
