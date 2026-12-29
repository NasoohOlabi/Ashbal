-- Private working copies never enter the report or points projections.
CREATE TABLE IF NOT EXISTS homework_day_drafts (
  enrollment_id uuid NOT NULL REFERENCES course_enrollments(id) ON DELETE CASCADE,
  assignment_id uuid NOT NULL REFERENCES homework_assignments(id) ON DELETE CASCADE,
  report_on date NOT NULL,
  version integer NOT NULL,
  revision uuid NOT NULL,
  answers jsonb NOT NULL,
  family_note text NOT NULL CHECK (char_length(family_note) <= 500),
  PRIMARY KEY (enrollment_id, assignment_id, report_on)
);
CREATE INDEX IF NOT EXISTS homework_drafts_date_idx ON homework_day_drafts(report_on);
REVOKE ALL ON homework_day_drafts FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON homework_day_drafts FROM anon;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON homework_day_drafts FROM authenticated;
  END IF;
END $$;

ALTER TABLE direct_message_push_subscriptions
  ADD COLUMN IF NOT EXISTS homework_reminded_on date;
