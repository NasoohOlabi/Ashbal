ALTER TABLE public.students ADD COLUMN IF NOT EXISTS deleted_at timestamptz;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.students'::regclass
                 AND conname = 'students_deleted_inactive') THEN
    ALTER TABLE public.students ADD CONSTRAINT students_deleted_inactive
      CHECK (deleted_at IS NULL OR NOT active);
  END IF;

  IF to_regclass('public.qr_station_activity') IS NOT NULL THEN
    CREATE INDEX IF NOT EXISTS qr_station_activity_student_idx
      ON public.qr_station_activity(student_id) WHERE student_id IS NOT NULL;
  END IF;
END $$;

-- Historical unpacked events can carry a student ID different from the row's FK.
CREATE INDEX IF NOT EXISTS events_legacy_payload_student_idx
  ON public.events (lower(payload ->> 'studentId'))
  WHERE NOT payload_packed AND lower(payload ->> 'studentId') <> student_id::text;
