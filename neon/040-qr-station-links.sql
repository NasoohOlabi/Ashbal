ALTER TABLE qr_scan_sessions
  ADD COLUMN IF NOT EXISTS link_nonce text,
  ADD COLUMN IF NOT EXISTS link_hash text;

CREATE UNIQUE INDEX IF NOT EXISTS qr_scan_sessions_link_hash
  ON qr_scan_sessions(link_hash) WHERE link_hash IS NOT NULL;

CREATE TABLE IF NOT EXISTS qr_station_activity (
  sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  station_id uuid NOT NULL REFERENCES qr_scan_sessions(id),
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  session_date date NOT NULL,
  kind text NOT NULL CHECK (kind IN (
    'connected', 'saved', 'already_present', 'already_marked', 'unavailable',
    'enabled', 'disabled', 'link_rotated', 'deleted'
  )),
  student_id uuid
);

CREATE INDEX IF NOT EXISTS qr_station_activity_station
  ON qr_station_activity(station_id, sequence DESC);

REVOKE ALL ON TABLE qr_station_activity FROM PUBLIC;
