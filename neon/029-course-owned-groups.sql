ALTER TABLE groups ADD COLUMN IF NOT EXISTS course_id uuid REFERENCES courses(id);
INSERT INTO courses(id, name, open)
SELECT 'f496b5a5-6fd8-4c21-8c1b-7301e27b6f80', 'Imported roster', false
WHERE EXISTS (SELECT 1 FROM groups WHERE course_id IS NULL)
ON CONFLICT (id) DO NOTHING;
UPDATE groups SET course_id='f496b5a5-6fd8-4c21-8c1b-7301e27b6f80' WHERE course_id IS NULL;
ALTER TABLE groups ALTER COLUMN course_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS groups_course_idx ON groups(course_id);

CREATE OR REPLACE FUNCTION sync_student_group() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id THEN
    IF NEW.teacher_id IS NULL THEN
      PERFORM 1 FROM groups WHERE id=NEW.group_id AND teacher_id IS NULL FOR SHARE;
      IF NOT FOUND THEN NEW.group_id := NULL; END IF;
    ELSE
      PERFORM 1 FROM groups WHERE id=NEW.group_id AND teacher_id=NEW.teacher_id FOR SHARE;
      IF NOT FOUND THEN
        SELECT id INTO NEW.group_id FROM groups WHERE teacher_id=NEW.teacher_id AND course_id='f496b5a5-6fd8-4c21-8c1b-7301e27b6f80' ORDER BY id LIMIT 1 FOR SHARE;
        IF NEW.group_id IS NULL THEN
          PERFORM pg_advisory_xact_lock(hashtextextended(NEW.teacher_id::text, 26));
          SELECT id INTO NEW.group_id FROM groups WHERE teacher_id=NEW.teacher_id AND course_id='f496b5a5-6fd8-4c21-8c1b-7301e27b6f80' ORDER BY id LIMIT 1 FOR SHARE;
          IF NEW.group_id IS NULL THEN
            INSERT INTO courses(id,name,open) VALUES ('f496b5a5-6fd8-4c21-8c1b-7301e27b6f80','Imported roster',false) ON CONFLICT (id) DO NOTHING;
            INSERT INTO groups(id,name,teacher_id,course_id) SELECT gen_random_uuid(),name,id,'f496b5a5-6fd8-4c21-8c1b-7301e27b6f80' FROM teachers WHERE id=NEW.teacher_id RETURNING id INTO NEW.group_id;
          END IF;
        END IF;
      END IF;
    END IF;
  ELSIF NEW.group_id IS DISTINCT FROM OLD.group_id THEN
    SELECT teacher_id INTO NEW.teacher_id FROM groups WHERE id=NEW.group_id FOR SHARE;
  END IF;
  RETURN NEW;
END $$;
