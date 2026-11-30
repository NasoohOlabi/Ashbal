CREATE TABLE IF NOT EXISTS qr_scan_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id text NOT NULL,
  auth_session_id text NOT NULL,
  course_id uuid NOT NULL REFERENCES courses(id),
  session_date date NOT NULL,
  mode text NOT NULL CHECK (mode IN ('handheld', 'mounted')),
  expires_at timestamptz NOT NULL,
  ended boolean NOT NULL DEFAULT false,
  pair_hash text UNIQUE,
  pair_expires_at timestamptz,
  cookie_hash text UNIQUE,
  last_sequence integer NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  last_digest text,
  last_outcome text,
  last_status text
);
ALTER TABLE qr_scan_sessions ADD COLUMN IF NOT EXISTS last_student_id uuid;
CREATE INDEX IF NOT EXISTS qr_scan_sessions_owner ON qr_scan_sessions(owner_id, mode);
CREATE INDEX IF NOT EXISTS qr_scan_sessions_expiry ON qr_scan_sessions(expires_at);
REVOKE ALL ON TABLE qr_scan_sessions FROM PUBLIC;

-- Bound invalid pairing attempts across web instances. Buckets expire after one minute.
CREATE TABLE IF NOT EXISTS qr_pair_limits (
  bucket text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  attempts integer NOT NULL
);
REVOKE ALL ON TABLE qr_pair_limits FROM PUBLIC;
