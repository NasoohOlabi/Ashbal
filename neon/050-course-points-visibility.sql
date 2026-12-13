ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS points_enabled boolean NOT NULL DEFAULT true;
