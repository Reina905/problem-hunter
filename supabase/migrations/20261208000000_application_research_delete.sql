-- Problem Hunter: permanent deletion of a user's own finished research session
-- (Application spec, research-delete route).
-- 1. export_usage stops cascading from research_sessions and business_opportunities.
--    Export limits are counted per owner and period from this table, so a cascade
--    would let a user reset the limit by deleting research. The rows hold only
--    identifiers and timestamps. The columns stay NOT NULL and the unique constraint stays.
--    The Opportunity-belongs-to-session guard moves into record_export_usage, which
--    becomes SECURITY DEFINER (execute remains service_role only).
-- 2. delete_user_research_session removes one terminal session of one user.
--    Every child table references research_sessions with ON DELETE CASCADE. The
--    deferred claim-support triggers find no claim row at commit and return early.
-- No data-losing statement on existing data: the two dropped constraints hold no data.

ALTER TABLE public.export_usage DROP CONSTRAINT IF EXISTS export_usage_research_session_id_fkey;
ALTER TABLE public.export_usage DROP CONSTRAINT IF EXISTS export_usage_opportunity_fkey;

CREATE OR REPLACE FUNCTION public.record_export_usage(
  p_owner_kind     text,
  p_owner_id       uuid,
  p_period_start   timestamptz,
  p_session_id     uuid,
  p_opportunity_id uuid,
  p_export_kind    text,
  p_limit          integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user   uuid := CASE WHEN p_owner_kind = 'user' THEN p_owner_id END;
  v_anon   uuid := CASE WHEN p_owner_kind = 'anonymous' THEN p_owner_id END;
  v_exists boolean;
  v_count  integer;
BEGIN
  IF p_owner_kind NOT IN ('user', 'anonymous') OR p_owner_id IS NULL THEN
    RAISE EXCEPTION 'invalid owner';
  END IF;
  IF p_export_kind NOT IN ('opportunity_file', 'kiro_spec') OR p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'invalid export request';
  END IF;

  -- SECURITY DEFINER because service_role has privileges on export_usage only and this
  -- function now reads business_opportunities. Execute stays with service_role alone.
  -- The foreign keys to research_sessions and business_opportunities are dropped
  -- below, so this function is the guard that the Opportunity belongs to the session.
  IF NOT EXISTS (
    SELECT 1 FROM public.business_opportunities o
    WHERE o.id = p_opportunity_id AND o.research_session_id = p_session_id
  ) THEN
    RAISE EXCEPTION 'unknown opportunity for this session' USING ERRCODE = '23503';
  END IF;
  -- Serialize every export of this owner until the transaction ends. The
  -- 'export_usage:' prefix keeps this key apart from the per-owner
  -- session-cap lock of insert_session_if_under_cap.
  PERFORM pg_advisory_xact_lock(hashtextextended('export_usage:' || p_owner_kind || ':' || p_owner_id::text, 0));

  IF p_owner_kind = 'user' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.export_usage u
      WHERE u.user_id = v_user AND u.period_start = p_period_start
        AND u.research_session_id = p_session_id AND u.opportunity_id = p_opportunity_id
        AND u.export_kind = p_export_kind
    ) INTO v_exists;
    SELECT count(*)::integer INTO v_count FROM public.export_usage u
      WHERE u.user_id = v_user AND u.period_start = p_period_start;
  ELSE
    SELECT EXISTS (
      SELECT 1 FROM public.export_usage u
      WHERE u.anonymous_session_id = v_anon AND u.period_start = p_period_start
        AND u.research_session_id = p_session_id AND u.opportunity_id = p_opportunity_id
        AND u.export_kind = p_export_kind
    ) INTO v_exists;
    SELECT count(*)::integer INTO v_count FROM public.export_usage u
      WHERE u.anonymous_session_id = v_anon AND u.period_start = p_period_start;
  END IF;

  IF v_exists THEN
    RETURN jsonb_build_object('decision', 'allowed', 'repeat', true, 'count', v_count, 'limit', p_limit);
  END IF;
  IF v_count >= p_limit THEN
    RETURN jsonb_build_object('decision', 'denied', 'repeat', false, 'count', v_count, 'limit', p_limit);
  END IF;

  INSERT INTO public.export_usage (user_id, anonymous_session_id, period_start, research_session_id, opportunity_id, export_kind)
    VALUES (v_user, v_anon, p_period_start, p_session_id, p_opportunity_id, p_export_kind);
  RETURN jsonb_build_object('decision', 'allowed', 'repeat', false, 'count', v_count + 1, 'limit', p_limit);
END;
$$;

CREATE FUNCTION public.delete_user_research_session(p_user_id uuid, p_session_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_status text;
BEGIN
  IF p_user_id IS NULL OR p_session_id IS NULL THEN
    RAISE EXCEPTION 'invalid delete request';
  END IF;
  -- Lock the row first so a worker finishing a stage cannot race the status check.
  SELECT s.status INTO v_status
    FROM public.research_sessions s
    WHERE s.id = p_session_id AND s.user_id = p_user_id AND s.anonymous_session_id IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_status NOT IN ('completed', 'failed') THEN
    RETURN 'active';
  END IF;
  DELETE FROM public.research_sessions s
    WHERE s.id = p_session_id AND s.user_id = p_user_id AND s.anonymous_session_id IS NULL;
  RETURN 'deleted';
END;
$$;
REVOKE ALL ON FUNCTION public.delete_user_research_session(uuid, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_user_research_session(uuid, uuid)
  TO service_role;
