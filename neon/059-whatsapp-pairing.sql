ALTER TABLE whatsapp_bridge
  ADD COLUMN IF NOT EXISTS pairing_phone text,
  ADD COLUMN IF NOT EXISTS pairing_code text,
  ADD COLUMN IF NOT EXISTS pairing_until timestamptz;
