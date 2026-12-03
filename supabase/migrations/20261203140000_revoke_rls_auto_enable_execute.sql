-- Least privilege for the Supabase-provided event-trigger function
-- public.rls_auto_enable() (backs the "ensure_rls" event trigger, which enables
-- RLS on new public tables). Postgres does not check the caller's EXECUTE
-- privilege when firing an event trigger, so revoking API-role access keeps the
-- safety net working while removing /rest/v1/rpc/rls_auto_enable exposure.
-- Guarded: the function exists on hosted projects but may not on a local database.
DO $$
BEGIN
  IF to_regprocedure('public.rls_auto_enable()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
  END IF;
END;
$$;
