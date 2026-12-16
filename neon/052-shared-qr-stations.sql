ALTER TABLE qr_scan_sessions
  ADD COLUMN IF NOT EXISTS activated_by text,
  ADD COLUMN IF NOT EXISTS activation_id uuid;

-- A legacy station's existing owner and login are its original activation.
-- Leave historical scan attribution unknown when it was never recorded.
ALTER TABLE qr_station_activity
  ADD COLUMN IF NOT EXISTS scanned_by text;

CREATE INDEX IF NOT EXISTS qr_scan_sessions_mounted_course
  ON qr_scan_sessions(course_id) WHERE mode = 'mounted';
