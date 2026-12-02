-- fixture: alter-column-type with marker

-- data-safety: backup table exported before this change
ALTER TABLE public.items ALTER COLUMN quantity TYPE smallint;
