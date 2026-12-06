-- The canonical payload remains the external and backup representation.
CREATE OR REPLACE FUNCTION wartaq_attendance_packable(p jsonb, student uuid, enrollment uuid)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE day date;
BEGIN
  IF jsonb_typeof(p) <> 'object' OR enrollment IS NULL OR
    p->>'kind' IS DISTINCT FROM 'attendance' OR
    p->>'studentId' IS DISTINCT FROM student::text OR
    p->>'enrollmentId' IS DISTINCT FROM enrollment::text OR
    student::text !~ '^(00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$' OR
    enrollment::text !~ '^(00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff|[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$' OR
    (p - ARRAY['kind', 'studentId', 'enrollmentId', 'date', 'status']) <> '{}'::jsonb OR
    jsonb_typeof(p->'date') IS DISTINCT FROM 'string' OR
    p->>'date' !~ '^\d{4}-\d{2}-\d{2}$' OR
    NOT (p ? 'status') OR
    NOT (p->'status' = 'null'::jsonb OR p->'status' IN ('"present"'::jsonb, '"absent"'::jsonb, '"excused"'::jsonb, '"early"'::jsonb, '"late"'::jsonb)) THEN
    RETURN false;
  END IF;
  BEGIN
    day := (p->>'date')::date;
    RETURN to_char(day, 'YYYY-MM-DD') = p->>'date';
  EXCEPTION WHEN datetime_field_overflow OR invalid_datetime_format THEN
    RETURN false;
  END;
END $$;

CREATE OR REPLACE FUNCTION wartaq_pack_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.payload_packed THEN
    RAISE EXCEPTION 'packed event input is not allowed';
  END IF;
  IF wartaq_attendance_packable(NEW.payload, NEW.student_id, NEW.enrollment_id) THEN
    NEW.payload := NEW.payload - ARRAY['studentId', 'enrollmentId'];
    NEW.payload_packed := true;
  END IF;
  RETURN NEW;
END $$;

DO $$
DECLARE
  -- Use the PostgreSQL 17 catalog form to recognize the validated checks from prior deployments.
  enrollment_check constant text := $check$(payload_packed OR ((payload ->> 'kind'::text) <> 'attendance'::text) OR (NOT ((payload ->> 'enrollmentId'::text) IS DISTINCT FROM (enrollment_id)::text)))$check$;
  packed_check constant text := $check$((NOT payload_packed) OR ((NOT (payload ?| ARRAY['studentId'::text, 'enrollmentId'::text])) AND wartaq_attendance_packable(wartaq_event_payload(payload, true, student_id, enrollment_id), student_id, enrollment_id)))$check$;
  packing_enabled boolean := EXISTS (
    SELECT FROM pg_trigger WHERE tgrelid = 'events'::regclass AND tgname = 'wartaq_pack_event'
      AND tgfoid = 'wartaq_pack_event()'::regprocedure
      AND tgtype = 7 -- ROW (1), BEFORE (2), INSERT (4)
      AND tgenabled IN ('O', 'A') AND tgnargs = 0 AND tgqual IS NULL
  );
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_constraint WHERE conrelid = 'events'::regclass
      AND conname = 'events_attendance_enrollment_check' AND convalidated
      AND pg_get_expr(conbin, conrelid) = enrollment_check
  ) THEN
    ALTER TABLE events DROP CONSTRAINT IF EXISTS events_attendance_enrollment_check;
    EXECUTE 'ALTER TABLE events ADD CONSTRAINT events_attendance_enrollment_check CHECK ' || enrollment_check;
  END IF;
  IF NOT packing_enabled THEN
    UPDATE events SET payload = payload - ARRAY['studentId', 'enrollmentId'], payload_packed = true
      WHERE NOT payload_packed AND wartaq_attendance_packable(payload, student_id, enrollment_id);
    -- Reclaim obsolete tuple versions after committing the backfill.
  END IF;
  IF NOT EXISTS (
    SELECT FROM pg_constraint WHERE conrelid = 'events'::regclass
      AND conname = 'events_packed_payload_check' AND convalidated
      AND pg_get_expr(conbin, conrelid) = packed_check
  ) THEN
    ALTER TABLE events DROP CONSTRAINT IF EXISTS events_packed_payload_check;
    EXECUTE 'ALTER TABLE events ADD CONSTRAINT events_packed_payload_check CHECK ' || packed_check;
  END IF;
  IF NOT packing_enabled THEN
    DROP TRIGGER IF EXISTS wartaq_pack_event ON events;
    CREATE TRIGGER wartaq_pack_event BEFORE INSERT ON events
      FOR EACH ROW EXECUTE FUNCTION wartaq_pack_event();
  END IF;

  DROP INDEX IF EXISTS events_teacher_sequence_idx;
  DROP INDEX IF EXISTS events_attendance_version_idx;
  IF to_regclass('events_student_idx') IS NULL THEN
    CREATE INDEX events_student_idx ON events(student_id);
  END IF;
END $$;
