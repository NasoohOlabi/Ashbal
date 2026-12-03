ALTER TABLE courses
  ADD COLUMN IF NOT EXISTS global_default boolean NOT NULL DEFAULT false;

CREATE UNIQUE INDEX IF NOT EXISTS courses_global_default_idx
  ON courses (global_default)
  WHERE global_default;
