-- Research pipeline: schedule the research-worker Edge Function (Req 3.14, design ID4).
-- Secrets are referenced by Vault name only; no secret value appears here.
-- Operators create the Vault secrets once per environment (see CONTRIBUTING.md).

CREATE EXTENSION IF NOT EXISTS pg_cron SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_net SCHEMA extensions;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'project_url')
     AND EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'pipeline_worker_secret') THEN
    -- Idempotent: remove any existing job with the same name before scheduling.
    IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'invoke-research-worker') THEN
      PERFORM cron.unschedule('invoke-research-worker');
    END IF;

    PERFORM cron.schedule(
      'invoke-research-worker',
      '5 seconds',
      $sched$
        SELECT net.http_post(
          url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'project_url') || '/functions/v1/research-worker',
          headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'x-worker-secret', (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'pipeline_worker_secret')
          ),
          body := '{}'::jsonb,
          timeout_milliseconds := 5000
        );
      $sched$
    );
  ELSE
    RAISE NOTICE 'research-worker schedule skipped: Vault secrets "project_url" and/or "pipeline_worker_secret" do not exist yet. Create them, then re-run this migration''s cron.schedule block manually (see CONTRIBUTING.md).';
  END IF;
END $$;
