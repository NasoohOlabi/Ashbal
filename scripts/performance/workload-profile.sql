-- Run on an authorized private clone or synthetic database. Returns aggregate shape only.
BEGIN TRANSACTION READ ONLY;

SELECT jsonb_build_object(
  'students', (SELECT count(*) FROM students),
  'inactive_students', (SELECT count(*) FROM students WHERE NOT active),
  'unassigned_students', (SELECT count(*) FROM students WHERE teacher_id IS NULL),
  'teachers', (SELECT count(*) FROM teachers),
  'courses', (SELECT count(*) FROM courses),
  'open_courses', (SELECT count(*) FROM courses WHERE open),
  'groups', (SELECT count(*) FROM groups),
  'enrollments', (SELECT count(*) FROM course_enrollments),
  'active_enrollments', (SELECT count(*) FROM course_enrollments WHERE active),
  'roles', (SELECT jsonb_object_agg(role, n) FROM (SELECT role, count(*) AS n FROM app_accounts GROUP BY role) counts),
  'events', (SELECT count(*) FROM events),
  'event_kinds', (
    SELECT jsonb_object_agg(kind, n) FROM (
      SELECT payload->>'kind' AS kind, count(*) AS n FROM events WHERE payload ? 'kind' GROUP BY 1
    ) counts
  ),
  'students_per_course', (
    SELECT jsonb_build_object('median', percentile_disc(0.5) WITHIN GROUP (ORDER BY n),
                              'p95', percentile_disc(0.95) WITHIN GROUP (ORDER BY n))
    FROM (SELECT count(*) AS n FROM course_enrollments WHERE active GROUP BY course_id) counts
  )
) AS workload_profile;

COMMIT;
