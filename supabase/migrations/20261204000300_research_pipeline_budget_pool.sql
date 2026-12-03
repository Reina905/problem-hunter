-- Problem Hunter: budget reservation and Research_Pool functions
-- (Research Pipeline spec, task 11.4; Requirements 12, 14; Decision ID5).
-- Function definitions only; no data-losing statement.
-- Every SQL statement is static: no dynamic SQL is built from p_counter.

-- ===========================================================================
-- 1. reserve_budget: atomic conditional increment, one static branch per counter
-- ===========================================================================

CREATE FUNCTION public.reserve_budget(p_session_id uuid, p_counter text, p_limit integer)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_counter NOT IN ('query', 'extraction', 'analysis') THEN
    RAISE EXCEPTION 'unknown counter';
  END IF;

  -- The progress row is created lazily; an existing row is left untouched.
  INSERT INTO public.research_progress (research_session_id)
    VALUES (p_session_id)
    ON CONFLICT (research_session_id) DO NOTHING;

  IF p_counter = 'query' THEN
    UPDATE public.research_progress
      SET queries_used = queries_used + 1
      WHERE research_session_id = p_session_id AND queries_used < p_limit;
  ELSIF p_counter = 'extraction' THEN
    UPDATE public.research_progress
      SET extractions_used = extractions_used + 1
      WHERE research_session_id = p_session_id AND extractions_used < p_limit;
  ELSE
    UPDATE public.research_progress
      SET analyses_used = analyses_used + 1
      WHERE research_session_id = p_session_id AND analyses_used < p_limit;
  END IF;

  -- A reservation that lost the race (or hit the limit) updated no row: no partial write.
  RETURN FOUND;
END;
$$;

-- ===========================================================================
-- 2. add_pool_source: idempotent per (session, canonical URL); cap refuses new URLs only
-- ===========================================================================

CREATE FUNCTION public.add_pool_source(
  p_session_id          uuid,
  p_canonical_url       text,
  p_original_url        text,
  p_source_type         text,
  p_origin              text,
  p_provider            text,
  p_discovered_by_stage text,
  p_discovery_query     text,
  p_reused_from_cache   boolean,
  p_max_sources         integer
)
RETURNS TABLE (added boolean, refused boolean, source_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id    uuid;
  v_count integer;
BEGIN
  SELECT s.id INTO v_id
    FROM public.sources s
    WHERE s.research_session_id = p_session_id AND s.canonical_url = p_canonical_url;
  IF v_id IS NOT NULL THEN
    -- An already-pooled URL is never refused; first recorded provenance stays.
    RETURN QUERY SELECT false, false, v_id;
    RETURN;
  END IF;

  SELECT count(*) INTO v_count
    FROM public.sources s
    WHERE s.research_session_id = p_session_id;
  IF v_count >= p_max_sources THEN
    RETURN QUERY SELECT false, true, NULL::uuid;
    RETURN;
  END IF;

  INSERT INTO public.sources (
    research_session_id, url, canonical_url, source_type, origin, provider,
    discovered_by_stage, discovery_query, reused_from_cache, collected_at
  ) VALUES (
    p_session_id, p_original_url, p_canonical_url, p_source_type, p_origin, p_provider,
    p_discovered_by_stage, p_discovery_query, p_reused_from_cache, now()
  )
  ON CONFLICT (research_session_id, canonical_url) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN
    -- Lost a race: the concurrent insert's provenance wins.
    SELECT s.id INTO v_id
      FROM public.sources s
      WHERE s.research_session_id = p_session_id AND s.canonical_url = p_canonical_url;
    RETURN QUERY SELECT false, false, v_id;
    RETURN;
  END IF;

  RETURN QUERY SELECT true, false, v_id;
END;
$$;

-- ===========================================================================
-- 3. attach_pool_content: content is attached once, never overwritten
-- ===========================================================================

CREATE FUNCTION public.attach_pool_content(
  p_session_id    uuid,
  p_canonical_url text,
  p_text          text,
  p_content_hash  text,
  p_truncated     boolean
)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  UPDATE public.sources
    SET extracted_content = p_text,
        content_hash      = p_content_hash,
        content_truncated = p_truncated,
        extracted_at      = now()
    WHERE research_session_id = p_session_id
      AND canonical_url = p_canonical_url
      AND extracted_content IS NULL;
$$;

-- ===========================================================================
-- 4. Privileges: service_role only
-- ===========================================================================

REVOKE ALL ON FUNCTION
  public.reserve_budget(uuid, text, integer),
  public.add_pool_source(uuid, text, text, text, text, text, text, text, boolean, integer),
  public.attach_pool_content(uuid, text, text, text, boolean)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.reserve_budget(uuid, text, integer),
  public.add_pool_source(uuid, text, text, text, text, text, text, text, boolean, integer),
  public.attach_pool_content(uuid, text, text, text, boolean)
TO service_role;
