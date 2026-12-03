-- Problem Hunter: Research Pipeline cache functions (Research Pipeline spec, task 11.3).
-- Mirrors the CacheProvider Port (supabase/functions/research/application/ports/cache-provider.ts).
-- Every statement is static SQL (Decision ID6): one function pair per cache table, no dynamic table names.
-- All functions touch the cache tables, cache_locks and cache_metrics only, never evidence tables
-- (Requirement 18.6). Expiry always uses the database clock (Requirement 15.7).
-- No statement here is data-losing at the schema level (no DROP/TRUNCATE/type change); the DELETEs
-- below live inside function bodies and are always filtered, so no data-safety marker is required.
--
-- Port mapping notes:
--   * extraction_cache is unique on (canonical_url, provider); its Port "cacheKey" is the canonical URL.
--   * ai_analysis_cache has no category column; its Port "category" is the agent_type.

-- ===========================================================================
-- 1. Search cache
-- ===========================================================================

CREATE FUNCTION public.cache_get_search(p_cache_key text)
RETURNS TABLE (response jsonb, category text, expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  -- One statement: the expiry check and the hit-count increment are atomic (15.7, 15.8).
  UPDATE public.search_cache AS c
    SET hit_count = c.hit_count + 1
    WHERE c.cache_key = p_cache_key AND c.expires_at > now()
  RETURNING c.response, c.category, c.expires_at;
$$;

CREATE FUNCTION public.cache_set_search(
  p_cache_key   text,
  p_query       text,
  p_provider    text,
  p_response    jsonb,
  p_category    text,
  p_source_type text,
  p_ttl_seconds integer,
  p_max_entries integer
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_ttl_seconds IS NULL OR p_ttl_seconds <= 0 THEN
    RAISE EXCEPTION 'p_ttl_seconds must be positive';
  END IF;
  IF p_max_entries IS NULL OR p_max_entries < 1 THEN
    RAISE EXCEPTION 'p_max_entries must be at least 1';
  END IF;

  INSERT INTO public.search_cache
    (cache_key, query, provider, response, category, source_type, expires_at)
  VALUES
    (p_cache_key, p_query, p_provider, p_response, p_category, p_source_type,
     now() + make_interval(secs => p_ttl_seconds))
  ON CONFLICT (cache_key) DO UPDATE SET
    query = excluded.query,
    provider = excluded.provider,
    response = excluded.response,
    category = excluded.category,
    source_type = excluded.source_type,
    expires_at = excluded.expires_at,
    updated_at = now()
  RETURNING id INTO v_id;

  -- Evict down to p_max_entries: expired rows first, then earliest expiry (15.14).
  DELETE FROM public.search_cache
  WHERE id IN (
    SELECT s.id FROM public.search_cache AS s
    WHERE s.id <> v_id
    ORDER BY s.expires_at ASC
    LIMIT greatest((SELECT count(*) FROM public.search_cache) - p_max_entries, 0)
  );
END;
$$;

-- ===========================================================================
-- 2. Extraction cache
-- ===========================================================================

CREATE FUNCTION public.cache_get_extraction(p_canonical_url text, p_provider text)
RETURNS TABLE (
  extracted_content text,
  content_hash      text,
  original_url      text,
  metadata          jsonb,
  category          text,
  expires_at        timestamptz
)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.extraction_cache AS c
    SET hit_count = c.hit_count + 1
    WHERE c.canonical_url = p_canonical_url
      AND c.provider = p_provider
      AND c.expires_at > now()
  RETURNING c.extracted_content, c.content_hash, c.original_url, c.metadata, c.category, c.expires_at;
$$;

CREATE FUNCTION public.cache_set_extraction(
  p_canonical_url     text,
  p_provider          text,
  p_extracted_content text,
  p_content_hash      text,
  p_original_url      text,
  p_metadata          jsonb,
  p_category          text,
  p_ttl_seconds       integer,
  p_max_entries       integer
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_ttl_seconds IS NULL OR p_ttl_seconds <= 0 THEN
    RAISE EXCEPTION 'p_ttl_seconds must be positive';
  END IF;
  IF p_max_entries IS NULL OR p_max_entries < 1 THEN
    RAISE EXCEPTION 'p_max_entries must be at least 1';
  END IF;

  INSERT INTO public.extraction_cache
    (canonical_url, provider, extracted_content, content_hash, original_url, metadata, category, expires_at)
  VALUES
    (p_canonical_url, p_provider, p_extracted_content, p_content_hash, p_original_url,
     coalesce(p_metadata, '{}'::jsonb), p_category, now() + make_interval(secs => p_ttl_seconds))
  ON CONFLICT (canonical_url, provider) DO UPDATE SET
    extracted_content = excluded.extracted_content,
    content_hash = excluded.content_hash,
    original_url = excluded.original_url,
    metadata = excluded.metadata,
    category = excluded.category,
    expires_at = excluded.expires_at,
    updated_at = now()
  RETURNING id INTO v_id;

  DELETE FROM public.extraction_cache
  WHERE id IN (
    SELECT s.id FROM public.extraction_cache AS s
    WHERE s.id <> v_id
    ORDER BY s.expires_at ASC
    LIMIT greatest((SELECT count(*) FROM public.extraction_cache) - p_max_entries, 0)
  );
END;
$$;

-- ===========================================================================
-- 3. AI analysis cache (category is the agent_type)
-- ===========================================================================

CREATE FUNCTION public.cache_get_analysis(p_cache_key text)
RETURNS TABLE (result jsonb, category text, expires_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.ai_analysis_cache AS c
    SET hit_count = c.hit_count + 1
    WHERE c.cache_key = p_cache_key AND c.expires_at > now()
  RETURNING c.result, c.agent_type, c.expires_at;
$$;

CREATE FUNCTION public.cache_set_analysis(
  p_cache_key             text,
  p_agent_type            text,
  p_model                 text,
  p_prompt_version        text,
  p_output_schema_version text,
  p_scope_id              uuid,
  p_result                jsonb,
  p_ttl_seconds           integer,
  p_max_entries           integer
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_ttl_seconds IS NULL OR p_ttl_seconds <= 0 THEN
    RAISE EXCEPTION 'p_ttl_seconds must be positive';
  END IF;
  IF p_max_entries IS NULL OR p_max_entries < 1 THEN
    RAISE EXCEPTION 'p_max_entries must be at least 1';
  END IF;

  INSERT INTO public.ai_analysis_cache
    (cache_key, agent_type, model, prompt_version, output_schema_version, scope_id, result, expires_at)
  VALUES
    (p_cache_key, p_agent_type, p_model, p_prompt_version, p_output_schema_version, p_scope_id,
     p_result, now() + make_interval(secs => p_ttl_seconds))
  ON CONFLICT (cache_key) DO UPDATE SET
    agent_type = excluded.agent_type,
    model = excluded.model,
    prompt_version = excluded.prompt_version,
    output_schema_version = excluded.output_schema_version,
    scope_id = excluded.scope_id,
    result = excluded.result,
    expires_at = excluded.expires_at,
    updated_at = now()
  RETURNING id INTO v_id;

  DELETE FROM public.ai_analysis_cache
  WHERE id IN (
    SELECT s.id FROM public.ai_analysis_cache AS s
    WHERE s.id <> v_id
    ORDER BY s.expires_at ASC
    LIMIT greatest((SELECT count(*) FROM public.ai_analysis_cache) - p_max_entries, 0)
  );
END;
$$;

-- ===========================================================================
-- 4. Locks (Requirement 16)
-- ===========================================================================

-- Returns true only when the lock was absent or expired and is now held by p_lock_owner.
-- A false WHERE on the conflict branch writes nothing and RETURNING yields no row.
CREATE FUNCTION public.acquire_cache_lock(p_cache_key text, p_lock_owner text, p_ttl_seconds integer)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_acquired boolean;
BEGIN
  IF p_ttl_seconds IS NULL OR p_ttl_seconds <= 0 THEN
    RAISE EXCEPTION 'p_ttl_seconds must be positive';
  END IF;

  INSERT INTO public.cache_locks (cache_key, lock_owner, expires_at)
  VALUES (p_cache_key, p_lock_owner, now() + make_interval(secs => p_ttl_seconds))
  ON CONFLICT (cache_key) DO UPDATE
    SET lock_owner = excluded.lock_owner,
        expires_at = excluded.expires_at,
        updated_at = now()
    WHERE public.cache_locks.expires_at <= now()
  RETURNING true INTO v_acquired;

  RETURN coalesce(v_acquired, false);
END;
$$;

CREATE FUNCTION public.release_cache_lock(p_cache_key text, p_lock_owner text)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  DELETE FROM public.cache_locks
  WHERE cache_key = p_cache_key AND lock_owner = p_lock_owner;
$$;

-- ===========================================================================
-- 5. Metrics (Requirement 18.1): one atomic upsert per kind and UTC day
-- ===========================================================================

CREATE FUNCTION public.record_cache_metric(p_kind text, p_event text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_day date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF p_event NOT IN ('hit', 'miss', 'store') THEN
    RAISE EXCEPTION 'unsupported cache metric event';
  END IF;

  INSERT INTO public.cache_metrics (kind, day, hits, misses, stores)
  VALUES (
    p_kind, v_day,
    CASE WHEN p_event = 'hit'   THEN 1 ELSE 0 END,
    CASE WHEN p_event = 'miss'  THEN 1 ELSE 0 END,
    CASE WHEN p_event = 'store' THEN 1 ELSE 0 END
  )
  ON CONFLICT (kind, day) DO UPDATE SET
    hits   = public.cache_metrics.hits   + (CASE WHEN p_event = 'hit'   THEN 1 ELSE 0 END),
    misses = public.cache_metrics.misses + (CASE WHEN p_event = 'miss'  THEN 1 ELSE 0 END),
    stores = public.cache_metrics.stores + (CASE WHEN p_event = 'store' THEN 1 ELSE 0 END),
    updated_at = now();
END;
$$;

-- ===========================================================================
-- 6. Invalidation (Requirement 18.5, 18.6): cache tables only, never evidence.
--    Each returns jsonb {"search": n, "extraction": n, "ai_analysis": n} with rows deleted.
-- ===========================================================================

CREATE FUNCTION public.invalidate_cache_by_key(p_kind text, p_cache_key text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_search integer := 0;
  v_extraction integer := 0;
  v_analysis integer := 0;
BEGIN
  IF p_kind = 'search' THEN
    DELETE FROM public.search_cache WHERE cache_key = p_cache_key;
    GET DIAGNOSTICS v_search = ROW_COUNT;
  ELSIF p_kind = 'extraction' THEN
    DELETE FROM public.extraction_cache WHERE canonical_url = p_cache_key;
    GET DIAGNOSTICS v_extraction = ROW_COUNT;
  ELSIF p_kind = 'ai_analysis' THEN
    DELETE FROM public.ai_analysis_cache WHERE cache_key = p_cache_key;
    GET DIAGNOSTICS v_analysis = ROW_COUNT;
  ELSE
    RAISE EXCEPTION 'unsupported cache kind';
  END IF;
  RETURN jsonb_build_object('search', v_search, 'extraction', v_extraction, 'ai_analysis', v_analysis);
END;
$$;

CREATE FUNCTION public.invalidate_cache_by_category(p_kind text, p_category text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_search integer := 0;
  v_extraction integer := 0;
  v_analysis integer := 0;
BEGIN
  IF p_kind = 'search' THEN
    DELETE FROM public.search_cache WHERE category = p_category;
    GET DIAGNOSTICS v_search = ROW_COUNT;
  ELSIF p_kind = 'extraction' THEN
    DELETE FROM public.extraction_cache WHERE category = p_category;
    GET DIAGNOSTICS v_extraction = ROW_COUNT;
  ELSIF p_kind = 'ai_analysis' THEN
    DELETE FROM public.ai_analysis_cache WHERE agent_type = p_category;
    GET DIAGNOSTICS v_analysis = ROW_COUNT;
  ELSE
    RAISE EXCEPTION 'unsupported cache kind';
  END IF;
  RETURN jsonb_build_object('search', v_search, 'extraction', v_extraction, 'ai_analysis', v_analysis);
END;
$$;

-- p_kind is a Cache_Kind or 'all'.
CREATE FUNCTION public.invalidate_cache_expired(p_kind text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_search integer := 0;
  v_extraction integer := 0;
  v_analysis integer := 0;
BEGIN
  IF p_kind NOT IN ('search', 'extraction', 'ai_analysis', 'all') THEN
    RAISE EXCEPTION 'unsupported cache kind';
  END IF;
  IF p_kind IN ('search', 'all') THEN
    DELETE FROM public.search_cache WHERE expires_at <= now();
    GET DIAGNOSTICS v_search = ROW_COUNT;
  END IF;
  IF p_kind IN ('extraction', 'all') THEN
    DELETE FROM public.extraction_cache WHERE expires_at <= now();
    GET DIAGNOSTICS v_extraction = ROW_COUNT;
  END IF;
  IF p_kind IN ('ai_analysis', 'all') THEN
    DELETE FROM public.ai_analysis_cache WHERE expires_at <= now();
    GET DIAGNOSTICS v_analysis = ROW_COUNT;
  END IF;
  RETURN jsonb_build_object('search', v_search, 'extraction', v_extraction, 'ai_analysis', v_analysis);
END;
$$;

CREATE FUNCTION public.invalidate_cache_by_session(p_scope_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_analysis integer := 0;
BEGIN
  DELETE FROM public.ai_analysis_cache WHERE scope_id = p_scope_id;
  GET DIAGNOSTICS v_analysis = ROW_COUNT;
  RETURN jsonb_build_object('search', 0, 'extraction', 0, 'ai_analysis', v_analysis);
END;
$$;

-- ===========================================================================
-- 7. Privileges: service_role only
-- ===========================================================================

REVOKE ALL ON FUNCTION
  public.cache_get_search(text),
  public.cache_set_search(text, text, text, jsonb, text, text, integer, integer),
  public.cache_get_extraction(text, text),
  public.cache_set_extraction(text, text, text, text, text, jsonb, text, integer, integer),
  public.cache_get_analysis(text),
  public.cache_set_analysis(text, text, text, text, text, uuid, jsonb, integer, integer),
  public.acquire_cache_lock(text, text, integer),
  public.release_cache_lock(text, text),
  public.record_cache_metric(text, text),
  public.invalidate_cache_by_key(text, text),
  public.invalidate_cache_by_category(text, text),
  public.invalidate_cache_expired(text),
  public.invalidate_cache_by_session(uuid)
FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION
  public.cache_get_search(text),
  public.cache_set_search(text, text, text, jsonb, text, text, integer, integer),
  public.cache_get_extraction(text, text),
  public.cache_set_extraction(text, text, text, text, text, jsonb, text, integer, integer),
  public.cache_get_analysis(text),
  public.cache_set_analysis(text, text, text, text, text, uuid, jsonb, integer, integer),
  public.acquire_cache_lock(text, text, integer),
  public.release_cache_lock(text, text),
  public.record_cache_metric(text, text),
  public.invalidate_cache_by_key(text, text),
  public.invalidate_cache_by_category(text, text),
  public.invalidate_cache_expired(text),
  public.invalidate_cache_by_session(uuid)
TO service_role;
