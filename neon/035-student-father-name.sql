ALTER TABLE public.students ADD COLUMN IF NOT EXISTS father_name text;

CREATE OR REPLACE FUNCTION public.ashbal_normalize_student_name(value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT lower(btrim(regexp_replace(value COLLATE "C",
    U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+', ' ', 'g'))
    COLLATE "und-x-icu")
$$;

CREATE OR REPLACE FUNCTION public.ashbal_student_name_key(display_name text, given_name text, family_name text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT COALESCE(
    NULLIF(public.ashbal_normalize_student_name(given_name), '') || ' ' || NULLIF(public.ashbal_normalize_student_name(family_name), ''),
    public.ashbal_normalize_student_name(display_name))
$$;

CREATE INDEX IF NOT EXISTS students_name_key_idx
  ON public.students (public.ashbal_student_name_key(name, first_name, last_name));

CREATE OR REPLACE FUNCTION public.ashbal_matching_student_names(display_name text, given_name text, family_name text)
RETURNS TABLE (student_id uuid, father_name text, birth_year integer)
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT s.id, s.father_name, s.birth_year
  FROM public.students s
  WHERE public.ashbal_student_name_key(s.name, s.first_name, s.last_name)
      = public.ashbal_student_name_key(display_name, given_name, family_name)
    AND (
      NULLIF(public.ashbal_normalize_student_name(given_name), '') IS NULL
      OR NULLIF(public.ashbal_normalize_student_name(family_name), '') IS NULL
      OR NULLIF(public.ashbal_normalize_student_name(s.first_name), '') IS NULL
      OR NULLIF(public.ashbal_normalize_student_name(s.last_name), '') IS NULL
      OR (public.ashbal_normalize_student_name(s.first_name) = public.ashbal_normalize_student_name(given_name)
        AND public.ashbal_normalize_student_name(s.last_name) = public.ashbal_normalize_student_name(family_name))
    )
$$;

CREATE OR REPLACE FUNCTION public.ashbal_student_name_qualifier(
  student_id uuid, display_name text, given_name text, family_name text, father text, year integer
)
RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN count(*) = 0 THEN NULL
    WHEN NULLIF(public.ashbal_normalize_student_name(father), '') IS NULL THEN
      CASE WHEN bool_or(NULLIF(public.ashbal_normalize_student_name(peer.father_name), '') IS NULL)
           THEN year::text END
    WHEN bool_or(public.ashbal_normalize_student_name(peer.father_name) = public.ashbal_normalize_student_name(father))
      THEN concat_ws(', ', father, year)
    ELSE father
  END
  FROM public.ashbal_matching_student_names(display_name, given_name, family_name) peer
  WHERE peer.student_id <> ashbal_student_name_qualifier.student_id
$$;
