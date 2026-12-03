-- Problem Hunter: progress publication and realtime.messages policy
-- (Research Pipeline spec, task 11.5; Requirements 3.15, 19.4, 19.5, 19.10, 19.11).
-- No statement here is data-losing, so no data-safety marker is required.

-- publish_progress_event: sends a private Realtime broadcast on the topic
-- 'progress:<session_id>' only when the session has a registered owner
-- (user_id IS NOT NULL). It is a no-op for an anonymous owner and for an
-- unknown session. Callable by service_role only.
CREATE FUNCTION public.publish_progress_event(p_session_id uuid, p_payload jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_is_registered boolean;
BEGIN
  SELECT rs.user_id IS NOT NULL
    INTO v_is_registered
    FROM public.research_sessions rs
    WHERE rs.id = p_session_id;

  IF v_is_registered IS TRUE THEN
    PERFORM realtime.send(p_payload, 'progress', 'progress:' || p_session_id::text, true);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.publish_progress_event(uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.publish_progress_event(uuid, jsonb) TO service_role;

-- realtime.messages: Row Level Security is already enabled by the platform.
-- Do NOT add ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY here:
-- it fails with "must be owner of table messages" and aborts this entire
-- migration transaction, including the CREATE POLICY below (design INT-9).
-- Exactly one policy is defined, for authenticated only; there is no anon policy.
CREATE POLICY "research session owners can receive progress"
ON "realtime"."messages"
FOR SELECT
TO authenticated
USING (
  realtime.messages.extension = 'broadcast'
  AND EXISTS (
    SELECT 1
    FROM public.research_sessions rs
    WHERE rs.user_id = (SELECT auth.uid())
      AND 'progress:' || rs.id::text = (SELECT realtime.topic())
  )
);
