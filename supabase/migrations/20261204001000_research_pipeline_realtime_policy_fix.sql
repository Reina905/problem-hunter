-- Problem Hunter: make the realtime.messages progress policy evaluable by its
-- owner (Research Pipeline spec, task 12.10; Requirements 3.15, 19.10, 19.11).
-- No statement here is data-losing, so no data-safety marker is required.
--
-- The policy created in 20261204000400 read public.research_sessions directly.
-- An RLS policy expression runs with the caller's privileges, and the Initial
-- Schema revokes every privilege on research_sessions from authenticated, so
-- every authenticated subscriber (the owner too) got "permission denied".
-- The ownership check now runs inside a SECURITY DEFINER function instead.

-- owns_progress_topic: true only when the caller (auth.uid()) is the
-- registered owner of the session named by a 'progress:<session_id>' topic.
-- It answers for the caller's own identity only, so it reveals nothing about
-- other users' sessions. Executable by authenticated only (never anon).
CREATE FUNCTION public.owns_progress_topic(p_topic text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.research_sessions rs
    WHERE rs.user_id = auth.uid()
      AND auth.uid() IS NOT NULL
      AND 'progress:' || rs.id::text = p_topic
  );
$$;

REVOKE ALL ON FUNCTION public.owns_progress_topic(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.owns_progress_topic(text) TO authenticated;

-- Still exactly one policy on realtime.messages, for authenticated only, and
-- still no ALTER TABLE ... ENABLE ROW LEVEL SECURITY (design INT-9).
ALTER POLICY "research session owners can receive progress"
ON "realtime"."messages"
USING (
  realtime.messages.extension = 'broadcast'
  AND (SELECT public.owns_progress_topic((SELECT realtime.topic())))
);
