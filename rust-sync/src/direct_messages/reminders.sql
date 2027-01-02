WITH next AS (
  SELECT p.endpoint
  FROM direct_message_push_subscriptions p
  JOIN neon_auth.session s ON s.id=p.session_id
  JOIN app_accounts u ON u.auth_user_id=s."userId"::text
  WHERE (statement_timestamp() AT TIME ZONE 'Asia/Damascus')::time >= time '21:00'
    AND p.homework_reminded_on IS DISTINCT FROM homework_today()
    AND s."expiresAt" > statement_timestamp()
    AND EXISTS (SELECT FROM ashbal_direct_message_accounts() a
                WHERE a.subject=s."userId" AND a.role='student' AND a.setup_complete)
    AND EXISTS (
      SELECT FROM homework_day_drafts d
      JOIN course_enrollments e ON e.id=d.enrollment_id AND e.student_id=u.student_id
      JOIN homework_assignments a ON a.id=d.assignment_id AND a.course_id=e.course_id
      JOIN courses c ON c.id=e.course_id
      WHERE d.report_on=homework_today() AND e.active AND c.open AND c.points_enabled AND c.visible_to_parents
        AND NOT a.paused AND NOT a.retired
        AND homework_scheduled(a,e.id,d.report_on)
        AND NOT EXISTS (SELECT FROM homework_occurrences o WHERE o.assignment_id=a.id
                        AND o.enrollment_id=e.id AND o.report_on=d.report_on AND o.answers<>'{}'::jsonb)
    )
  LIMIT 8 FOR UPDATE OF p SKIP LOCKED
)
UPDATE direct_message_push_subscriptions p SET homework_reminded_on=homework_today()
FROM next WHERE next.endpoint=p.endpoint
RETURNING p.endpoint,p.p256dh,p.auth,p.language
