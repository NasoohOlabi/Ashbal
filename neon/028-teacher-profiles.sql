ALTER TABLE teachers ADD COLUMN IF NOT EXISTS phone text;
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS notes text;
ALTER TABLE teachers ADD COLUMN IF NOT EXISTS archived_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='teachers_archived_inactive' AND conrelid='teachers'::regclass) THEN
    ALTER TABLE teachers ADD CONSTRAINT teachers_archived_inactive CHECK (archived_at IS NULL OR NOT active);
  END IF;
END $$;
