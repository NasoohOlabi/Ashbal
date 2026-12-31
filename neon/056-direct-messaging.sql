CREATE TABLE IF NOT EXISTS public.direct_messages (
  id uuid PRIMARY KEY,
  sequence bigint GENERATED ALWAYS AS IDENTITY,
  staff_subject uuid NOT NULL,
  peer_subject uuid NOT NULL,
  peer_is_student boolean NOT NULL,
  author_subject uuid NOT NULL,
  sender_name text NOT NULL,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (staff_subject <> peer_subject),
  CHECK (peer_is_student OR staff_subject < peer_subject),
  CHECK (author_subject IN (staff_subject, peer_subject))
);

CREATE UNIQUE INDEX IF NOT EXISTS direct_messages_room_sequence_idx
  ON public.direct_messages (staff_subject, peer_subject, peer_is_student, sequence);

-- Only currently eligible identities can appear in the directory or a room.
CREATE OR REPLACE FUNCTION public.ashbal_direct_message_accounts()
RETURNS TABLE (
  subject uuid, role text, name text, teacher_id uuid, assigned_teacher_id uuid, setup_complete boolean
)
LANGUAGE sql STABLE
AS $$
  SELECT u.id, a.role,
    CASE WHEN a.role = 'student' THEN s.name ELSE t.name END,
    t.id, s.teacher_id, NOT a.invitation_requires_setup
  FROM public.app_accounts a
  JOIN neon_auth."user" u ON u.id = CASE
    WHEN pg_input_is_valid(a.auth_user_id, 'uuid') THEN a.auth_user_id::uuid END
    AND u.id::text = a.auth_user_id
  LEFT JOIN public.students s ON s.id = a.student_id
  LEFT JOIN public.teachers t ON t.id = a.teacher_id
  WHERE a.active AND (a.expires_at IS NULL OR a.expires_at > statement_timestamp())
    AND (a.role = 'teacher' OR NOT a.invitation_requires_setup)
    AND (
      (a.role = 'student' AND s.active AND s.deleted_at IS NULL) OR
      (a.role IN ('teacher', 'administrator') AND t.active AND t.archived_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at > statement_timestamp())
        AND (a.role = 'teacher' OR t.access_mode = 'read_write'))
    );
$$;

CREATE OR REPLACE FUNCTION public.ashbal_direct_message_peers(subject uuid, target_peer uuid DEFAULT NULL)
RETURNS TABLE (
  peer_id uuid, peer_name text, peer_role text, staff_subject uuid, peer_subject uuid, peer_is_student boolean
)
LANGUAGE sql STABLE
AS $$
  -- Keep staff and student conversations distinct even when an account changes role.
  SELECT peer.subject, peer.name, peer.role,
    CASE
      WHEN actor.role = 'student' THEN peer.subject
      WHEN peer.role = 'student' THEN actor.subject
      ELSE LEAST(actor.subject, peer.subject)
    END,
    CASE
      WHEN actor.role = 'student' THEN actor.subject
      WHEN peer.role = 'student' THEN peer.subject
      ELSE GREATEST(actor.subject, peer.subject)
    END,
    'student' IN (actor.role, peer.role)
  FROM public.ashbal_direct_message_accounts() actor
  JOIN public.ashbal_direct_message_accounts() peer ON peer.subject <> actor.subject AND (
    (actor.role = 'student' AND (peer.role = 'administrator' OR
      (peer.role = 'teacher' AND peer.setup_complete AND peer.teacher_id = actor.assigned_teacher_id))) OR
    (peer.role = 'student' AND (actor.role = 'administrator' OR
      (actor.role = 'teacher' AND actor.setup_complete AND actor.teacher_id = peer.assigned_teacher_id))) OR
    (actor.role = 'teacher' AND peer.role IN ('teacher', 'administrator')) OR
    (actor.role = 'administrator' AND peer.role = 'teacher')
  )
  WHERE actor.subject = $1 AND ($2 IS NULL OR peer.subject = $2);
$$;

REVOKE ALL ON TABLE public.direct_messages FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ashbal_direct_message_accounts(),
  public.ashbal_direct_message_peers(uuid, uuid) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.direct_messages FROM anon;
    REVOKE ALL ON FUNCTION public.ashbal_direct_message_accounts(),
      public.ashbal_direct_message_peers(uuid, uuid) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.direct_messages FROM authenticated;
    REVOKE ALL ON FUNCTION public.ashbal_direct_message_accounts(),
      public.ashbal_direct_message_peers(uuid, uuid) FROM authenticated;
  END IF;
END $$;
