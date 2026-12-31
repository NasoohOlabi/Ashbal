ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS visible_to_parents boolean NOT NULL DEFAULT true;
