ALTER TABLE public.assistant_model_usage
  ADD COLUMN IF NOT EXISTS cached_tokens bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cache_tracked_tokens bigint NOT NULL DEFAULT 0;
