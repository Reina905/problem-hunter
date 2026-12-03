-- Problem Hunter: Evidence and Opportunities (Spec 05), migration 2 of 3:
-- database invariants for claims, accessibility, and audits (Requirement 8).
--
-- Adds no table and changes no data. Every function uses a fixed empty
-- search_path and schema-qualifies every object.

-- ===========================================================================
-- 1. Claim support invariant (Requirements 8.1, 8.2, 8.3)
-- ===========================================================================

-- Returns when the claim row is gone (session cascade delete) or is not verified.
-- Otherwise a verified claim needs a 'supports' link to an extracted_content
-- evidence record of an accessible source of the same session. The message
-- carries no row content.
CREATE FUNCTION public.assert_claim_support(p_claim_id uuid) RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_status text;
BEGIN
  SELECT c.audit_status INTO v_status FROM public.claims c WHERE c.id = p_claim_id;
  IF NOT FOUND OR v_status <> 'verified' THEN
    RETURN;
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.claim_evidence ce
    JOIN public.evidence_records er
      ON er.id = ce.evidence_record_id AND er.research_session_id = ce.research_session_id
    JOIN public.sources s
      ON s.id = er.source_id AND s.research_session_id = er.research_session_id
    WHERE ce.claim_id = p_claim_id
      AND ce.stance = 'supports'
      AND er.excerpt_origin = 'extracted_content'
      AND s.accessibility_status = 'accessible'
  ) THEN
    RAISE EXCEPTION 'verified claim lacks accessible supporting evidence'
      USING ERRCODE = '23514';
  END IF;
END
$$;

-- Trigger wrappers: one per table, each deferred to commit (Decision D7), so one
-- transaction may attach evidence, mark the source accessible, and verify the
-- claim in any order.

CREATE FUNCTION public.check_claim_support_from_claim() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM public.assert_claim_support(NEW.id);
  RETURN NULL;
END
$$;

CREATE FUNCTION public.check_claim_support_from_claim_evidence() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  PERFORM public.assert_claim_support(OLD.claim_id);
  IF TG_OP = 'UPDATE' AND NEW.claim_id IS DISTINCT FROM OLD.claim_id THEN
    PERFORM public.assert_claim_support(NEW.claim_id);
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION public.check_claim_support_from_evidence_record() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_claim_id uuid;
BEGIN
  FOR v_claim_id IN
    SELECT DISTINCT ce.claim_id FROM public.claim_evidence ce WHERE ce.evidence_record_id = NEW.id
  LOOP
    PERFORM public.assert_claim_support(v_claim_id);
  END LOOP;
  RETURN NULL;
END
$$;

CREATE FUNCTION public.check_claim_support_from_source() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_claim_id uuid;
BEGIN
  FOR v_claim_id IN
    SELECT DISTINCT ce.claim_id
    FROM public.claim_evidence ce
    JOIN public.evidence_records er
      ON er.id = ce.evidence_record_id AND er.research_session_id = ce.research_session_id
    WHERE er.source_id = NEW.id
  LOOP
    PERFORM public.assert_claim_support(v_claim_id);
  END LOOP;
  RETURN NULL;
END
$$;

CREATE CONSTRAINT TRIGGER claims_verified_support_check
  AFTER INSERT OR UPDATE OF audit_status ON public.claims
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.check_claim_support_from_claim();

CREATE CONSTRAINT TRIGGER claim_evidence_verified_support_check
  AFTER UPDATE OR DELETE ON public.claim_evidence
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.check_claim_support_from_claim_evidence();

CREATE CONSTRAINT TRIGGER evidence_records_verified_support_check
  AFTER UPDATE OF excerpt_origin ON public.evidence_records
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.check_claim_support_from_evidence_record();

CREATE CONSTRAINT TRIGGER sources_verified_support_check
  AFTER UPDATE OF accessibility_status ON public.sources
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION public.check_claim_support_from_source();

-- ===========================================================================
-- 2. Status-write guards (Decision DD8; Requirements 8.4, 8.5)
--    Defense in depth against accidental writes, not an authorization boundary.
--    The write functions of migration 3 set ph.status_write transaction-locally.
-- ===========================================================================

CREATE FUNCTION public.guard_claim_audit_status() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('ph.status_write', true) IS DISTINCT FROM 'on' THEN
    -- A new claim may start as needs_review; any other value or change needs the flag.
    IF TG_OP = 'INSERT' THEN
      IF NEW.audit_status <> 'needs_review' THEN
        RAISE EXCEPTION 'claims.audit_status is written only by database functions'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.audit_status IS DISTINCT FROM OLD.audit_status THEN
      RAISE EXCEPTION 'claims.audit_status is written only by database functions'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION public.guard_source_accessibility_status() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('ph.status_write', true) IS DISTINCT FROM 'on' THEN
    -- A new source may start as unchecked; any other value or change needs the flag.
    IF TG_OP = 'INSERT' THEN
      IF NEW.accessibility_status <> 'unchecked' THEN
        RAISE EXCEPTION 'sources.accessibility_status is written only by database functions'
          USING ERRCODE = '42501';
      END IF;
    ELSIF NEW.accessibility_status IS DISTINCT FROM OLD.accessibility_status THEN
      RAISE EXCEPTION 'sources.accessibility_status is written only by database functions'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

CREATE FUNCTION public.guard_opportunity_audit_write() RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('ph.status_write', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'opportunity_audits is written only by database functions'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER claims_audit_status_guard
  BEFORE INSERT OR UPDATE ON public.claims
  FOR EACH ROW EXECUTE FUNCTION public.guard_claim_audit_status();

CREATE TRIGGER sources_accessibility_status_guard
  BEFORE INSERT OR UPDATE ON public.sources
  FOR EACH ROW EXECUTE FUNCTION public.guard_source_accessibility_status();

CREATE TRIGGER opportunity_audits_write_guard
  BEFORE INSERT OR UPDATE ON public.opportunity_audits
  FOR EACH ROW EXECUTE FUNCTION public.guard_opportunity_audit_write();

-- ===========================================================================
-- 3. Privileges: only the backend role may call these functions directly
-- ===========================================================================

REVOKE ALL ON FUNCTION public.assert_claim_support(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_claim_support_from_claim() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_claim_support_from_claim_evidence() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_claim_support_from_evidence_record() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_claim_support_from_source() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_claim_audit_status() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_source_accessibility_status() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.guard_opportunity_audit_write() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.assert_claim_support(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.check_claim_support_from_claim() TO service_role;
GRANT EXECUTE ON FUNCTION public.check_claim_support_from_claim_evidence() TO service_role;
GRANT EXECUTE ON FUNCTION public.check_claim_support_from_evidence_record() TO service_role;
GRANT EXECUTE ON FUNCTION public.check_claim_support_from_source() TO service_role;
