-- fixture: alter-column-type with empty marker

-- data-safety: backup
ALTER TABLE public.items ALTER COLUMN quantity TYPE smallint;
