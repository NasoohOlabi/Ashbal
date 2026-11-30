ALTER TABLE students ADD COLUMN IF NOT EXISTS qr_token text;
ALTER TABLE students ADD COLUMN IF NOT EXISTS qr_revision bigint NOT NULL DEFAULT 0;
ALTER TABLE students ADD COLUMN IF NOT EXISTS qr_rotation_id uuid;
ALTER TABLE students ADD COLUMN IF NOT EXISTS qr_rotation_previous bigint;
CREATE UNIQUE INDEX IF NOT EXISTS students_qr_token_unique ON students(qr_token) WHERE qr_token IS NOT NULL;
ALTER TABLE students DROP CONSTRAINT IF EXISTS students_qr_token_format;
ALTER TABLE students ADD CONSTRAINT students_qr_token_format CHECK (qr_token IS NULL OR qr_token ~ '^ABQ1\.[A-Za-z0-9_-]{21}[AQgw]$');

-- QR issuance is independent of profile edit versions and must not invalidate queued edits.
CREATE OR REPLACE FUNCTION wartaq_check_edit_version() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  incoming_time timestamptz := COALESCE(NULLIF(current_setting('wartaq.edit_time', true), '')::timestamptz, clock_timestamp());
  incoming_id uuid := COALESCE(NULLIF(current_setting('wartaq.edit_id', true), '')::uuid, gen_random_uuid());
BEGIN
  IF TG_TABLE_NAME = 'students' AND TG_OP = 'UPDATE' AND
    (to_jsonb(NEW) - ARRAY['qr_token','qr_revision','qr_rotation_id','qr_rotation_previous']) =
    (to_jsonb(OLD) - ARRAY['qr_token','qr_revision','qr_rotation_id','qr_rotation_previous']) THEN
    RETURN NEW;
  END IF;
  IF incoming_time > clock_timestamp() + interval '5 minutes' THEN
    RAISE EXCEPTION 'edit clock is ahead' USING ERRCODE = 'W0001';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.edit_time IS NOT NULL AND
    (incoming_time, incoming_id) <= (OLD.edit_time, OLD.edit_id) AND
    NOT (incoming_time = OLD.edit_time AND incoming_id = OLD.edit_id AND OLD.edit_xid = txid_current()) THEN
    RAISE EXCEPTION 'stale edit' USING ERRCODE = 'W0001';
  END IF;
  NEW.edit_time := incoming_time;
  NEW.edit_id := incoming_id;
  NEW.edit_xid := txid_current();
  RETURN NEW;
END $$;
