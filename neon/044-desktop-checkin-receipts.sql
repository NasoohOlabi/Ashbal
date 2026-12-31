CREATE TABLE IF NOT EXISTS public.desktop_checkin_receipts (
  id uuid PRIMARY KEY,
  auth_user_id uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[A-Za-z0-9_-]{43}$'),
  applied boolean NOT NULL
);

REVOKE ALL ON public.desktop_checkin_receipts FROM PUBLIC;
