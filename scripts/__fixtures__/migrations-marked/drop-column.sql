-- fixture: drop-column with marker

-- data-safety: backup table exported before this change
ALTER TABLE public.items DROP COLUMN legacy_note;
