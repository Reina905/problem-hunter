-- Problem Hunter: personal research library keyset listing
-- (Application spec, task 8.2; Requirements 24, 34; Decisions DD6, DD7).
-- One index and one function; no data-losing statement.
-- The function is SECURITY DEFINER like the Spec 04 session functions. It filters
-- only on p_user_id, which the route takes from the verified token, never from the client.
-- Keyset pagination on (created_at, id) is stable under inserts. last_created_at
-- carries microseconds as text so the cursor round-trips without precision loss.

CREATE INDEX research_sessions_user_created_idx
  ON public.research_sessions (user_id, created_at DESC, id DESC)
  WHERE user_id IS NOT NULL;

CREATE FUNCTION public.list_user_research_sessions(
  p_user_id          uuid,
  p_limit            integer,
  p_saved_only       boolean,
  p_after_created_at timestamptz,
  p_after_id         uuid
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_rows       jsonb;
  v_count      integer;
  v_last_at    text;
  v_last_id    uuid;
BEGIN
  IF p_user_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'invalid library request';
  END IF;
  IF (p_after_created_at IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'invalid library cursor';
  END IF;
  WITH page AS (
    SELECT s.*
      FROM public.research_sessions s
      WHERE s.user_id = p_user_id
        AND s.anonymous_session_id IS NULL
        AND (NOT coalesce(p_saved_only, false) OR s.is_saved)
        AND (p_after_created_at IS NULL OR (s.created_at, s.id) < (p_after_created_at, p_after_id))
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT p_limit + 1
  ), numbered AS (
    SELECT p.*, row_number() OVER (ORDER BY p.created_at DESC, p.id DESC) AS rn FROM page p
  )
  SELECT
    coalesce(jsonb_agg(to_jsonb(n) - 'rn' ORDER BY n.rn) FILTER (WHERE n.rn <= p_limit), '[]'::jsonb),
    count(*)::integer,
    max(to_char(n.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      FILTER (WHERE n.rn = least(p_limit, (SELECT count(*) FROM numbered))),
    (array_agg(n.id) FILTER (WHERE n.rn = least(p_limit, (SELECT count(*) FROM numbered))))[1]
  INTO v_rows, v_count, v_last_at, v_last_id
  FROM numbered n;
  RETURN jsonb_build_object(
    'items', v_rows,
    'has_more', v_count > p_limit,
    'last_created_at', v_last_at,
    'last_id', v_last_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.list_user_research_sessions(uuid, integer, boolean, timestamptz, uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_user_research_sessions(uuid, integer, boolean, timestamptz, uuid)
  TO service_role;
