ALTER TABLE public.app_accounts ADD COLUMN IF NOT EXISTS roster_sign_in_phone text;

-- Match the Rust roster normalizer, including its legacy bare country-code format.
CREATE OR REPLACE FUNCTION public.ashbal_normalize_roster_phone(value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  WITH trimmed AS (
    SELECT btrim(value, U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') AS value
  ), compact AS (
    SELECT translate(value, ' ()-', '') AS original,
           translate(value, U&'\0660\0661\0662\0663\0664\0665\0666\0667\0668\0669\06F0\06F1\06F2\06F3\06F4\06F5\06F6\06F7\06F8\06F9 ()-',
                            '01234567890123456789') AS digits
    FROM trimmed WHERE char_length(value) <= 40
  ), canonical AS (
    SELECT CASE WHEN starts_with(digits, '00') THEN '+' || substr(digits, 3)
                WHEN digits COLLATE "C" ~ '^09[0-9]{8}$' THEN '+963' || substr(digits, 2)
                WHEN original COLLATE "C" ~ '^[1-9][0-9]{10,14}$' THEN '+' || digits
                ELSE digits END AS phone
    FROM compact
  )
  SELECT phone FROM canonical WHERE phone COLLATE "C" ~ '^[+][1-9][0-9]{6,14}$'
$$;

CREATE OR REPLACE VIEW public.ashbal_roster_sign_in_contacts AS
SELECT 'student'::text AS role, id, public.ashbal_normalize_roster_phone(whatsapp) AS phone
FROM public.students
UNION ALL
SELECT 'teacher'::text, id, public.ashbal_normalize_roster_phone(phone)
FROM public.teachers WHERE id <> 'f496b5a5-6fd8-4c21-8c1b-7301e27b6f79';

CREATE OR REPLACE FUNCTION public.ashbal_revoke_roster_phone_access(subject text)
RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM neon_auth.session WHERE "userId"::text = subject;
  DELETE FROM neon_auth.verification
  WHERE (starts_with(identifier, 'wartaq:invitation-link:') AND value = subject)
     OR (starts_with(identifier, 'wartaq:telegram:') AND right(identifier, length(subject) + 1) = ':' || subject);
END $$;

CREATE OR REPLACE FUNCTION public.ashbal_refresh_roster_sign_in(phones text[] DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE revoked text;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ashbal:roster-sign-in', 0));
  FOR revoked IN
    WITH contacts AS (
      SELECT role, id, phone, count(*) OVER (PARTITION BY phone) AS matches
      FROM public.ashbal_roster_sign_in_contacts
      WHERE phones IS NULL OR phone = ANY(phones)
    ), desired AS (
      SELECT a.auth_user_id, a.roster_sign_in_phone AS previous,
             CASE WHEN a.active AND c.matches = 1 AND NOT EXISTS (
                    SELECT 1 FROM public.app_accounts owner
                    WHERE owner.verified_phone = c.phone AND owner.auth_user_id <> a.auth_user_id
                  ) THEN c.phone END AS phone
      FROM contacts c JOIN public.app_accounts a ON a.role = c.role
        AND CASE a.role WHEN 'student' THEN a.student_id ELSE a.teacher_id END = c.id
      WHERE a.verified_phone IS NULL OR a.verified_phone = a.roster_sign_in_phone
    )
    UPDATE public.app_accounts a SET verified_phone = d.phone, roster_sign_in_phone = d.phone
    FROM desired d WHERE a.auth_user_id = d.auth_user_id
      AND a.verified_phone IS DISTINCT FROM d.phone
    RETURNING CASE WHEN d.previous IS NOT NULL THEN a.auth_user_id END
  LOOP
    IF revoked IS NOT NULL THEN PERFORM public.ashbal_revoke_roster_phone_access(revoked); END IF;
  END LOOP;
END $$;

-- Serialize profile and account writes before they can compete for the same phone.
-- READ COMMITTED refreshes the lookup snapshot after acquiring this lock.
CREATE OR REPLACE FUNCTION public.ashbal_lock_roster_sign_in()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended('ashbal:roster-sign-in', 0));
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.ashbal_roster_profile_phone_changed()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  profile_role text;
  previous_phone text;
  current_phone text;
  contact_changed boolean := false;
  displaced_phone text;
  revoked text;
BEGIN
  IF TG_TABLE_NAME = 'students' THEN
    profile_role := 'student';
    IF TG_OP <> 'INSERT' THEN previous_phone := public.ashbal_normalize_roster_phone(OLD.whatsapp); END IF;
    IF TG_OP <> 'DELETE' THEN current_phone := public.ashbal_normalize_roster_phone(NEW.whatsapp); END IF;
    IF TG_OP = 'UPDATE' THEN contact_changed := OLD.whatsapp IS DISTINCT FROM NEW.whatsapp; END IF;
  ELSE
    profile_role := 'teacher';
    IF TG_OP <> 'INSERT' THEN previous_phone := public.ashbal_normalize_roster_phone(OLD.phone); END IF;
    IF TG_OP <> 'DELETE' THEN current_phone := public.ashbal_normalize_roster_phone(NEW.phone); END IF;
    IF TG_OP = 'UPDATE' THEN contact_changed := OLD.phone IS DISTINCT FROM NEW.phone; END IF;
  END IF;
  IF previous_phone IS NOT DISTINCT FROM current_phone
    AND (current_phone IS NOT NULL OR NOT contact_changed) THEN RETURN NULL; END IF;

  IF TG_OP = 'UPDATE' THEN
    SELECT a.verified_phone INTO displaced_phone FROM public.app_accounts a
    WHERE a.role = profile_role
      AND CASE profile_role WHEN 'student' THEN a.student_id ELSE a.teacher_id END = NEW.id;
    UPDATE public.app_accounts a SET verified_phone = NULL, roster_sign_in_phone = NULL
    WHERE a.role = profile_role AND a.verified_phone IS NOT NULL
      AND CASE profile_role WHEN 'student' THEN a.student_id ELSE a.teacher_id END = NEW.id
    RETURNING a.auth_user_id INTO revoked;
    IF revoked IS NOT NULL THEN PERFORM public.ashbal_revoke_roster_phone_access(revoked); END IF;
  END IF;

  PERFORM public.ashbal_refresh_roster_sign_in(ARRAY[previous_phone, current_phone, displaced_phone]);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.ashbal_roster_account_phone_before_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.roster_sign_in_phone IS NOT NULL AND
     (NEW.role IS DISTINCT FROM OLD.role OR
      (NEW.role = 'student' AND NEW.student_id IS DISTINCT FROM OLD.student_id) OR
      (NEW.role = 'teacher' AND NEW.teacher_id IS DISTINCT FROM OLD.teacher_id)) THEN
    IF NEW.verified_phone IS NOT DISTINCT FROM OLD.verified_phone THEN NEW.verified_phone := NULL; END IF;
    NEW.roster_sign_in_phone := NULL;
  ELSIF NEW.verified_phone IS DISTINCT FROM OLD.verified_phone
    AND NEW.roster_sign_in_phone IS NOT DISTINCT FROM OLD.roster_sign_in_phone THEN
    -- Existing administrator workflows can still explicitly verify a different number.
    NEW.roster_sign_in_phone := NULL;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION public.ashbal_roster_account_phone_changed()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  previous_phone text;
  current_phone text;
  contact text;
BEGIN
  IF TG_OP <> 'INSERT' THEN previous_phone := OLD.verified_phone; END IF;
  IF TG_OP <> 'DELETE' THEN
    current_phone := NEW.verified_phone;
    SELECT c.phone INTO contact FROM public.ashbal_roster_sign_in_contacts c
    WHERE c.role = NEW.role AND c.id = CASE c.role WHEN 'student' THEN NEW.student_id ELSE NEW.teacher_id END;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF previous_phone IS NOT NULL AND previous_phone IS DISTINCT FROM current_phone THEN
      PERFORM public.ashbal_revoke_roster_phone_access(OLD.auth_user_id);
    END IF;
    IF NEW.role = OLD.role AND NEW.student_id IS NOT DISTINCT FROM OLD.student_id
      AND NEW.teacher_id IS NOT DISTINCT FROM OLD.teacher_id AND NEW.active = OLD.active THEN
      IF previous_phone IS NOT DISTINCT FROM current_phone THEN RETURN NULL; END IF;
      IF current_phone IS NULL THEN
        -- Honor a direct clear for this write while releasing any unrelated reservation.
        IF previous_phone IS NOT DISTINCT FROM contact THEN RETURN NULL; END IF;
        contact := NULL;
      END IF;
    END IF;
  END IF;
  IF coalesce(previous_phone, current_phone, contact) IS NOT NULL THEN
    PERFORM public.ashbal_refresh_roster_sign_in(ARRAY[previous_phone, current_phone, contact]);
  END IF;
  RETURN NULL;
END $$;

-- An automatically populated phone alone does not make an otherwise unused
-- student identity ineligible for adoption by an explicitly granted identity.
CREATE OR REPLACE FUNCTION public.ashbal_unused_roster_student(a public.app_accounts)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT a.roster_provisioned AND a.role = 'student' AND a.teacher_id IS NULL
    AND a.verified_phone IS NOT DISTINCT FROM a.roster_sign_in_phone
    AND a.invitation_request_id IS NULL AND a.invitation_username IS NULL
    AND NOT EXISTS (SELECT 1 FROM neon_auth.account c WHERE c."userId" =
      (CASE WHEN a.roster_provisioned THEN a.auth_user_id END)::uuid
      AND (c."providerId" <> 'credential' OR c."accountId" <> a.auth_user_id OR c.password IS NOT NULL))
    AND NOT EXISTS (SELECT 1 FROM neon_auth.session s WHERE s."userId" =
      (CASE WHEN a.roster_provisioned THEN a.auth_user_id END)::uuid)
    AND NOT EXISTS (SELECT 1 FROM neon_auth.verification v
      WHERE starts_with(v.identifier, 'wartaq:telegram:') AND v."expiresAt" > now()
        AND right(v.identifier, length(a.auth_user_id) + 1) = ':' || a.auth_user_id)
$$;

SELECT public.ashbal_backfill_roster_accounts();
SELECT public.ashbal_refresh_roster_sign_in();

CREATE OR REPLACE TRIGGER ashbal_lock_roster_sign_in
BEFORE INSERT OR UPDATE OF whatsapp OR DELETE ON public.students
FOR EACH STATEMENT EXECUTE FUNCTION public.ashbal_lock_roster_sign_in();
CREATE OR REPLACE TRIGGER ashbal_roster_profile_phone_changed
AFTER INSERT OR UPDATE OF whatsapp OR DELETE ON public.students
FOR EACH ROW EXECUTE FUNCTION public.ashbal_roster_profile_phone_changed();

CREATE OR REPLACE TRIGGER ashbal_lock_roster_sign_in
BEFORE INSERT OR UPDATE OF phone OR DELETE ON public.teachers
FOR EACH STATEMENT EXECUTE FUNCTION public.ashbal_lock_roster_sign_in();
CREATE OR REPLACE TRIGGER ashbal_roster_profile_phone_changed
AFTER INSERT OR UPDATE OF phone OR DELETE ON public.teachers
FOR EACH ROW EXECUTE FUNCTION public.ashbal_roster_profile_phone_changed();

CREATE OR REPLACE TRIGGER ashbal_lock_roster_sign_in
BEFORE INSERT OR UPDATE OF role, teacher_id, student_id, active, verified_phone OR DELETE ON public.app_accounts
FOR EACH STATEMENT EXECUTE FUNCTION public.ashbal_lock_roster_sign_in();
CREATE OR REPLACE TRIGGER ashbal_roster_account_phone_before_update
BEFORE UPDATE OF role, teacher_id, student_id, verified_phone ON public.app_accounts
FOR EACH ROW EXECUTE FUNCTION public.ashbal_roster_account_phone_before_update();
CREATE OR REPLACE TRIGGER ashbal_roster_account_phone_changed
AFTER INSERT OR UPDATE OF role, teacher_id, student_id, active, verified_phone OR DELETE ON public.app_accounts
FOR EACH ROW WHEN (pg_trigger_depth() = 0) EXECUTE FUNCTION public.ashbal_roster_account_phone_changed();

REVOKE ALL ON public.ashbal_roster_sign_in_contacts FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION public.ashbal_revoke_roster_phone_access(text),
  public.ashbal_refresh_roster_sign_in(text[]), public.ashbal_lock_roster_sign_in(),
  public.ashbal_roster_profile_phone_changed(), public.ashbal_roster_account_phone_before_update(),
  public.ashbal_roster_account_phone_changed(), public.ashbal_unused_roster_student(public.app_accounts) FROM PUBLIC;
