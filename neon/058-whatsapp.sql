CREATE TABLE IF NOT EXISTS whatsapp_bridge (
 singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
 course_id uuid REFERENCES courses(id),
 operator_id text,
 generation integer NOT NULL DEFAULT 0,
 phase text NOT NULL DEFAULT 'off',
 command text,
 requested_at timestamptz,
 qr text,
 snapshot jsonb,
 mapping jsonb NOT NULL DEFAULT '{}',
 next_read timestamptz NOT NULL DEFAULT now(),
 refreshed_at timestamptz,
 linked_id text
);
REVOKE ALL ON whatsapp_bridge FROM PUBLIC;
INSERT INTO whatsapp_bridge(singleton) VALUES(true) ON CONFLICT DO NOTHING;
