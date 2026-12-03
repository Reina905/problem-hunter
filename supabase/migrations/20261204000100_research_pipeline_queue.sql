-- Problem Hunter: Research Pipeline queue and job functions (Research Pipeline spec, task 11.2).
-- Installs pgmq (not relocatable: it always owns the `pgmq` schema), creates the `research_stages`
-- queue, and defines the SECURITY DEFINER functions that mirror the JobRepository
-- and StageQueueGateway ports. Every function is created in `public` with an empty
-- search_path (all references schema-qualified), and is executable by service_role only.
-- No statement here is data-losing, so no data-safety marker is required.

-- ===========================================================================
-- 1. pgmq and the research_stages queue
-- ===========================================================================

CREATE EXTENSION IF NOT EXISTS pgmq;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pgmq.list_queues() WHERE queue_name = 'research_stages') THEN
    PERFORM pgmq.create('research_stages');
  END IF;
END;
$$;

-- Queue tables are internal: RLS on, no policy, nothing granted to client roles.
ALTER TABLE pgmq.q_research_stages ENABLE ROW LEVEL SECURITY;
ALTER TABLE pgmq.a_research_stages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE pgmq.q_research_stages, pgmq.a_research_stages FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SCHEMA pgmq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL TABLES IN SCHEMA pgmq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA pgmq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA pgmq FROM PUBLIC, anon, authenticated;

-- ===========================================================================
-- 2. request_stage: one transaction, capped insert + conditional send (Req. 6)
-- ===========================================================================

CREATE FUNCTION public.request_stage(
  p_session_id     uuid,
  p_stage          text,
  p_schema_version integer,
  p_max_attempts   integer
) RETURNS TABLE (applied boolean, job_id uuid, message_id bigint)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_job_id uuid;
  v_msg_id bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.research_sessions s WHERE s.id = p_session_id) THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::bigint;
    RETURN;
  END IF;

  INSERT INTO public.research_jobs (research_session_id, stage, max_attempts)
  VALUES (p_session_id, p_stage, p_max_attempts)
  ON CONFLICT ON CONSTRAINT research_jobs_session_stage_unique DO NOTHING
  RETURNING id INTO v_job_id;

  IF v_job_id IS NOT NULL THEN
    SELECT q.msg_id INTO v_msg_id
    FROM pgmq.send(
      'research_stages',
      jsonb_build_object(
        'sessionId', p_session_id,
        'stage', p_stage,
        'schemaVersion', p_schema_version
      )
    ) AS q(msg_id);

    UPDATE public.research_jobs j SET message_id = v_msg_id WHERE j.id = v_job_id;
    RETURN QUERY SELECT true, v_job_id, v_msg_id;
  ELSE
    RETURN QUERY
      SELECT false, j.id, NULL::bigint
      FROM public.research_jobs j
      WHERE j.research_session_id = p_session_id AND j.stage = p_stage;
  END IF;
END;
$$;

-- ===========================================================================
-- 3. Queue access: read, archive, delay (StageQueueGateway)
-- ===========================================================================

CREATE FUNCTION public.read_stage_messages(p_qty integer, p_vt_seconds integer)
RETURNS TABLE (message_id bigint, read_count integer, raw_message jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
    SELECT m.msg_id, m.read_ct::integer, m.message
    FROM pgmq.read('research_stages', p_vt_seconds, p_qty) AS m;
END;
$$;

CREATE FUNCTION public.archive_stage_message(p_message_id bigint)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN pgmq.archive('research_stages', p_message_id);
END;
$$;

CREATE FUNCTION public.delay_stage_message(p_message_id bigint, p_delay_seconds integer)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM pgmq.set_vt('research_stages', p_message_id, p_delay_seconds);
END;
$$;

-- ===========================================================================
-- 4. Job writes (JobRepository). Each is lease-conditional and uses the DB clock.
-- ===========================================================================

-- Atomic claim: queued, or running with an expired lease. Increments attempts.
CREATE FUNCTION public.claim_stage_job(
  p_session_id    uuid,
  p_stage         text,
  p_lease_owner   text,
  p_lease_seconds integer,
  p_max_attempts  integer
) RETURNS TABLE (applied boolean, job_id uuid, session_status text, reason text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_id  uuid;
  v_row public.research_jobs;
BEGIN
  UPDATE public.research_jobs j
  SET state = 'running',
      attempts = j.attempts + 1,
      lease_owner = p_lease_owner,
      lease_expires_at = now() + make_interval(secs => p_lease_seconds),
      started_at = COALESCE(j.started_at, now())
  WHERE j.research_session_id = p_session_id
    AND j.stage = p_stage
    AND (j.state = 'queued' OR (j.state = 'running' AND j.lease_expires_at < now()))
    AND j.attempts + 1 <= p_max_attempts
  RETURNING j.id INTO v_id;

  IF v_id IS NOT NULL THEN
    RETURN QUERY
      SELECT true, v_id, s.status, NULL::text
      FROM public.research_sessions s WHERE s.id = p_session_id;
    RETURN;
  END IF;

  SELECT * INTO v_row
  FROM public.research_jobs j
  WHERE j.research_session_id = p_session_id AND j.stage = p_stage;

  IF v_row.id IS NULL THEN
    RETURN QUERY SELECT false, NULL::uuid, NULL::text, 'NOT_FOUND'::text;
  ELSIF v_row.state IN ('completed', 'failed', 'cancelled') THEN
    RETURN QUERY SELECT false, v_row.id, NULL::text, 'TERMINAL'::text;
  ELSIF v_row.state = 'running' AND v_row.lease_expires_at >= now() THEN
    RETURN QUERY SELECT false, v_row.id, NULL::text, 'LEASE_HELD'::text;
  ELSE
    -- Claimable state, so only the attempt bound can have rejected it. The caller fails the job.
    RETURN QUERY SELECT false, v_row.id, NULL::text, 'ATTEMPTS_EXHAUSTED'::text;
  END IF;
END;
$$;

CREATE FUNCTION public.complete_stage_job(p_job_id uuid, p_lease_owner text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.research_jobs j
  SET state = 'completed', finished_at = now(), lease_owner = NULL, lease_expires_at = NULL
  WHERE j.id = p_job_id AND j.state = 'running' AND j.lease_owner = p_lease_owner;
  RETURN FOUND;
END;
$$;

-- p_lease_owner NULL is reserved for the Recovery_Sweep: any non-terminal job.
CREATE FUNCTION public.fail_stage_job(
  p_job_id        uuid,
  p_lease_owner   text,
  p_failure_code  text,
  p_error_code    text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.research_jobs j
  SET state = 'failed',
      failure_code = p_failure_code,
      last_error = p_error_code,
      finished_at = now(),
      lease_owner = NULL,
      lease_expires_at = NULL
  WHERE j.id = p_job_id
    AND j.state IN ('queued', 'running')
    AND (p_lease_owner IS NULL OR (j.state = 'running' AND j.lease_owner = p_lease_owner));
  RETURN FOUND;
END;
$$;

CREATE FUNCTION public.cancel_stage_job(p_job_id uuid, p_lease_owner text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.research_jobs j
  SET state = 'cancelled', finished_at = now(), lease_owner = NULL, lease_expires_at = NULL
  WHERE j.id = p_job_id
    AND j.state IN ('queued', 'running')
    AND (p_lease_owner IS NULL OR (j.state = 'running' AND j.lease_owner = p_lease_owner));
  RETURN FOUND;
END;
$$;

-- Retry with delay: running and owned -> queued; the existing message is delayed, none is sent.
CREATE FUNCTION public.requeue_stage_job(
  p_job_id        uuid,
  p_lease_owner   text,
  p_message_id    bigint,
  p_delay_seconds integer,
  p_error_code    text
) RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.research_jobs j
  SET state = 'queued', lease_owner = NULL, lease_expires_at = NULL, last_error = p_error_code
  WHERE j.id = p_job_id AND j.state = 'running' AND j.lease_owner = p_lease_owner;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  PERFORM pgmq.set_vt('research_stages', p_message_id, p_delay_seconds);
  RETURN true;
END;
$$;

-- ===========================================================================
-- 5. Privileges: service_role only (Req. 3.9, 22.4)
-- ===========================================================================

REVOKE EXECUTE ON FUNCTION public.request_stage(uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.read_stage_messages(integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.archive_stage_message(bigint) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.delay_stage_message(bigint, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.claim_stage_job(uuid, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.complete_stage_job(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fail_stage_job(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.cancel_stage_job(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.requeue_stage_job(uuid, text, bigint, integer, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.request_stage(uuid, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.read_stage_messages(integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.archive_stage_message(bigint) TO service_role;
GRANT EXECUTE ON FUNCTION public.delay_stage_message(bigint, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.claim_stage_job(uuid, text, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_stage_job(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_stage_job(uuid, text, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.cancel_stage_job(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.requeue_stage_job(uuid, text, bigint, integer, text) TO service_role;

-- The definer functions call pgmq as their owner; service_role itself needs no pgmq access.
