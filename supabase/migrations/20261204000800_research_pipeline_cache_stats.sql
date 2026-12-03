-- Problem Hunter: Research Pipeline cache statistics reads (Research Pipeline spec, task 12.3).
-- Backs CacheProvider.getStats and CacheProvider.getDailyMetrics (Requirement 18.2, 18.3).
-- Read-only, static SQL, cache tables and cache_metrics only (Requirement 18.6).
-- The database clock decides expiry (Requirement 15.7). No data-losing statement.

CREATE FUNCTION public.cache_stats()
RETURNS TABLE (kind text, entry_count bigint, expired_count bigint, total_hit_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT 'search'::text,
         count(*),
         count(*) FILTER (WHERE c.expires_at <= now()),
         coalesce(sum(c.hit_count), 0)::bigint
  FROM public.search_cache AS c
  UNION ALL
  SELECT 'extraction'::text,
         count(*),
         count(*) FILTER (WHERE c.expires_at <= now()),
         coalesce(sum(c.hit_count), 0)::bigint
  FROM public.extraction_cache AS c
  UNION ALL
  SELECT 'ai_analysis'::text,
         count(*),
         count(*) FILTER (WHERE c.expires_at <= now()),
         coalesce(sum(c.hit_count), 0)::bigint
  FROM public.ai_analysis_cache AS c;
$$;

CREATE FUNCTION public.cache_daily_metrics(p_from date, p_to date)
RETURNS TABLE (day date, kind text, hits integer, misses integer, stores integer)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_to < p_from THEN
    RAISE EXCEPTION 'invalid metric range';
  END IF;
  IF p_to - p_from > 90 THEN
    RAISE EXCEPTION 'metric range exceeds 90 days';
  END IF;
  RETURN QUERY
    SELECT m.day, m.kind, m.hits, m.misses, m.stores
    FROM public.cache_metrics AS m
    WHERE m.day >= p_from AND m.day <= p_to
    ORDER BY m.day, m.kind;
END;
$$;

REVOKE ALL ON FUNCTION public.cache_stats(), public.cache_daily_metrics(date, date)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cache_stats(), public.cache_daily_metrics(date, date)
TO service_role;
