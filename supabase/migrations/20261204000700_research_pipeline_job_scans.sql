-- Problem Hunter: job read and scan functions for the Supabase JobRepository
-- (Research Pipeline spec, task 12.2; Requirements 4.5, 6.1, 6.10).
-- The repository reaches the database only through `rpc`, which cannot express these
-- reads, so each is a named, parameterized, read-only function. Function definitions
-- only; no data-losing statement. Every function is SECURITY DEFINER with an empty
-- search_path and is executable by service_role only.

-- Shared row shape: the JSON the repository parses into a JobSummary.
CREATE FUNCTION public.stage_job_to_json(j public.research_jobs)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', j.id,
    'researchSessionId', j.research_session_id,
    'stage', j.stage,
    'state', j.state,
    'attempts', j.attempts,
    'maxAttempts', j.max_attempts,
    'leaseOwner', j.lease_owner,
    'leaseExpiresAt', j.lease_expires_at,
    'finishedAt', j.finished_at,
    'failureCode', j.failure_code,
    'messageId', j.message_id::text,
    'lastError', j.last_error
  );
$$;

CREATE FUNCTION public.find_stage_job_by_id(p_job_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.stage_job_to_json(j) FROM public.research_jobs j WHERE j.id = p_job_id;
$$;

CREATE FUNCTION public.find_stage_job_by_session_stage(p_session_id uuid, p_stage text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.stage_job_to_json(j)
  FROM public.research_jobs j
  WHERE j.research_session_id = p_session_id AND j.stage = p_stage;
$$;

CREATE FUNCTION public.list_stage_jobs_with_expired_lease(p_limit integer, p_now timestamptz)
RETURNS SETOF jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.stage_job_to_json(j)
  FROM public.research_jobs j
  WHERE j.state = 'running' AND j.lease_expires_at IS NOT NULL AND j.lease_expires_at <= p_now
  ORDER BY j.lease_expires_at, j.id
  LIMIT p_limit;
$$;

-- Completed jobs whose active session has not advanced past the job's stage.
CREATE FUNCTION public.list_completed_jobs_ahead_of_session(p_limit integer)
RETURNS SETOF jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH ordering(statuses) AS (
    SELECT ARRAY[
      'pending', 'audience_research', 'pain_discovery', 'pain_validation', 'market_research',
      'market_gap_analysis', 'opportunity_generation', 'opportunity_evaluation', 'evidence_audit'
    ]
  )
  SELECT public.stage_job_to_json(j)
  FROM public.research_jobs j
  JOIN public.research_sessions s ON s.id = j.research_session_id
  CROSS JOIN ordering o
  WHERE j.state = 'completed'
    AND array_position(o.statuses, s.status) IS NOT NULL
    AND array_position(o.statuses, s.status) <= array_position(o.statuses, j.stage)
  ORDER BY j.updated_at, j.id
  LIMIT p_limit;
$$;

-- Active sessions with no job for their current stage; `pending` sessions have no stage job.
CREATE FUNCTION public.list_active_sessions_missing_stage_job(p_limit integer)
RETURNS SETOF jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object('sessionId', s.id, 'stage', s.status)
  FROM public.research_sessions s
  WHERE (
      s.status = 'pending'
      OR (
        s.status IN (
          'audience_research', 'pain_discovery', 'pain_validation', 'market_research',
          'market_gap_analysis', 'opportunity_generation', 'opportunity_evaluation',
          'evidence_audit'
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.research_jobs j
          WHERE j.research_session_id = s.id AND j.stage = s.status
        )
      )
    )
  ORDER BY s.updated_at, s.id
  LIMIT p_limit;
$$;

CREATE FUNCTION public.list_stalled_active_sessions(p_stale_before timestamptz, p_limit integer)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT s.id
  FROM public.research_sessions s
  WHERE s.status NOT IN ('completed', 'failed') AND s.updated_at < p_stale_before
  ORDER BY s.updated_at, s.id
  LIMIT p_limit;
$$;

CREATE FUNCTION public.list_orphaned_jobs_of_terminal_sessions(p_limit integer)
RETURNS SETOF jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT public.stage_job_to_json(j)
  FROM public.research_jobs j
  JOIN public.research_sessions s ON s.id = j.research_session_id
  WHERE j.state IN ('queued', 'running') AND s.status IN ('completed', 'failed')
  ORDER BY j.updated_at, j.id
  LIMIT p_limit;
$$;

REVOKE EXECUTE ON FUNCTION public.stage_job_to_json(public.research_jobs) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.find_stage_job_by_id(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.find_stage_job_by_session_stage(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.list_stage_jobs_with_expired_lease(integer, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.list_completed_jobs_ahead_of_session(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.list_active_sessions_missing_stage_job(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.list_stalled_active_sessions(timestamptz, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.list_orphaned_jobs_of_terminal_sessions(integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.stage_job_to_json(public.research_jobs) TO service_role;
GRANT EXECUTE ON FUNCTION public.find_stage_job_by_id(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.find_stage_job_by_session_stage(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_stage_jobs_with_expired_lease(integer, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_completed_jobs_ahead_of_session(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_active_sessions_missing_stage_job(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_stalled_active_sessions(timestamptz, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.list_orphaned_jobs_of_terminal_sessions(integer) TO service_role;
