-- Keep the existing primary column as the authentication and messaging identity.
ALTER TABLE students ADD COLUMN IF NOT EXISTS unspecified_phone text;

CREATE OR REPLACE FUNCTION ashbal_phone_equal(a text, b text) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
 SELECT CASE WHEN nullif(btrim(a), '') IS NULL OR nullif(btrim(b), '') IS NULL THEN false
 ELSE coalesce(ashbal_normalize_roster_phone(a) = ashbal_normalize_roster_phone(b), btrim(a) = btrim(b)) END
$$;

CREATE OR REPLACE FUNCTION ashbal_choose_primary_phone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'UPDATE' AND NEW.whatsapp IS NOT DISTINCT FROM OLD.whatsapp
   AND NOT (ashbal_phone_equal(NEW.whatsapp, NEW.personal_phone) OR ashbal_phone_equal(NEW.whatsapp, NEW.mother_phone)
     OR ashbal_phone_equal(NEW.whatsapp, NEW.father_phone) OR ashbal_phone_equal(NEW.whatsapp, NEW.other_phone)
     OR ashbal_phone_equal(NEW.whatsapp, NEW.unspecified_phone)) THEN
   -- Existing clients may update the selected contact without writing WhatsApp.
   IF ashbal_phone_equal(OLD.whatsapp, OLD.personal_phone) AND NEW.personal_phone IS DISTINCT FROM OLD.personal_phone THEN
     NEW.whatsapp := NEW.personal_phone;
   ELSIF ashbal_phone_equal(OLD.whatsapp, OLD.mother_phone) AND NEW.mother_phone IS DISTINCT FROM OLD.mother_phone THEN
     NEW.whatsapp := NEW.mother_phone;
   ELSIF ashbal_phone_equal(OLD.whatsapp, OLD.father_phone) AND NEW.father_phone IS DISTINCT FROM OLD.father_phone THEN
     NEW.whatsapp := NEW.father_phone;
   ELSIF ashbal_phone_equal(OLD.whatsapp, OLD.other_phone) AND NEW.other_phone IS DISTINCT FROM OLD.other_phone THEN
     NEW.whatsapp := NEW.other_phone;
   ELSIF ashbal_phone_equal(OLD.whatsapp, OLD.unspecified_phone) AND NEW.unspecified_phone IS DISTINCT FROM OLD.unspecified_phone THEN
     NEW.whatsapp := NEW.unspecified_phone;
   END IF;
 END IF;
 IF nullif(btrim(NEW.whatsapp), '') IS NULL THEN
   NEW.whatsapp := coalesce(nullif(btrim(NEW.personal_phone), ''), nullif(btrim(NEW.mother_phone), ''),
     nullif(btrim(NEW.father_phone), ''), nullif(btrim(NEW.other_phone), ''), nullif(btrim(NEW.unspecified_phone), ''));
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER ashbal_choose_primary_phone BEFORE INSERT OR UPDATE OF whatsapp, personal_phone, father_phone, mother_phone, other_phone, unspecified_phone ON students
FOR EACH ROW EXECUTE FUNCTION ashbal_choose_primary_phone();

-- A BEFORE trigger may modify whatsapp when another column is named by UPDATE.
CREATE OR REPLACE TRIGGER ashbal_lock_roster_sign_in
BEFORE INSERT OR UPDATE OF whatsapp, personal_phone, father_phone, mother_phone, other_phone, unspecified_phone OR DELETE ON students FOR EACH STATEMENT EXECUTE FUNCTION ashbal_lock_roster_sign_in();
CREATE OR REPLACE TRIGGER ashbal_roster_profile_phone_changed
AFTER INSERT OR UPDATE OF whatsapp, personal_phone, father_phone, mother_phone, other_phone, unspecified_phone OR DELETE ON students FOR EACH ROW EXECUTE FUNCTION ashbal_roster_profile_phone_changed();
CREATE OR REPLACE TRIGGER guardian_student_changed
AFTER UPDATE OF whatsapp, personal_phone, father_phone, mother_phone, other_phone, unspecified_phone, active, deleted_at OR DELETE ON students FOR EACH ROW EXECUTE FUNCTION ashbal_guardian_contact_changed();

CREATE OR REPLACE VIEW wa_destinations AS
SELECT DISTINCT s.id AS student, v.field, ashbal_normalize_roster_phone(v.phone) AS phone
FROM students s CROSS JOIN LATERAL (VALUES
 ('primary',s.whatsapp),('father',s.father_phone),('mother',s.mother_phone),
 ('personal',s.personal_phone),('other',s.other_phone),('unspecified',s.unspecified_phone)) v(field,phone)
WHERE s.active AND s.deleted_at IS NULL AND ashbal_normalize_roster_phone(v.phone) IS NOT NULL
 AND (v.field = 'primary' OR NOT ashbal_phone_equal(v.phone,s.whatsapp));

CREATE OR REPLACE FUNCTION wa_forget_contact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.whatsapp, OLD.personal_phone, OLD.father_phone, OLD.mother_phone, OLD.other_phone,
     OLD.other_phone_label, OLD.unspecified_phone, OLD.active, OLD.deleted_at) IS DISTINCT FROM
    (NEW.whatsapp, NEW.personal_phone, NEW.father_phone, NEW.mother_phone, NEW.other_phone,
     NEW.other_phone_label, NEW.unspecified_phone, NEW.active, NEW.deleted_at) THEN
   DELETE FROM wa_permission WHERE student=NEW.id;
 END IF;
 RETURN NEW;
END $$;

-- Trigger-based updates retain the existing sign-in collision and revocation rules.
UPDATE students SET whatsapp = whatsapp WHERE nullif(btrim(whatsapp), '') IS NULL
 AND coalesce(nullif(btrim(personal_phone),''), nullif(btrim(mother_phone),''),
              nullif(btrim(father_phone),''), nullif(btrim(other_phone),''), nullif(btrim(unspecified_phone),'')) IS NOT NULL;
