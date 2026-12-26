-- Roster numbers are contacts, never an implicit grant to message someone.
CREATE OR REPLACE VIEW public.wa_destinations AS
SELECT DISTINCT s.id AS student, v.field, ashbal_normalize_roster_phone(v.phone) AS phone
FROM students s CROSS JOIN LATERAL (VALUES
 ('primary',s.whatsapp),('father',s.father_phone),('mother',s.mother_phone),
 ('personal',s.personal_phone),('other',s.other_phone)) v(field,phone)
WHERE s.active AND s.deleted_at IS NULL AND ashbal_normalize_roster_phone(v.phone) IS NOT NULL;

CREATE TABLE IF NOT EXISTS wa_permission (
 student uuid REFERENCES students ON DELETE CASCADE,
 field text,
 phone text NOT NULL,
 purposes text[] NOT NULL,
 language text NOT NULL CHECK(language IN ('ar','en')),
 source text NOT NULL,
 verifier uuid NOT NULL,
 verified_at timestamptz NOT NULL DEFAULT now(),
 revision uuid NOT NULL DEFAULT gen_random_uuid(),
 PRIMARY KEY(student, field)
);
CREATE TABLE IF NOT EXISTS wa_suppression (
 phone text PRIMARY KEY, actor uuid NOT NULL, blocked_at timestamptz NOT NULL DEFAULT now()
);

-- Changing a contact and changing it back must not resurrect old permission.
CREATE OR REPLACE FUNCTION wa_forget_contact() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (OLD.whatsapp, OLD.personal_phone, OLD.father_phone, OLD.mother_phone, OLD.other_phone,
     OLD.other_phone_label, OLD.active, OLD.deleted_at) IS DISTINCT FROM
    (NEW.whatsapp, NEW.personal_phone, NEW.father_phone, NEW.mother_phone, NEW.other_phone,
     NEW.other_phone_label, NEW.active, NEW.deleted_at) THEN
   DELETE FROM wa_permission WHERE student=NEW.id;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS wa_forget_contact ON students;
CREATE TRIGGER wa_forget_contact AFTER UPDATE ON students FOR EACH ROW EXECUTE FUNCTION wa_forget_contact();

-- The most recent action is the current state. Never persist manual message text or invitation links.
CREATE TABLE IF NOT EXISTS wa_activity (
 id uuid PRIMARY KEY, seq bigint GENERATED ALWAYS AS IDENTITY,
 course uuid NOT NULL, student uuid NOT NULL, topic text NOT NULL,
 action text NOT NULL, actor uuid NOT NULL, field text NOT NULL,
 at timestamptz NOT NULL DEFAULT clock_timestamp(), due date,
 fingerprint bytea NOT NULL
);
CREATE INDEX IF NOT EXISTS wa_task_history ON wa_activity(course,student,topic,seq DESC);
CREATE INDEX IF NOT EXISTS wa_destination_lookup ON wa_permission(phone);
REVOKE ALL ON wa_activity,wa_suppression,wa_permission,wa_destinations FROM PUBLIC;
