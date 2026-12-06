\set ON_ERROR_STOP on
\ir ../neon/001-notebook.sql
\ir ../neon/003-courses.sql
\ir ../neon/021-edit-versions.sql
INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ('00000000-0000-4000-8000-000000000001', 'test', 'Test', 'read_write');
INSERT INTO students (id, name, teacher_id) VALUES ('00000000-0000-4000-8000-000000000002', 'Test', '00000000-0000-4000-8000-000000000001');
INSERT INTO courses (id, name) VALUES ('00000000-0000-4000-8000-000000000003', 'Test');
INSERT INTO course_enrollments (id, course_id, student_id) VALUES ('00000000-0000-4000-8000-000000000004', '00000000-0000-4000-8000-000000000003', '00000000-0000-4000-8000-000000000002');
INSERT INTO events (id, teacher_id, student_id, actor, client_time, enrollment_id, payload)
SELECT ('10000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', 'Test', '2026-01-01',
  CASE WHEN n = 3 OR n = 6 THEN NULL ELSE '00000000-0000-4000-8000-000000000004'::uuid END,
  CASE n
    WHEN 1 THEN '{"kind":"attendance","studentId":"00000000-0000-4000-8000-000000000002","enrollmentId":"00000000-0000-4000-8000-000000000004","date":"2026-01-01","status":"early"}'::jsonb
    WHEN 2 THEN '{"kind":"attendance","studentId":"00000000-0000-4000-8000-000000000002","enrollmentId":"00000000-0000-4000-8000-000000000004","date":"2026-01-02","status":null,"extra":true}'::jsonb
    WHEN 3 THEN '{"kind":"attendance","studentId":"00000000-0000-4000-8000-000000000002","date":"2026-01-03","status":"late"}'::jsonb
    WHEN 4 THEN '{"kind":"attendance","studentId":"00000000-0000-4000-8000-000000000002","enrollmentId":"00000000-0000-4000-8000-000000000004","date":"2026-02-30","status":"present"}'::jsonb
    WHEN 5 THEN '{"kind":"attendance","studentId":"00000000-0000-4000-8000-000000000002","enrollmentId":"00000000-0000-4000-8000-000000000004","date":"2026-01-05","status":"absent"}'::jsonb
    WHEN 6 THEN '{"kind":"reversal","targetId":"10000000-0000-4000-8000-000000000001","reason":"test"}'::jsonb
    WHEN 7 THEN '{"kind":"attendance","studentId":"00000000-0000-4000-8000-000000000002","enrollmentId":"00000000-0000-4000-8000-000000000004","date":"2026-01-01","status":null}'::jsonb
    WHEN 8 THEN '{"kind":"attendance","studentId":"00000000-0000-4000-8000-000000000002","enrollmentId":"00000000-0000-4000-8000-000000000004","date":"2026-01-01"}'::jsonb
  END FROM generate_series(1, 8) AS n ORDER BY n;
CREATE TEMP TABLE original AS SELECT id, sequence, payload FROM events;
BEGIN;
\ir ../neon/023-compact-attendance.sql
COMMIT;
INSERT INTO events (id, teacher_id, student_id, actor, client_time, enrollment_id, payload)
SELECT '10000000-0000-4000-8000-000000000009', teacher_id, student_id, actor, client_time, enrollment_id, payload
FROM events WHERE id = '10000000-0000-4000-8000-000000000001';
DO $$ BEGIN
  IF EXISTS (SELECT FROM events WHERE payload_packed) OR
    EXISTS (SELECT FROM events e JOIN original o USING (id) WHERE e.sequence <> o.sequence OR e.payload <> o.payload) OR
    EXISTS (SELECT FROM events WHERE wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) <> payload) THEN
    RAISE EXCEPTION 'reader setup changed the legacy layout';
  END IF;
END $$;
BEGIN;
\ir ../neon/025-enable-attendance-packing.sql
COMMIT;
INSERT INTO events (id, teacher_id, student_id, actor, client_time, enrollment_id, payload)
SELECT '10000000-0000-4000-8000-000000000010', teacher_id, student_id, actor, client_time, enrollment_id, original.payload
FROM events JOIN original USING (id) WHERE id = '10000000-0000-4000-8000-000000000001';
DO $$ BEGIN
  IF EXISTS (SELECT FROM events e JOIN original o USING (id) WHERE e.sequence <> o.sequence OR wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) <> o.payload) THEN RAISE EXCEPTION 'roundtrip changed'; END IF;
  IF (SELECT array_agg(sequence ORDER BY sequence) FROM events WHERE payload_packed)
    IS DISTINCT FROM ARRAY[1, 5, 7, 9, 10]::bigint[] THEN
    RAISE EXCEPTION 'wrong events packed';
  END IF;
  IF (
    SELECT count(*) FROM events e CROSS JOIN original o
    WHERE e.sequence IN (9, 10) AND o.sequence = 1
      AND wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) = o.payload
  ) <> 2 THEN RAISE EXCEPTION 'reader-only or packed insert changed the original mark'; END IF;
  IF NOT EXISTS (SELECT FROM events e JOIN original o USING (id) WHERE e.id = '10000000-0000-4000-8000-000000000001' AND wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) = o.payload) THEN RAISE EXCEPTION 'same retry differs'; END IF;
  IF EXISTS (SELECT FROM events e JOIN original o USING (id) WHERE e.id = '10000000-0000-4000-8000-000000000001' AND wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) = jsonb_set(o.payload, '{status}', '"absent"')) THEN RAISE EXCEPTION 'changed retry matched'; END IF;
END $$;

INSERT INTO events (id, teacher_id, student_id, actor, client_time, enrollment_id, payload)
SELECT ('20000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
  teacher_id, student_id, actor, client_time, enrollment_id, original.payload
FROM events JOIN original USING (id) CROSS JOIN generate_series(1, 12000) AS n
WHERE id = '10000000-0000-4000-8000-000000000001';
CREATE TEMP TABLE first_pack AS
  SELECT id, sequence, payload, payload_packed FROM events;
CREATE TEMP VIEW packed_catalog AS
  SELECT oid FROM pg_constraint
  WHERE conrelid = 'events'::regclass AND convalidated
    AND conname IN ('events_attendance_enrollment_check', 'events_packed_payload_check')
  UNION ALL
  SELECT oid FROM pg_trigger
  WHERE tgrelid = 'events'::regclass AND tgname = 'wartaq_pack_event' AND tgenabled = 'O'
  UNION ALL
  SELECT 'events_student_idx'::regclass::oid;
CREATE TEMP TABLE first_pack_catalog AS SELECT oid FROM packed_catalog;
BEGIN;
\ir ../neon/001-notebook.sql
\ir ../neon/003-courses.sql
\ir ../neon/021-edit-versions.sql
\ir ../neon/023-compact-attendance.sql
DO $$ BEGIN
  IF to_regclass('events_teacher_sequence_idx') IS NOT NULL
     OR to_regclass('events_attendance_version_idx') IS NOT NULL THEN
    RAISE EXCEPTION 'repeated migration rebuilt retired indexes';
  END IF;
END $$;
\ir ../neon/025-enable-attendance-packing.sql
COMMIT;
DO $$ BEGIN
  IF (SELECT count(*) FROM first_pack_catalog) <> 4 OR EXISTS (
    SELECT oid FROM first_pack_catalog EXCEPT SELECT oid FROM packed_catalog
  ) THEN RAISE EXCEPTION 'repeated migration replaced packed ledger catalog entries'; END IF;
  IF EXISTS (
    SELECT FROM events e FULL JOIN first_pack f USING (id)
    WHERE (e.id, e.sequence, e.payload, e.payload_packed)
      IS DISTINCT FROM (f.id, f.sequence, f.payload, f.payload_packed)
  ) THEN RAISE EXCEPTION 'repeated migration changed the packed ledger'; END IF;
END $$;

ALTER TABLE events DISABLE TRIGGER wartaq_pack_event;
INSERT INTO events (id, teacher_id, student_id, actor, client_time, enrollment_id, payload)
SELECT '10000000-0000-4000-8000-000000000011', teacher_id, student_id, actor, client_time, enrollment_id, original.payload
FROM events JOIN original USING (id) WHERE id = '10000000-0000-4000-8000-000000000001';
BEGIN;
\ir ../neon/025-enable-attendance-packing.sql
COMMIT;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_trigger
    WHERE tgrelid = 'events'::regclass AND tgname = 'wartaq_pack_event' AND tgenabled = 'O'
  ) OR NOT EXISTS (
    SELECT FROM events e CROSS JOIN original o
    WHERE e.id = '10000000-0000-4000-8000-000000000011' AND o.sequence = 1
      AND e.payload_packed AND wartaq_event_payload(e.payload, true, e.student_id, e.enrollment_id) = o.payload
  ) THEN RAISE EXCEPTION 'replay did not recover disabled packing'; END IF;
END $$;

ALTER TABLE events DROP CONSTRAINT events_packed_payload_check;
ALTER TABLE events ADD CONSTRAINT events_packed_payload_check CHECK (true);
BEGIN;
\ir ../neon/025-enable-attendance-packing.sql
COMMIT;
DO $$ BEGIN
  BEGIN
    UPDATE events SET payload = '{}'::jsonb WHERE id = '10000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'replay left an incorrect packed payload constraint';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

CREATE TEMP TABLE canonical_before_rollback AS
  SELECT id, sequence, wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) AS payload
  FROM events;
BEGIN;
DROP TRIGGER wartaq_pack_event ON events;
UPDATE events
SET payload = wartaq_event_payload(payload, payload_packed, student_id, enrollment_id), payload_packed = false
WHERE payload_packed;
COMMIT;
DO $$ BEGIN
  IF EXISTS (
    SELECT FROM events e FULL JOIN canonical_before_rollback c USING (id)
    WHERE e.id IS NULL OR c.id IS NULL OR e.sequence <> c.sequence OR e.payload <> c.payload OR e.payload_packed
  ) THEN RAISE EXCEPTION 'rollback changed legacy reads or a post-cutover event'; END IF;
END $$;

BEGIN;
\ir ../neon/025-enable-attendance-packing.sql
COMMIT;
DO $$ BEGIN
  IF EXISTS (
    SELECT FROM events e FULL JOIN canonical_before_rollback c USING (id)
    WHERE e.id IS NULL OR c.id IS NULL OR e.sequence <> c.sequence
      OR wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) <> c.payload
      OR e.payload_packed IS DISTINCT FROM wartaq_attendance_packable(c.payload, e.student_id, e.enrollment_id)
  ) THEN RAISE EXCEPTION 'replay after rollback changed the canonical ledger or failed to repack'; END IF;
END $$;
