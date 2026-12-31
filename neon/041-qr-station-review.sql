ALTER TABLE qr_station_activity
  ADD COLUMN IF NOT EXISTS review_of bigint REFERENCES qr_station_activity(sequence),
  DROP CONSTRAINT IF EXISTS qr_station_activity_kind_check,
  DROP CONSTRAINT IF EXISTS qr_station_activity_review_kind_check,
  ADD CONSTRAINT qr_station_activity_kind_check CHECK (kind IN (
    'connected', 'saved', 'already_present', 'already_marked', 'unavailable',
    'enabled', 'disabled', 'link_rotated', 'deleted',
    'pending', 'approved', 'rejected', 'review_skipped'
  )),
  ADD CONSTRAINT qr_station_activity_review_kind_check CHECK (
    ((review_of IS NOT NULL) = (kind IN ('approved', 'rejected', 'review_skipped')))
    AND (kind NOT IN ('pending', 'approved', 'rejected', 'review_skipped') OR student_id IS NOT NULL)
  );

CREATE UNIQUE INDEX IF NOT EXISTS qr_station_activity_resolution
  ON qr_station_activity(review_of) WHERE review_of IS NOT NULL;

CREATE INDEX IF NOT EXISTS qr_station_activity_pending
  ON qr_station_activity(station_id, sequence DESC) WHERE kind = 'pending';

CREATE INDEX IF NOT EXISTS qr_station_activity_pending_student
  ON qr_station_activity(station_id, session_date, student_id) WHERE kind = 'pending';
