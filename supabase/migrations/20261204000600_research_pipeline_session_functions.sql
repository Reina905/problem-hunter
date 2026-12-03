-- Problem Hunter: session and anonymous-session functions for the Supabase
-- repositories (Research Pipeline spec, task 12.1; Requirements 1.7, 4.1-4.4, 4.8, 4.9).
-- Function definitions only; no data-losing statement.
-- Every statement is static and parameterized. The conditional operations are
-- single-statement compare-and-swaps, so the Failure_Record is written in the
-- same statement as the failed status. Lost races return applied = false (never raise).
-- Owner parameters: p_owner_kind is 'user' or 'anonymous'; exactly one owner
-- column is non-null on every row these functions write.

-- ===========================================================================
-- 1. Insert under the per-owner active cap (advisory lock serializes per owner)
-- ===========================================================================

CREATE FUNCTION public.insert_session_if_under_cap(
  p_id         uuid,
  p_owner_kind text,
  p_owner_id   uuid,
  p_audience   text,
  p_region     text,
  p_industry   text,
  p_languages  text[],
  p_created_at timestamptz,
  p_max_active integer
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_active integer;
BEGIN
  IF p_owner_kind NOT IN ('user', 'anonymous') THEN
    RAISE EXCEPTION 'unknown owner kind';
  END IF;

  -- Serialize concurrent inserts for the same owner until the transaction ends.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_owner_kind || ':' || p_owner_id::text, 0));

  IF p_owner_kind = 'user' THEN
    SELECT count(*) INTO v_active
      FROM public.research_sessions s
      WHERE s.user_id = p_owner_id AND s.anonymous_session_id IS NULL
        AND s.status NOT IN ('completed', 'failed');
  ELSE
    SELECT count(*) INTO v_active
      FROM public.research_sessions s
      WHERE s.anonymous_session_id = p_owner_id AND s.user_id IS NULL
        AND s.status NOT IN ('completed', 'failed');
  END IF;

  IF v_active >= p_max_active THEN
    RETURN false;
  END IF;

  INSERT INTO public.research_sessions (
    id, user_id, anonymous_session_id, audience, region, industry, languages,
    status, is_saved, created_at, updated_at
  ) VALUES (
    p_id,
    CASE WHEN p_owner_kind = 'user' THEN p_owner_id END,
    CASE WHEN p_owner_kind = 'anonymous' THEN p_owner_id END,
    p_audience, p_region, p_industry, p_languages,
    'pending', false, p_created_at, p_created_at
  );
  RETURN true;
END;
$$;

-- ===========================================================================
-- 2. Reads
-- ===========================================================================

CREATE FUNCTION public.find_session_by_id(p_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT to_jsonb(s) FROM public.research_sessions s WHERE s.id = p_id;
$$;

CREATE FUNCTION public.count_active_sessions_for_owner(p_owner_kind text, p_owner_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT count(*)::integer
    FROM public.research_sessions s
    WHERE s.status NOT IN ('completed', 'failed')
      AND (
        (p_owner_kind = 'user' AND s.user_id = p_owner_id AND s.anonymous_session_id IS NULL)
        OR (p_owner_kind = 'anonymous' AND s.anonymous_session_id = p_owner_id AND s.user_id IS NULL)
      );
$$;

-- ===========================================================================
-- 3. Conditional status update (status and Failure_Record in one statement)
-- ===========================================================================

CREATE FUNCTION public.conditional_update_session_status(
  p_id                 uuid,
  p_expected_status    text,
  p_next_status        text,
  p_failure_code       text,
  p_failed_at_status   text,
  p_now                timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row jsonb;
BEGIN
  UPDATE public.research_sessions s
    SET status = p_next_status,
        failure_code = p_failure_code,
        failed_at_status = p_failed_at_status,
        updated_at = p_now
    WHERE s.id = p_id AND s.status = p_expected_status
    RETURNING to_jsonb(s) INTO v_row;

  IF v_row IS NOT NULL THEN
    RETURN jsonb_build_object('applied', true, 'session', v_row);
  END IF;

  SELECT to_jsonb(s) INTO v_row FROM public.research_sessions s WHERE s.id = p_id;
  RETURN jsonb_build_object('applied', false, 'session', v_row);
END;
$$;

-- ===========================================================================
-- 4. Conditional ownership change
-- ===========================================================================

CREATE FUNCTION public.conditional_change_session_owner(
  p_id             uuid,
  p_expected_kind  text,
  p_expected_id    uuid,
  p_next_kind      text,
  p_next_id        uuid,
  p_now            timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row jsonb;
BEGIN
  IF p_expected_kind NOT IN ('user', 'anonymous') OR p_next_kind NOT IN ('user', 'anonymous') THEN
    RAISE EXCEPTION 'unknown owner kind';
  END IF;

  UPDATE public.research_sessions s
    SET user_id = CASE WHEN p_next_kind = 'user' THEN p_next_id END,
        anonymous_session_id = CASE WHEN p_next_kind = 'anonymous' THEN p_next_id END,
        updated_at = p_now
    WHERE s.id = p_id
      AND (
        (p_expected_kind = 'user' AND s.user_id = p_expected_id AND s.anonymous_session_id IS NULL)
        OR (p_expected_kind = 'anonymous' AND s.anonymous_session_id = p_expected_id AND s.user_id IS NULL)
      )
    RETURNING to_jsonb(s) INTO v_row;

  IF v_row IS NOT NULL THEN
    RETURN jsonb_build_object('applied', true, 'session', v_row);
  END IF;

  SELECT to_jsonb(s) INTO v_row FROM public.research_sessions s WHERE s.id = p_id;
  RETURN jsonb_build_object('applied', false, 'session', v_row);
END;
$$;

-- ===========================================================================
-- 5. Saved flag
-- ===========================================================================

CREATE FUNCTION public.set_session_saved(p_id uuid, p_is_saved boolean, p_now timestamptz)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  WITH updated AS (
    UPDATE public.research_sessions s
      SET is_saved = p_is_saved, updated_at = p_now
      WHERE s.id = p_id
      RETURNING s.*
  )
  SELECT to_jsonb(u) FROM updated u;
$$;

-- ===========================================================================
-- 6. Anonymous sessions
-- ===========================================================================

CREATE FUNCTION public.create_anonymous_session(
  p_id              uuid,
  p_credential_hash text,
  p_created_at      timestamptz,
  p_expires_at      timestamptz
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO public.anonymous_sessions (id, credential_hash, created_at, updated_at, expires_at)
    VALUES (p_id, p_credential_hash, p_created_at, p_created_at, p_expires_at);
$$;

CREATE FUNCTION public.find_anonymous_session_by_credential_hash(p_credential_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT to_jsonb(a) FROM public.anonymous_sessions a WHERE a.credential_hash = p_credential_hash;
$$;

-- ===========================================================================
-- 7. Privileges: service_role only
-- ===========================================================================

REVOKE ALL ON FUNCTION
  public.insert_session_if_under_cap(uuid, text, uuid, text, text, text, text[], timestamptz, integer),
  public.find_session_by_id(uuid),
  public.count_active_sessions_for_owner(text, uuid),
  public.conditional_update_session_status(uuid, text, text, text, text, timestamptz),
  public.conditional_change_session_owner(uuid, text, uuid, text, uuid, timestamptz),
  public.set_session_saved(uuid, boolean, timestamptz),
  public.create_anonymous_session(uuid, text, timestamptz, timestamptz),
  public.find_anonymous_session_by_credential_hash(text)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.insert_session_if_under_cap(uuid, text, uuid, text, text, text, text[], timestamptz, integer),
  public.find_session_by_id(uuid),
  public.count_active_sessions_for_owner(text, uuid),
  public.conditional_update_session_status(uuid, text, text, text, text, timestamptz),
  public.conditional_change_session_owner(uuid, text, uuid, text, uuid, timestamptz),
  public.set_session_saved(uuid, boolean, timestamptz),
  public.create_anonymous_session(uuid, text, timestamptz, timestamptz),
  public.find_anonymous_session_by_credential_hash(text)
TO service_role;
