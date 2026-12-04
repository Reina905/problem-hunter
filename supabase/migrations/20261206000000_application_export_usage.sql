-- Problem Hunter: export usage accounting (Application spec, task 8.1;
-- Requirements 27 and 34; Decision DD6).
-- Creates one table and one function. No data-losing statement.
-- export_usage rows hold identifiers and timestamps only. The table is
-- server-only: RLS is enabled with no policy and service_role is the only
-- role with privileges.

-- ===========================================================================
-- 1. Table
-- ===========================================================================

CREATE TABLE public.export_usage (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              uuid        REFERENCES auth.users (id) ON DELETE CASCADE,
  anonymous_session_id uuid        REFERENCES public.anonymous_sessions (id) ON DELETE CASCADE,
  period_start         timestamptz NOT NULL,
  research_session_id  uuid        NOT NULL REFERENCES public.research_sessions (id) ON DELETE CASCADE,
  opportunity_id       uuid        NOT NULL,
  export_kind          text        NOT NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT export_usage_exactly_one_owner
    CHECK ((user_id IS NULL) <> (anonymous_session_id IS NULL)),
  CONSTRAINT export_usage_kind_check
    CHECK (export_kind IN ('opportunity_file', 'kiro_spec')),
  -- Reuses business_opportunities_id_session_unique so a row can never name
  -- an Opportunity of another session.
  CONSTRAINT export_usage_opportunity_fkey
    FOREIGN KEY (opportunity_id, research_session_id)
    REFERENCES public.business_opportunities (id, research_session_id) ON DELETE CASCADE,
  -- Exactly one owner column is null on every row, so NULLS NOT DISTINCT
  -- gives one operation key for both owner kinds (PostgreSQL 15 and later).
  CONSTRAINT export_usage_unique_operation
    UNIQUE NULLS NOT DISTINCT (user_id, anonymous_session_id, period_start, research_session_id, opportunity_id, export_kind)
);

CREATE INDEX export_usage_user_period_idx ON public.export_usage (user_id, period_start)
  WHERE user_id IS NOT NULL;
CREATE INDEX export_usage_anonymous_period_idx ON public.export_usage (anonymous_session_id, period_start)
  WHERE anonymous_session_id IS NOT NULL;
CREATE INDEX export_usage_session_idx ON public.export_usage (research_session_id);

-- ===========================================================================
-- 2. Atomic record-and-check function
-- ===========================================================================

CREATE FUNCTION public.record_export_usage(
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
SECURITY INVOKER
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

-- ===========================================================================
-- 3. Privileges: service_role only
-- ===========================================================================

ALTER TABLE public.export_usage ENABLE ROW LEVEL SECURITY; -- no policy: deny by default for client roles

REVOKE ALL ON TABLE public.export_usage FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.export_usage TO service_role;

REVOKE ALL ON FUNCTION public.record_export_usage(text, uuid, timestamptz, uuid, uuid, text, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_export_usage(text, uuid, timestamptz, uuid, uuid, text, integer)
  TO service_role;
