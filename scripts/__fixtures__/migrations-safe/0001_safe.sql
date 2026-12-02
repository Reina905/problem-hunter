-- Non-destructive only.
CREATE TABLE public.widgets (id uuid PRIMARY KEY, name text NOT NULL);
ALTER TABLE public.widgets ADD COLUMN note text;
CREATE INDEX widgets_name_idx ON public.widgets (name);
DELETE FROM public.widgets WHERE name = 'x';
-- DROP TABLE in a comment is ignored
INSERT INTO public.widgets (id, name) VALUES (gen_random_uuid(), 'DROP TABLE x');
