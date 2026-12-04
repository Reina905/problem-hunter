-- Problem Hunter: a visitor or user may stop a running research.
-- A stopped session ends in the Failed status with failure code 'cancelled', so the eight-stage
-- lifecycle stays unchanged and findings persisted before the stop remain available.
ALTER TABLE public.research_sessions DROP CONSTRAINT research_sessions_failure_code_check;
ALTER TABLE public.research_sessions
  ADD CONSTRAINT research_sessions_failure_code_check
    CHECK (failure_code IN (
      'provider_error', 'invalid_output', 'timeout', 'limit_exceeded', 'internal_error', 'cancelled'
    ));

ALTER TABLE public.research_jobs DROP CONSTRAINT research_jobs_failure_code_check;
ALTER TABLE public.research_jobs
  ADD CONSTRAINT research_jobs_failure_code_check
    CHECK (failure_code IN (
      'provider_error', 'invalid_output', 'timeout', 'limit_exceeded', 'internal_error', 'cancelled'
    ));
