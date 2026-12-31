CREATE TABLE IF NOT EXISTS homework_programs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  copied_from uuid REFERENCES homework_programs(id),
  source_template text,
  owner text NOT NULL,
  draft jsonb NOT NULL,
  draft_revision integer NOT NULL DEFAULT 1,
  retired boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS homework_versions (
  program_id uuid NOT NULL REFERENCES homework_programs(id),
  version integer NOT NULL CHECK (version > 0),
  rubric jsonb NOT NULL,
  author text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (program_id, version)
);

CREATE TABLE IF NOT EXISTS homework_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  course_id uuid NOT NULL REFERENCES courses(id),
  program_id uuid NOT NULL REFERENCES homework_programs(id),
  audience text NOT NULL CHECK (audience IN ('course', 'group', 'selected')),
  group_id uuid,
  enrollment_ids uuid[] NOT NULL DEFAULT '{}',
  cadence text NOT NULL CHECK (cadence IN ('daily', 'weekdays', 'once')),
  weekdays smallint[] NOT NULL DEFAULT '{}',
  starts_on date NOT NULL,
  ends_on date,
  paused boolean NOT NULL DEFAULT false,
  retired boolean NOT NULL DEFAULT false,
  replaces uuid REFERENCES homework_assignments(id),
  revision integer NOT NULL DEFAULT 1,
  CHECK (ends_on IS NULL OR ends_on >= starts_on),
  CHECK ((audience = 'group') = (group_id IS NOT NULL)),
  CHECK ((audience = 'selected') = (cardinality(enrollment_ids) > 0))
);

CREATE INDEX IF NOT EXISTS homework_assignments_course ON homework_assignments(course_id);

CREATE TABLE IF NOT EXISTS homework_assignment_versions (
  assignment_id uuid NOT NULL REFERENCES homework_assignments(id),
  effective_on date NOT NULL,
  program_id uuid NOT NULL,
  version integer NOT NULL,
  FOREIGN KEY (program_id, version) REFERENCES homework_versions(program_id, version),
  PRIMARY KEY (assignment_id, effective_on, version)
);

CREATE TABLE IF NOT EXISTS homework_schedule_breaks (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  assignment_id uuid REFERENCES homework_assignments(id),
  course_id uuid NOT NULL REFERENCES courses(id),
  started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  ended_at timestamptz
);

CREATE INDEX IF NOT EXISTS homework_breaks_course ON homework_schedule_breaks(course_id, assignment_id, started_at);

CREATE TABLE IF NOT EXISTS homework_membership (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrollment_id uuid NOT NULL REFERENCES course_enrollments(id) ON DELETE CASCADE,
  group_id uuid,
  joined_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  enrolled_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  left_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS homework_current_membership
  ON homework_membership(enrollment_id) WHERE left_at IS NULL;
CREATE INDEX IF NOT EXISTS homework_membership_dates
  ON homework_membership(enrollment_id, joined_at);
ALTER TABLE homework_membership ADD COLUMN IF NOT EXISTS enrolled_at timestamptz NOT NULL DEFAULT statement_timestamp();

CREATE OR REPLACE FUNCTION homework_track_membership() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE prior_enrolled_at timestamptz;
BEGIN
  IF NOT EXISTS (SELECT FROM homework_assignments WHERE course_id = NEW.course_id) THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW.active = OLD.active AND NEW.group_id IS NOT DISTINCT FROM OLD.group_id THEN
      RETURN NEW;
    END IF;
    UPDATE homework_membership SET left_at = statement_timestamp()
    WHERE enrollment_id = OLD.id AND left_at IS NULL RETURNING enrolled_at INTO prior_enrolled_at;
  END IF;
  IF NEW.active THEN
    INSERT INTO homework_membership(enrollment_id, group_id, enrolled_at)
    VALUES (NEW.id, NEW.group_id, COALESCE(prior_enrolled_at, statement_timestamp()));
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE TRIGGER homework_membership_changed
  AFTER INSERT OR UPDATE OF active, group_id ON course_enrollments
  FOR EACH ROW EXECUTE FUNCTION homework_track_membership();

CREATE OR REPLACE FUNCTION homework_track_course_closure() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW.open AND NOT OLD.open THEN
    UPDATE homework_schedule_breaks SET ended_at = statement_timestamp()
    WHERE course_id = NEW.id AND assignment_id IS NULL AND ended_at IS NULL;
  ELSIF OLD.open AND NOT NEW.open AND EXISTS (
    SELECT FROM homework_assignments WHERE course_id = NEW.id
  ) THEN
    INSERT INTO homework_schedule_breaks(course_id) VALUES (NEW.id);
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE TRIGGER homework_course_open_changed
  AFTER UPDATE OF open ON courses FOR EACH ROW EXECUTE FUNCTION homework_track_course_closure();

CREATE TABLE IF NOT EXISTS homework_occurrences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  assignment_id uuid NOT NULL REFERENCES homework_assignments(id),
  enrollment_id uuid NOT NULL REFERENCES course_enrollments(id),
  opportunity text NOT NULL,
  report_on date NOT NULL,
  program_id uuid NOT NULL,
  version integer NOT NULL,
  FOREIGN KEY (program_id, version) REFERENCES homework_versions(program_id, version),
  UNIQUE (assignment_id, enrollment_id, opportunity),
  latest_revision uuid,
  report_revision uuid,
  report_sequence bigint,
  receipt_sequence bigint,
  reported_at timestamptz,
  corrected boolean NOT NULL DEFAULT false,
  answers jsonb NOT NULL DEFAULT '{}',
  family_note text NOT NULL DEFAULT '' CHECK (length(family_note) <= 500),
  official_answers jsonb NOT NULL DEFAULT '{}',
  pending text[] NOT NULL DEFAULT '{}',
  personal_points integer NOT NULL DEFAULT 0 CHECK (personal_points >= 0),
  official_points integer NOT NULL DEFAULT 0 CHECK (official_points >= 0),
  personal_grade double precision,
  official_grade double precision
);
ALTER TABLE homework_occurrences ADD COLUMN IF NOT EXISTS family_note text NOT NULL DEFAULT ''
  CHECK (length(family_note) <= 500);

CREATE INDEX IF NOT EXISTS homework_occurrences_enrollment_day
  ON homework_occurrences(enrollment_id, report_on);
CREATE INDEX IF NOT EXISTS homework_occurrences_report_sequence
  ON homework_occurrences(report_sequence DESC) WHERE report_sequence IS NOT NULL;
CREATE INDEX IF NOT EXISTS homework_occurrences_outstanding
  ON homework_occurrences(assignment_id, report_on) WHERE cardinality(pending) > 0;

CREATE TABLE IF NOT EXISTS homework_report_events (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  occurrence_id uuid NOT NULL REFERENCES homework_occurrences(id),
  actor text NOT NULL,
  request_id uuid NOT NULL,
  previous_id uuid REFERENCES homework_report_events(id),
  report_revision uuid REFERENCES homework_report_events(id),
  kind text NOT NULL CHECK (kind IN ('report', 'decision', 'undo', 'unchanged')),
  payload jsonb NOT NULL,
  previous_state jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (actor, request_id)
);

CREATE INDEX IF NOT EXISTS homework_events_occurrence
  ON homework_report_events(occurrence_id, sequence DESC);

CREATE OR REPLACE FUNCTION homework_today() RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT (now() AT TIME ZONE 'Asia/Damascus')::date
$$;

CREATE OR REPLACE FUNCTION homework_scheduled(a homework_assignments, enrollment uuid, day date)
RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT day >= a.starts_on AND (a.ends_on IS NULL OR day <= a.ends_on)
    AND CASE a.cadence
          WHEN 'daily' THEN true
          WHEN 'once' THEN day = a.starts_on AND NOT EXISTS (
            SELECT FROM homework_occurrences pinned
            WHERE pinned.assignment_id=a.id AND pinned.enrollment_id=enrollment
              AND pinned.opportunity='once' AND pinned.report_on<>day
          )
          ELSE extract(isodow FROM day)::smallint = ANY(a.weekdays)
        END
    AND (a.audience <> 'selected' OR enrollment = ANY(a.enrollment_ids))
    AND EXISTS (
      SELECT FROM homework_membership m
      WHERE m.enrollment_id = enrollment
        AND (m.joined_at AT TIME ZONE 'Asia/Damascus')::date <= day
        AND (m.left_at IS NULL OR (m.left_at AT TIME ZONE 'Asia/Damascus')::date > day)
        AND (a.audience <> 'group' OR m.group_id = a.group_id)
    )
    AND NOT EXISTS (
      SELECT FROM homework_schedule_breaks b
      WHERE b.course_id=a.course_id AND (b.assignment_id IS NULL OR b.assignment_id=a.id)
        AND (b.started_at AT TIME ZONE 'Asia/Damascus')::date <= day
        AND (b.ended_at IS NULL OR (b.ended_at AT TIME ZONE 'Asia/Damascus')::date > day)
    )
    AND NOT EXISTS (
      SELECT FROM homework_occurrences original
      WHERE original.assignment_id=a.replaces AND original.enrollment_id=enrollment AND original.report_on=day
    )
    AND NOT EXISTS (
      SELECT FROM homework_assignments replacement
      WHERE replacement.replaces=a.id
        AND homework_scheduled(replacement, enrollment, day)
    )
$$;

CREATE OR REPLACE FUNCTION homework_reviewer(e course_enrollments) RETURNS uuid
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT t.id FROM teachers t JOIN app_accounts ac ON ac.teacher_id=t.id
  LEFT JOIN groups g ON g.id=e.group_id AND g.course_id=e.course_id
  WHERE (t.id=e.teacher_id OR t.id=g.teacher_id)
    AND t.active AND t.archived_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > now())
    AND ac.active AND (ac.expires_at IS NULL OR ac.expires_at > now())
  ORDER BY (t.id=e.teacher_id) DESC NULLS LAST
  LIMIT 1
$$;

CREATE TABLE IF NOT EXISTS homework_read_receipts (
  reader text NOT NULL,
  occurrence_id uuid NOT NULL REFERENCES homework_occurrences(id),
  seen_sequence bigint NOT NULL REFERENCES homework_report_events(sequence),
  PRIMARY KEY (reader, occurrence_id)
);

CREATE TABLE IF NOT EXISTS homework_program_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor text NOT NULL,
  candidate jsonb NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '20 minutes',
  result jsonb
);

DROP TRIGGER IF EXISTS homework_invalidate ON homework_report_events;
CREATE TRIGGER homework_invalidate AFTER INSERT ON homework_report_events
  FOR EACH STATEMENT EXECUTE FUNCTION notify_workspace_changed();
CREATE OR REPLACE TRIGGER homework_assignment_invalidate AFTER INSERT OR UPDATE ON homework_assignments
  FOR EACH STATEMENT EXECUTE FUNCTION notify_workspace_changed();
CREATE OR REPLACE TRIGGER homework_assignment_version_invalidate AFTER INSERT ON homework_assignment_versions
  FOR EACH STATEMENT EXECUTE FUNCTION notify_workspace_changed();

REVOKE ALL ON TABLE homework_programs, homework_versions, homework_assignments,
  homework_assignment_versions, homework_schedule_breaks, homework_membership,
  homework_occurrences, homework_report_events, homework_read_receipts,
  homework_program_proposals FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE homework_programs, homework_versions, homework_assignments,
      homework_assignment_versions, homework_schedule_breaks, homework_membership,
      homework_occurrences, homework_report_events, homework_read_receipts,
      homework_program_proposals FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE homework_programs, homework_versions, homework_assignments,
      homework_assignment_versions, homework_schedule_breaks, homework_membership,
      homework_occurrences, homework_report_events, homework_read_receipts,
      homework_program_proposals FROM authenticated;
  END IF;
END $$;
