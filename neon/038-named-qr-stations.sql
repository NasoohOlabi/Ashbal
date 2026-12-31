ALTER TABLE qr_scan_sessions
  ADD COLUMN IF NOT EXISTS station_name text NOT NULL DEFAULT 'Station'
    CHECK (char_length(station_name) BETWEEN 1 AND 60),
  ADD COLUMN IF NOT EXISTS enabled boolean NOT NULL DEFAULT true;
