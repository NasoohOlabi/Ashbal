ALTER TABLE qr_scan_sessions
  ADD COLUMN IF NOT EXISTS auto_approve boolean NOT NULL DEFAULT false
    CONSTRAINT qr_scan_sessions_auto_approve_mounted CHECK (NOT auto_approve OR mode = 'mounted');

-- Keep saved as the storage kind so older web images can still read station history.
ALTER TABLE qr_station_activity
  ADD COLUMN IF NOT EXISTS auto_approved boolean NOT NULL DEFAULT false
    CONSTRAINT qr_station_activity_auto_approval_check
      CHECK (NOT auto_approved OR (kind = 'saved' AND student_id IS NOT NULL));
