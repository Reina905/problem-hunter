-- Problem Hunter: read helpers for the Research_Pool, progress state, and agent runs
-- (Research Pipeline spec, task 12.4; Requirements 12, 14, 19).
-- Function definitions only; no data-losing statement.
-- All functions are service_role only and take parameters, never SQL text.

-- ===========================================================================
-- 1. Research_Pool reads (session scoped)
-- ===========================================================================
CREATE FUNCTION public.list_pool_sources(p_session_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'canonical_url', s.canonical_url,
        'url', s.url,
        'source_type', s.source_type,
        'origin', s.origin,
        'provider', s.provider,
        'discovered_by_stage', s.discovered_by_stage,
        'discovery_query', s.discovery_query,
        'reused_from_cache', s.reused_from_cache,
        'extracted_content', s.extracted_content,
        'content_hash', s.content_hash,
        'content_truncated', s.content_truncated
      )
      ORDER BY s.created_at, s.id
    ),
    '[]'::jsonb
  )
  FROM public.sources s
  WHERE s.research_session_id = p_session_id AND s.origin IS NOT NULL;
$$;

CREATE FUNCTION public.get_pool_source(p_session_id uuid, p_canonical_url text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'id', s.id,
    'canonical_url', s.canonical_url,
    'url', s.url,
    'source_type', s.source_type,
    'origin', s.origin,
    'provider', s.provider,
    'discovered_by_stage', s.discovered_by_stage,
    'discovery_query', s.discovery_query,
    'reused_from_cache', s.reused_from_cache,
    'extracted_content', s.extracted_content,
    'content_hash', s.content_hash,
    'content_truncated', s.content_truncated
  )
  FROM public.sources s
  WHERE s.research_session_id = p_session_id
    AND s.canonical_url = p_canonical_url
    AND s.origin IS NOT NULL;
$$;

-- ===========================================================================
-- 2. Progress state: jobs and source counts in one read (null for an unknown session;
--    the session row itself is read through find_session_by_id)
-- ===========================================================================
CREATE FUNCTION public.read_progress_state(p_session_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'jobs', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', j.id,
          'research_session_id', j.research_session_id,
          'stage', j.stage,
          'state', j.state,
          'attempts', j.attempts,
          'max_attempts', j.max_attempts,
          'lease_owner', j.lease_owner,
          'lease_expires_at', j.lease_expires_at,
          'finished_at', j.finished_at,
          'failure_code', j.failure_code,
          'message_id', j.message_id
        )
        ORDER BY j.created_at, j.id
      )
      FROM public.research_jobs j
      WHERE j.research_session_id = rs.id
    ), '[]'::jsonb),
    'sources_found', (
      SELECT count(*) FROM public.sources s WHERE s.research_session_id = rs.id
    ),
    'sources_reused_from_cache', (
      SELECT count(*) FROM public.sources s
      WHERE s.research_session_id = rs.id AND s.reused_from_cache
    )
  )
  FROM public.research_sessions rs
  WHERE rs.id = p_session_id;
$$;

-- ===========================================================================
-- 3. Agent runs: one row per executed stage attempt
-- ===========================================================================
CREATE FUNCTION public.start_agent_run(
  p_session_id uuid,
  p_stage      text,
  p_agent_type text,
  p_now        timestamptz
)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO public.agent_runs (
    research_session_id, agent_type, stage, status, started_at, created_at, updated_at
  ) VALUES (
    p_session_id, p_agent_type, p_stage, 'running', p_now, p_now, p_now
  )
  RETURNING id;
$$;

-- Only a running row changes; a row already finished is left as it is.
CREATE FUNCTION public.finish_agent_run(
  p_run_id     uuid,
  p_status     text,
  p_error_code text,
  p_now        timestamptz
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE public.agent_runs
    SET status        = p_status,
        error_summary = p_error_code,
        finished_at   = p_now,
        updated_at    = p_now
    WHERE id = p_run_id AND status = 'running';
$$;

-- ===========================================================================
-- 4. Privileges: service_role only
-- ===========================================================================
REVOKE ALL ON FUNCTION
  public.list_pool_sources(uuid),
  public.get_pool_source(uuid, text),
  public.read_progress_state(uuid),
  public.start_agent_run(uuid, text, text, timestamptz),
  public.finish_agent_run(uuid, text, text, timestamptz)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.list_pool_sources(uuid),
  public.get_pool_source(uuid, text),
  public.read_progress_state(uuid),
  public.start_agent_run(uuid, text, text, timestamptz),
  public.finish_agent_run(uuid, text, text, timestamptz)
TO service_role;
