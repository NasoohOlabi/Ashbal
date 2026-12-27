-- Reversal targets are UUID strings. Keep the predicate implied by the QR
-- anti-join, which compares targetId directly with the attendance ID as text.
CREATE INDEX IF NOT EXISTS events_reversal_target_idx
  ON public.events ((payload ->> 'targetId'), sequence DESC)
  WHERE payload ->> 'kind' = 'reversal';

CREATE INDEX IF NOT EXISTS events_memorization_points_idx
  ON public.events ((payload ->> 'kind'), student_id, sequence DESC)
  WHERE payload ->> 'kind' IN (
    'memorization', 'memorization_correction', 'memorization_receipt', 'manual_points', 'cst'
  );
