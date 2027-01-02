-- Keep the contact lease separate from ordinary direct messages. A network
-- failure leaves the message in its slot until this lease expires.
WITH next AS (
  SELECT endpoint FROM public.direct_message_push_subscriptions
  WHERE pending_contact_id IS NOT NULL AND contact_attempt_at <= statement_timestamp()
  ORDER BY contact_attempt_at LIMIT 8 FOR UPDATE SKIP LOCKED
), claimed AS (
  UPDATE public.direct_message_push_subscriptions p
  SET contact_attempt_at = statement_timestamp() + make_interval(secs => $1)
  FROM next WHERE p.endpoint = next.endpoint RETURNING p.*
)
SELECT p.endpoint, p.session_id::text, p.pending_contact_id::text, p.p256dh,
  p.auth, p.language, m.reply_to IS NULL AS review,
  s."expiresAt" > statement_timestamp()
  AND m.id IS NOT NULL
  AND m.created_at > statement_timestamp() - interval '30 minutes'
  AND CASE WHEN m.reply_to IS NULL THEN
    EXISTS (SELECT FROM public.contact_reviewers r
            WHERE r.id = m.thread_id AND r.reviewer = s."userId")
    AND NOT EXISTS (SELECT FROM public.contact_current_messages newer
                    WHERE newer.thread_id = m.thread_id AND newer.sequence > m.sequence)
  ELSE
    EXISTS (SELECT FROM public.contact_scope t
            WHERE t.id = m.thread_id AND t.requester = s."userId")
  END AS eligible
FROM claimed p JOIN neon_auth.session s ON s.id = p.session_id
-- Return an ineligible row for a now-hidden message so the worker clears it.
LEFT JOIN public.contact_current_messages m ON m.id = p.pending_contact_id
