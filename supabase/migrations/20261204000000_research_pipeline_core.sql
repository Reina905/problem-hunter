-- Problem Hunter: Research Pipeline core schema (Research Pipeline spec, task 11.1).
-- Column and table additions only. The Initial_Schema file is not edited.
-- Queue (pgmq), database functions, cron and the realtime policy are separate,
-- later migrations. No statement here is data-losing (no DROP/TRUNCATE/type
-- change/unfiltered DELETE), so no data-safety marker is required.

-- ===========================================================================
-- 1. research_sessions: Failure_Record (Requirements 3.2, 3.3)
-- ===========================================================================

ALTER TABLE public.research_sessions
  ADD COLUMN failure_code     text,
  ADD COLUMN failed_at_status text;

-- Backfill before the invariant CHECK exists, so the migration succeeds on a
-- database that already holds failed rows.
UPDATE public.research_sessions
  SET failure_code = 'internal_error', failed_at_status = 'pending'
  WHERE status = 'failed' AND failure_code IS NULL;

ALTER TABLE public.research_sessions
  ADD CONSTRAINT research_sessions_failure_code_check
    CHECK (failure_code IN ('provider_error', 'invalid_output', 'timeout', 'limit_exceeded', 'internal_error')),
  ADD CONSTRAINT research_sessions_failed_at_status_check
    CHECK (failed_at_status IN (
      'pending',
      'audience_research',
      'pain_discovery',
      'pain_validation',
      'market_research',
      'market_gap_analysis',
      'opportunity_generation',
      'opportunity_evaluation',
      'evidence_audit'
    )),
  ADD CONSTRAINT research_sessions_failure_invariant_check
    CHECK (
      (status = 'failed' AND failure_code IS NOT NULL AND failed_at_status IS NOT NULL)
      OR (status <> 'failed' AND failure_code IS NULL AND failed_at_status IS NULL)
    );

-- ===========================================================================
-- 2. research_jobs: lease, queue linkage, failure classification (Req. 3.4)
-- ===========================================================================

ALTER TABLE public.research_jobs
  ADD COLUMN lease_owner      text,
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN message_id       bigint,
  ADD COLUMN failure_code     text,
  -- Temporary default so the ALTER is valid on a non-empty table; dropped next.
  ADD COLUMN max_attempts     integer NOT NULL DEFAULT 3;

-- Decision ID3: the final schema has no default; every insert supplies it.
ALTER TABLE public.research_jobs ALTER COLUMN max_attempts DROP DEFAULT;

-- Bring pre-existing rows in line with the new invariants before adding them.
UPDATE public.research_jobs
  SET finished_at = updated_at
  WHERE state IN ('completed', 'failed', 'cancelled') AND finished_at IS NULL;
UPDATE public.research_jobs
  SET lease_expires_at = now()
  WHERE state = 'running' AND lease_expires_at IS NULL;

ALTER TABLE public.research_jobs
  ADD CONSTRAINT research_jobs_failure_code_check
    CHECK (failure_code IN ('provider_error', 'invalid_output', 'timeout', 'limit_exceeded', 'internal_error')),
  ADD CONSTRAINT research_jobs_max_attempts_positive
    CHECK (max_attempts >= 1),
  ADD CONSTRAINT research_jobs_finished_at_terminal_check
    CHECK ((state IN ('completed', 'failed', 'cancelled')) = (finished_at IS NOT NULL)),
  ADD CONSTRAINT research_jobs_lease_running_check
    CHECK (lease_expires_at IS NULL OR state = 'running');

-- ===========================================================================
-- 3. research_progress: one row per session, budget counters (Req. 3.5)
-- ===========================================================================

CREATE TABLE public.research_progress (
  research_session_id uuid        PRIMARY KEY REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  queries_used        integer     NOT NULL DEFAULT 0,
  extractions_used    integer     NOT NULL DEFAULT 0,
  analyses_used       integer     NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT research_progress_counters_non_negative
    CHECK (queries_used >= 0 AND extractions_used >= 0 AND analyses_used >= 0)
);

-- ===========================================================================
-- 4. sources: provenance and content columns (Req. 3.6)
--    unique (research_session_id, canonical_url) already exists in the
--    Initial_Schema (sources_session_canonical_url_unique) and backs the Pool.
-- ===========================================================================

ALTER TABLE public.sources
  ADD COLUMN origin             text,
  ADD COLUMN provider           text,
  ADD COLUMN discovered_by_stage text,
  ADD COLUMN discovery_query    text,
  ADD COLUMN reused_from_cache  boolean NOT NULL DEFAULT false,
  ADD COLUMN extracted_content  text,
  ADD COLUMN content_hash       text,
  ADD COLUMN content_truncated  boolean NOT NULL DEFAULT false,
  ADD COLUMN extracted_at       timestamptz;

-- The Initial_Schema left source_type unconstrained; normalize any value outside
-- the six Spec 03 Source_Type values to 'web' so the CHECK can be added.
UPDATE public.sources
  SET source_type = 'web'
  WHERE source_type NOT IN
    ('community', 'tech_community', 'developer_issues', 'reviews', 'web', 'official_statistics');

ALTER TABLE public.sources
  ADD CONSTRAINT sources_origin_check
    CHECK (origin IN ('search', 'extraction', 'economic_data')),
  ADD CONSTRAINT sources_source_type_check
    CHECK (source_type IN
      ('community', 'tech_community', 'developer_issues', 'reviews', 'web', 'official_statistics'));

-- ===========================================================================
-- 5. Cache tables: category and provenance columns (Req. 3.7)
--    cache_locks already exists in the Initial_Schema and serves Requirement 16.
-- ===========================================================================

-- search_cache.source_type is nullable by design (INT-8: economic data has none).
ALTER TABLE public.search_cache
  ADD COLUMN category    text,
  ADD COLUMN source_type text;
ALTER TABLE public.extraction_cache
  ADD COLUMN category     text,
  ADD COLUMN original_url text,
  ADD COLUMN metadata     jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.ai_analysis_cache
  ADD COLUMN output_schema_version text,
  ADD COLUMN scope_id              uuid;

CREATE TABLE public.cache_metrics (
  kind       text        NOT NULL,
  day        date        NOT NULL,
  hits       integer     NOT NULL DEFAULT 0,
  misses     integer     NOT NULL DEFAULT 0,
  stores     integer     NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, day),
  CONSTRAINT cache_metrics_kind_check
    CHECK (kind IN ('search', 'extraction', 'ai_analysis')),
  CONSTRAINT cache_metrics_counters_non_negative
    CHECK (hits >= 0 AND misses >= 0 AND stores >= 0)
);

-- ===========================================================================
-- 6. updated_at triggers for the new tables (Req. 3.11)
-- ===========================================================================

CREATE TRIGGER research_progress_set_updated_at BEFORE UPDATE ON public.research_progress
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE TRIGGER cache_metrics_set_updated_at BEFORE UPDATE ON public.cache_metrics
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ===========================================================================
-- 7. Row Level Security with no policy, and privilege revocation (Req. 3.10)
-- ===========================================================================

ALTER TABLE public.research_progress ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cache_metrics ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.research_progress,
  public.cache_metrics
FROM anon, authenticated;
