-- A guardian is a distinct browser identity, never a roster account.
CREATE TABLE IF NOT EXISTS guardian_access (
  user_id uuid PRIMARY KEY REFERENCES neon_auth."user"(id) ON DELETE CASCADE,
  phone text UNIQUE,
  student_ids uuid[] NOT NULL,
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  contact text,
  CHECK ((phone IS NULL AND cardinality(student_ids) = 0)
      OR (phone IS NOT NULL AND cardinality(student_ids) >= 2))
);
REVOKE ALL ON guardian_access FROM PUBLIC;

CREATE OR REPLACE VIEW guardian_students AS
SELECT g.user_id, g.phone, s.id, s.name, s.group_name
FROM guardian_access g JOIN students s ON s.id = ANY(g.student_ids)
JOIN app_accounts a ON a.student_id = s.id AND a.role = 'student'
WHERE s.active AND s.deleted_at IS NULL AND a.active
  AND (a.expires_at IS NULL OR a.expires_at > now())
  AND ashbal_normalize_roster_phone(s.whatsapp) = g.phone
  AND NOT EXISTS (SELECT 1 FROM app_accounts owner
                  WHERE owner.verified_phone = g.phone OR owner.auth_user_id = g.user_id::text);
REVOKE ALL ON guardian_students FROM PUBLIC;

-- An edited phone must never resurrect approval, even when changed back.
CREATE OR REPLACE FUNCTION ashbal_guardian_contact_changed() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  target uuid;
BEGIN
  IF TG_TABLE_NAME = 'students' THEN
    IF TG_OP = 'UPDATE' AND NEW.active AND NEW.deleted_at IS NULL
       AND ashbal_normalize_roster_phone(OLD.whatsapp) IS NOT DISTINCT FROM ashbal_normalize_roster_phone(NEW.whatsapp)
       THEN RETURN NULL; END IF;
    UPDATE guardian_access SET student_ids = array_remove(student_ids, OLD.id), revision = gen_random_uuid()
      WHERE OLD.id = ANY(student_ids) AND cardinality(student_ids) > 2;
    SELECT user_id INTO target FROM guardian_access WHERE OLD.id = ANY(student_ids);
  ELSE
    IF EXISTS (SELECT 1 FROM guardian_access WHERE user_id::text = NEW.auth_user_id) THEN
      RAISE EXCEPTION 'Guardian identities cannot receive roster roles' USING ERRCODE = '23505';
    END IF;
    SELECT user_id INTO target FROM guardian_access WHERE phone = NEW.verified_phone;
  END IF;
  IF target IS NOT NULL THEN
    UPDATE guardian_access SET student_ids = '{}', phone = NULL, contact = NULL, revision = gen_random_uuid()
      WHERE user_id = target;
    PERFORM ashbal_revoke_roster_phone_access(target::text);
  END IF;
  RETURN NULL;
END $$;
CREATE OR REPLACE TRIGGER guardian_student_changed
AFTER UPDATE OF whatsapp, active, deleted_at OR DELETE ON students
FOR EACH ROW EXECUTE FUNCTION ashbal_guardian_contact_changed();
CREATE OR REPLACE TRIGGER guardian_login_changed
AFTER INSERT OR UPDATE OF auth_user_id, verified_phone ON app_accounts
FOR EACH ROW EXECUTE FUNCTION ashbal_guardian_contact_changed();

CREATE OR REPLACE TRIGGER guardian_notify_changed
AFTER INSERT OR UPDATE OF student_ids, phone OR DELETE ON guardian_access
FOR EACH ROW EXECUTE FUNCTION public.notify_workspace_changed();
