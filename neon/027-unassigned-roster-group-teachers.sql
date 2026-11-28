ALTER TABLE groups ALTER COLUMN teacher_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION sync_student_group() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.teacher_id IS DISTINCT FROM OLD.teacher_id THEN
    IF NEW.teacher_id IS NULL THEN
      PERFORM 1 FROM groups WHERE id=NEW.group_id AND teacher_id IS NULL FOR SHARE;
      IF NOT FOUND THEN NEW.group_id := NULL; END IF;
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
