CREATE UNIQUE INDEX IF NOT EXISTS groups_course_id_id_key ON public.groups (course_id, id);

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute WHERE attrelid = 'public.course_enrollments'::regclass
      AND attname = 'group_id' AND NOT attisdropped
  ) THEN
    ALTER TABLE public.course_enrollments
      ADD COLUMN group_id uuid,
      ADD CONSTRAINT course_enrollments_group_course_fk
        FOREIGN KEY (course_id, group_id) REFERENCES public.groups (course_id, id)
        ON DELETE SET NULL (group_id);

    -- Copy matching roster assignments once. Replaying migrations must preserve explicit clears.
    UPDATE public.course_enrollments e SET group_id = g.id
    FROM public.students s JOIN public.groups g ON g.id = s.group_id
    WHERE e.student_id = s.id AND e.course_id = g.course_id;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS course_enrollments_group_idx
  ON public.course_enrollments (course_id, group_id) WHERE group_id IS NOT NULL;
