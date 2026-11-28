ALTER TABLE courses ADD COLUMN IF NOT EXISTS requires_enrollment boolean NOT NULL DEFAULT true;
CREATE OR REPLACE FUNCTION ashbal_provisional_enrollment(course uuid, student uuid)
RETURNS uuid LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT (substr(h,1,8)||'-'||substr(h,9,4)||'-5'||substr(h,14,3)||'-a'||substr(h,18,3)||'-'||substr(h,21,12))::uuid
  FROM (SELECT md5('ashbal:course-enrollment:' || course::text || ':' || student::text) AS h) v
$$;
