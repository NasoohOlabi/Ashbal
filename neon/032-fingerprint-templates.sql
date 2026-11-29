CREATE TABLE IF NOT EXISTS fingerprint_templates (
  source_id text PRIMARY KEY CHECK (octet_length(source_id) BETWEEN 1 AND 200),
  student_id uuid NOT NULL REFERENCES students(id),
  nonce bytea NOT NULL CHECK (octet_length(nonce) = 12),
  ciphertext bytea NOT NULL CHECK (octet_length(ciphertext) BETWEEN 17 AND 65552),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fingerprint_templates_student_idx ON fingerprint_templates(student_id);
REVOKE ALL ON TABLE fingerprint_templates FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE fingerprint_templates FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE fingerprint_templates FROM authenticated;
  END IF;
END $$;
