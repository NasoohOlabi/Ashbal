-- The thread row is the serialization point for sends and staff decisions.
CREATE TABLE IF NOT EXISTS public.contact_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester uuid NOT NULL,
  student_id uuid NOT NULL,
  guardian_revision uuid,
  UNIQUE NULLS NOT DISTINCT (requester, student_id, guardian_revision)
);

-- Staff authors and decision evidence stay private. Family history explicitly
-- projects only message IDs, sides, bodies and timestamps.
CREATE TABLE IF NOT EXISTS public.contact_messages (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  thread_id uuid NOT NULL REFERENCES public.contact_threads,
  author uuid NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  course_id uuid,
  reply_to uuid UNIQUE REFERENCES public.contact_messages,
  operation_id uuid UNIQUE,
  decision jsonb,
  CHECK ((reply_to IS NULL) = (operation_id IS NULL)),
  CHECK ((reply_to IS NULL) = (decision IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS contact_messages_history
  ON public.contact_messages (thread_id, sequence);

-- Resolve the relationship on every use, including push dispatch. A new
-- guardian invitation never restores conversations from an earlier grant.
CREATE OR REPLACE VIEW public.contact_families AS
  SELECT a.subject AS requester, u.student_id, NULL::uuid AS guardian_revision
  FROM public.ashbal_direct_message_accounts() a
  JOIN public.app_accounts u ON u.auth_user_id = a.subject::text
  WHERE a.role = 'student' AND a.setup_complete
  UNION ALL
  SELECT g.user_id, g.id, a.revision
  FROM public.guardian_students g JOIN public.guardian_access a USING (user_id);

CREATE OR REPLACE VIEW public.contact_scope AS
SELECT t.*, s.name AS student_name, scope.course_id, scope.course_name,
  CASE WHEN scope.enrollments = 0 THEN coalesce(r.teacher_id, s.teacher_id)
       WHEN scope.teachers = 1 AND scope.assigned THEN scope.teacher_id END AS assigned_teacher,
  CASE WHEN scope.enrollments = 0 THEN coalesce(r.name, s.group_name)
       ELSE scope.group_name END AS group_name
FROM public.contact_threads t
JOIN public.contact_families f ON f.requester=t.requester AND f.student_id=t.student_id
  AND f.guardian_revision IS NOT DISTINCT FROM t.guardian_revision
JOIN public.students s ON s.id=t.student_id
LEFT JOIN public.groups r ON r.id=s.group_id
CROSS JOIN LATERAL (
  SELECT count(*) AS enrollments,
    CASE WHEN count(*)=1 THEN min(c.id::text)::uuid END AS course_id,
    CASE WHEN count(*)=1 THEN min(c.name) END AS course_name,
    CASE WHEN count(*)=1 THEN coalesce(min(g.name), r.name, s.group_name) END AS group_name,
    count(DISTINCT teacher.id) AS teachers,
    bool_and(teacher.id IS NOT NULL AND
      (e.teacher_id IS NULL OR g.teacher_id IS NULL OR e.teacher_id=g.teacher_id)) AS assigned,
    min(teacher.id::text)::uuid AS teacher_id
  FROM public.course_enrollments e JOIN public.courses c ON c.id=e.course_id
  LEFT JOIN public.groups g ON g.id=e.group_id
  CROSS JOIN LATERAL (SELECT coalesce(e.teacher_id,g.teacher_id,r.teacher_id,s.teacher_id) AS id) teacher
  WHERE e.student_id=t.student_id AND e.active AND c.open AND c.visible_to_parents
) scope;

CREATE OR REPLACE VIEW public.contact_reviewers AS
SELECT t.id,t.requester,t.student_id,t.guardian_revision,t.student_name,t.course_id,
  t.course_name,t.assigned_teacher,a.subject AS reviewer,a.role AS reviewer_role,
  t.group_name,teacher.name AS teacher_name,a.name AS reviewer_name
FROM public.contact_scope t JOIN public.ashbal_direct_message_accounts() a
  ON a.setup_complete AND a.subject<>t.requester AND
    (a.role='administrator' OR (a.role='teacher' AND a.teacher_id=t.assigned_teacher))
LEFT JOIN public.teachers teacher ON teacher.id=t.assigned_teacher;

-- Only show reviewers messages in the child's current, family-visible courses.
CREATE OR REPLACE VIEW public.contact_current_messages AS
SELECT m.* FROM public.contact_messages m JOIN public.contact_threads t ON t.id=m.thread_id
WHERE m.course_id IS NULL OR EXISTS (
  SELECT FROM public.course_enrollments e JOIN public.courses c ON c.id=e.course_id
  WHERE e.course_id=m.course_id AND e.student_id=t.student_id AND e.active AND c.open AND c.visible_to_parents
);

ALTER TABLE public.direct_message_push_subscriptions
  ADD COLUMN IF NOT EXISTS pending_contact_id uuid REFERENCES public.contact_messages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS contact_attempt_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX IF NOT EXISTS contact_push_pending
  ON public.direct_message_push_subscriptions (contact_attempt_at) WHERE pending_contact_id IS NOT NULL;

REVOKE ALL ON public.contact_threads, public.contact_messages, public.contact_families,
  public.contact_scope, public.contact_reviewers, public.contact_current_messages FROM PUBLIC;
DO $$ DECLARE role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
    EXECUTE format('REVOKE ALL ON public.contact_threads, public.contact_messages, public.contact_families,
      public.contact_scope, public.contact_reviewers, public.contact_current_messages FROM %I', role_name);
  END LOOP;
END $$;
