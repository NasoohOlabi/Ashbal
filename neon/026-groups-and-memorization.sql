CREATE TABLE IF NOT EXISTS groups (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  teacher_id uuid NOT NULL REFERENCES teachers(id)
);
ALTER TABLE students ADD COLUMN IF NOT EXISTS group_id uuid REFERENCES groups(id);
CREATE INDEX IF NOT EXISTS groups_teacher_idx ON groups(teacher_id);
CREATE INDEX IF NOT EXISTS students_group_idx ON students(group_id);
DO $$ BEGIN
  -- This bootstrap predates course ownership and must not run on migration replay.
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='groups' AND column_name='course_id') THEN
    INSERT INTO groups (id, name, teacher_id)
    SELECT gen_random_uuid(), t.name, t.id FROM teachers t
    WHERE EXISTS (SELECT 1 FROM students s WHERE s.teacher_id=t.id)
      AND NOT EXISTS (SELECT 1 FROM groups g WHERE g.teacher_id=t.id);
    UPDATE students s SET group_id=(SELECT g.id FROM groups g WHERE g.teacher_id=s.teacher_id ORDER BY g.id LIMIT 1)
    WHERE s.teacher_id IS NOT NULL AND s.group_id IS NULL;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION sync_student_group() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id THEN
    IF NEW.teacher_id IS NULL THEN NEW.group_id := NULL;
    ELSE
      PERFORM 1 FROM groups WHERE id=NEW.group_id AND teacher_id=NEW.teacher_id FOR SHARE;
      IF NOT FOUND THEN
        SELECT id INTO NEW.group_id FROM groups WHERE teacher_id=NEW.teacher_id ORDER BY id LIMIT 1 FOR SHARE;
        IF NEW.group_id IS NULL THEN
          PERFORM pg_advisory_xact_lock(hashtextextended(NEW.teacher_id::text, 26));
          SELECT id INTO NEW.group_id FROM groups WHERE teacher_id=NEW.teacher_id ORDER BY id LIMIT 1 FOR SHARE;
          IF NEW.group_id IS NULL THEN
            INSERT INTO groups(id, name, teacher_id) SELECT gen_random_uuid(), name, id FROM teachers WHERE id=NEW.teacher_id RETURNING id INTO NEW.group_id;
          END IF;
        END IF;
      END IF;
    END IF;
  ELSIF NEW.group_id IS DISTINCT FROM OLD.group_id THEN
    SELECT teacher_id INTO NEW.teacher_id FROM groups WHERE id=NEW.group_id FOR SHARE;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER sync_student_group BEFORE INSERT OR UPDATE OF teacher_id, group_id ON students FOR EACH ROW EXECUTE FUNCTION sync_student_group();
CREATE OR REPLACE FUNCTION sync_group_teacher() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.teacher_id IS DISTINCT FROM OLD.teacher_id THEN
    UPDATE students SET teacher_id=NEW.teacher_id WHERE group_id=NEW.id;
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER sync_group_teacher AFTER UPDATE OF teacher_id ON groups FOR EACH ROW EXECUTE FUNCTION sync_group_teacher();
CREATE OR REPLACE TRIGGER notify_workspace_changed AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON groups FOR EACH STATEMENT EXECUTE FUNCTION public.notify_workspace_changed();
REVOKE ALL ON TABLE groups FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN REVOKE ALL ON groups FROM anon; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN REVOKE ALL ON groups FROM authenticated; END IF;
END $$;
