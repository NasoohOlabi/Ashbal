CREATE TABLE IF NOT EXISTS public.direct_message_push_subscriptions (
  endpoint text PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES neon_auth.session(id) ON DELETE CASCADE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  language text NOT NULL CHECK (language IN ('en', 'ar')),
  pending_message_id uuid REFERENCES public.direct_messages(id) ON DELETE SET NULL,
  attempt_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS direct_message_push_session_idx
  ON public.direct_message_push_subscriptions (session_id);
CREATE INDEX IF NOT EXISTS direct_message_push_pending_idx
  ON public.direct_message_push_subscriptions (attempt_at)
  WHERE pending_message_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.ashbal_queue_direct_message_push()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  -- Keep at most one waiting alert per browser. The inbox displays all messages.
  UPDATE public.direct_message_push_subscriptions p
  SET pending_message_id = NEW.id, attempt_at = statement_timestamp()
  FROM neon_auth.session s
  WHERE s.id = p.session_id AND s."expiresAt" > statement_timestamp()
    AND s."userId" = CASE WHEN NEW.author_subject = NEW.staff_subject
      THEN NEW.peer_subject ELSE NEW.staff_subject END;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS ashbal_queue_direct_message_push ON public.direct_messages;
CREATE TRIGGER ashbal_queue_direct_message_push
AFTER INSERT ON public.direct_messages
FOR EACH ROW EXECUTE FUNCTION public.ashbal_queue_direct_message_push();

REVOKE ALL ON TABLE public.direct_message_push_subscriptions FROM PUBLIC;
REVOKE ALL ON FUNCTION public.ashbal_queue_direct_message_push() FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.direct_message_push_subscriptions FROM anon;
    REVOKE ALL ON FUNCTION public.ashbal_queue_direct_message_push() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.direct_message_push_subscriptions FROM authenticated;
    REVOKE ALL ON FUNCTION public.ashbal_queue_direct_message_push() FROM authenticated;
  END IF;
END $$;
