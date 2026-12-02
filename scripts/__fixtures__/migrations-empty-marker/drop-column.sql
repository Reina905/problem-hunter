-- fixture: drop-column with empty marker

-- data-safety: backup
ALTER TABLE public.items DROP COLUMN legacy_note;
