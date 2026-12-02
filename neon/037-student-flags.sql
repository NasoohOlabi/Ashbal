CREATE TABLE IF NOT EXISTS public.student_flags (
  flag text NOT NULL COLLATE "C",
  student_id uuid NOT NULL REFERENCES public.students (id) ON DELETE CASCADE,
  PRIMARY KEY (flag, student_id)
);

CREATE INDEX IF NOT EXISTS student_flags_student_idx ON public.student_flags (student_id);

REVOKE ALL ON TABLE public.student_flags FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.student_flags FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.student_flags FROM authenticated;
  END IF;
END $$;
