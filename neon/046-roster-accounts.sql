ALTER TABLE public.app_accounts ADD COLUMN IF NOT EXISTS roster_provisioned boolean NOT NULL DEFAULT false;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.app_accounts'::regclass
                 AND conname = 'app_accounts_current_role_profile') THEN
    ALTER TABLE public.app_accounts DROP CONSTRAINT IF EXISTS app_accounts_check;
    ALTER TABLE public.app_accounts ADD CONSTRAINT app_accounts_current_role_profile
      CHECK ((role = 'student' AND student_id IS NOT NULL)
          OR (role IN ('teacher', 'administrator') AND teacher_id IS NOT NULL));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ashbal_create_roster_identity(profile_name text)
RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE new_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO neon_auth."user" (id, name, email)
  VALUES (new_id, profile_name, new_id::text || '@roster.invalid');
  INSERT INTO neon_auth.account ("accountId", "providerId", "userId")
  VALUES (new_id::text, 'credential', new_id);
  RETURN new_id;
END $$;

-- Preserve the roster links after deleting a login. Old sessions, invitation codes
-- and credentials cannot point at the replacement identity.
CREATE OR REPLACE FUNCTION public.ashbal_replace_roster_identity(previous_id text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  profile_name text;
  new_id text;
  replacement public.app_accounts;
BEGIN
  SELECT CASE WHEN a.role = 'student' THEN s.name ELSE t.name END INTO profile_name
  FROM public.app_accounts a LEFT JOIN public.students s ON s.id = a.student_id
  LEFT JOIN public.teachers t ON t.id = a.teacher_id
  WHERE a.auth_user_id = previous_id FOR UPDATE OF a;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM neon_auth."user" u WHERE u.id::text = previous_id) THEN
    RAISE EXCEPTION 'Cannot replace a roster identity that still exists';
  END IF;

  new_id := public.ashbal_create_roster_identity(profile_name)::text;
  DELETE FROM public.app_accounts a WHERE a.auth_user_id = previous_id RETURNING a.* INTO replacement;
  replacement.auth_user_id := new_id;
  replacement.active := false;
  replacement.verified_phone := NULL;
  replacement.invitation_request_id := NULL;
  replacement.invitation_username := NULL;
  replacement.invitation_phone := NULL;
  replacement.invitation_birth_date := NULL;
  replacement.invitation_requires_setup := false;
  replacement.roster_provisioned := true;
  INSERT INTO public.app_accounts SELECT (replacement).*;
  DELETE FROM neon_auth.verification v WHERE v.value = previous_id
    AND starts_with(v.identifier, 'wartaq:invitation-link:');
  UPDATE public.teachers t SET auth_user_id = new_id
    FROM public.app_accounts a WHERE a.auth_user_id = new_id AND t.id = a.teacher_id
      AND t.auth_user_id = previous_id AND t.auth_user_id NOT LIKE 'ashbal:%';
  RETURN new_id;
END $$;

CREATE OR REPLACE FUNCTION public.ashbal_provision_roster_student(profile_id uuid)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  profile_name text;
  user_id text;
BEGIN
  SELECT s.name INTO profile_name FROM public.students s WHERE s.id = profile_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT a.auth_user_id INTO user_id FROM public.app_accounts a WHERE a.student_id = profile_id;
  IF FOUND THEN
    IF EXISTS (SELECT 1 FROM neon_auth."user" u WHERE u.id::text = user_id) THEN RETURN user_id; END IF;
    RETURN public.ashbal_replace_roster_identity(user_id);
  END IF;

  user_id := public.ashbal_create_roster_identity(profile_name)::text;
  INSERT INTO public.app_accounts (auth_user_id, role, student_id, roster_provisioned)
  VALUES (user_id, 'student', profile_id, true);
  RETURN user_id;
END $$;

CREATE OR REPLACE FUNCTION public.ashbal_provision_roster_teacher(profile_id uuid)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE
  profile public.teachers;
  linked public.app_accounts;
  user_id text;
BEGIN
  -- The workbook's internal event author is not an instructor profile.
  IF profile_id = 'f496b5a5-6fd8-4c21-8c1b-7301e27b6f79' THEN RETURN NULL; END IF;
  SELECT * INTO profile FROM public.teachers t WHERE t.id = profile_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT a.* INTO linked FROM public.app_accounts a WHERE a.teacher_id = profile_id;
  IF FOUND THEN
    user_id := linked.auth_user_id;
    IF EXISTS (SELECT 1 FROM neon_auth."user" u WHERE u.id::text = user_id) THEN RETURN user_id; END IF;
    user_id := public.ashbal_replace_roster_identity(user_id);
    -- Older migration replays could manufacture a grant for this legacy placeholder.
    IF profile.archived_at IS NULL AND linked.active AND linked.role = 'teacher'
       AND linked.auth_user_id = profile.auth_user_id AND linked.auth_user_id LIKE 'ashbal:roster-teacher:%' THEN
      UPDATE public.teachers SET active = true, access_mode = 'read_write' WHERE id = profile_id;
      UPDATE public.app_accounts SET active = true WHERE auth_user_id = user_id;
    END IF;
    RETURN user_id;
  END IF;

  SELECT u.id::text INTO user_id FROM neon_auth."user" u
  WHERE u.id = (CASE WHEN pg_input_is_valid(profile.auth_user_id, 'uuid') THEN profile.auth_user_id END)::uuid;
  IF FOUND THEN
    INSERT INTO public.app_accounts (auth_user_id, role, teacher_id, expires_at)
    VALUES (user_id, 'teacher', profile_id, profile.expires_at)
    ON CONFLICT (auth_user_id) DO UPDATE SET teacher_id = EXCLUDED.teacher_id
      WHERE app_accounts.teacher_id IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'Conflicting teacher account link'; END IF;
  ELSE
    user_id := public.ashbal_create_roster_identity(profile.name)::text;
    INSERT INTO public.app_accounts (auth_user_id, role, teacher_id, expires_at, roster_provisioned)
    VALUES (user_id, 'teacher', profile_id, profile.expires_at, true);
    IF NOT profile.active AND profile.archived_at IS NULL
       AND (profile.auth_user_id LIKE 'ashbal:workbook-seed:%' OR profile.auth_user_id LIKE 'ashbal:roster-teacher:%') THEN
      UPDATE public.teachers SET active = true, access_mode = 'read_write' WHERE id = profile_id;
    END IF;
  END IF;
  RETURN user_id;
END $$;

CREATE OR REPLACE FUNCTION public.ashbal_backfill_roster_accounts()
RETURNS void LANGUAGE plpgsql AS $$
DECLARE profile_id uuid;
BEGIN
  -- Materialize just the missing and orphaned links. Existing credentials and access
  -- flags are untouched, and a second run performs no profile writes.
  FOR profile_id IN
    SELECT t.id FROM public.teachers t LEFT JOIN public.app_accounts a ON a.teacher_id = t.id
    LEFT JOIN neon_auth."user" u ON u.id::text = a.auth_user_id
    WHERE u.id IS NULL AND t.id <> 'f496b5a5-6fd8-4c21-8c1b-7301e27b6f79' ORDER BY t.id
  LOOP
    PERFORM public.ashbal_provision_roster_teacher(profile_id);
  END LOOP;
  FOR profile_id IN
    SELECT s.id FROM public.students s LEFT JOIN public.app_accounts a ON a.student_id = s.id
    LEFT JOIN neon_auth."user" u ON u.id::text = a.auth_user_id WHERE u.id IS NULL ORDER BY s.id
  LOOP
    PERFORM public.ashbal_provision_roster_student(profile_id);
  END LOOP;
END $$;

-- Existing grants may explicitly adopt a profile that has never been used. A
-- credential, invitation, or second profile makes the ownership persistent.
CREATE OR REPLACE FUNCTION public.ashbal_unused_roster_student(a public.app_accounts)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT a.roster_provisioned AND a.role = 'student' AND a.teacher_id IS NULL
    AND a.verified_phone IS NULL AND a.invitation_request_id IS NULL AND a.invitation_username IS NULL
    AND NOT EXISTS (SELECT 1 FROM neon_auth.account c WHERE c."userId" =
      (CASE WHEN a.roster_provisioned THEN a.auth_user_id END)::uuid
      AND (c."providerId" <> 'credential' OR c."accountId" <> a.auth_user_id OR c.password IS NOT NULL))
    AND NOT EXISTS (SELECT 1 FROM neon_auth.session s WHERE s."userId" =
      (CASE WHEN a.roster_provisioned THEN a.auth_user_id END)::uuid)
$$;

CREATE OR REPLACE FUNCTION public.ashbal_release_unused_roster_student(profile_id uuid, next_id text)
RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE previous public.app_accounts;
BEGIN
  SELECT a.* INTO previous FROM public.app_accounts a WHERE a.student_id = profile_id FOR UPDATE;
  IF NOT FOUND OR previous.auth_user_id = next_id THEN RETURN true; END IF;
  IF previous.teacher_id IS NOT NULL THEN RETURN false; END IF;

  IF public.ashbal_unused_roster_student(previous) THEN
    DELETE FROM neon_auth."user" u WHERE u.id = previous.auth_user_id::uuid;
  ELSIF previous.active OR EXISTS (SELECT 1 FROM neon_auth."user" u WHERE u.id::text = previous.auth_user_id) THEN
    RETURN false;
  END IF;
  DELETE FROM public.app_accounts a WHERE a.auth_user_id = previous.auth_user_id;
  RETURN true;
END $$;

REVOKE EXECUTE ON FUNCTION public.ashbal_create_roster_identity(text),
  public.ashbal_replace_roster_identity(text), public.ashbal_provision_roster_student(uuid),
  public.ashbal_provision_roster_teacher(uuid), public.ashbal_backfill_roster_accounts(),
  public.ashbal_unused_roster_student(public.app_accounts),
  public.ashbal_release_unused_roster_student(uuid, text) FROM PUBLIC;

SELECT public.ashbal_backfill_roster_accounts();
