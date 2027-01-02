use std::time::Duration;

use axum::{
    Json,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use deadpool_postgres::Pool;
use serde_json::json;

const HEALTH_DEADLINE: Duration = Duration::from_secs(5);

pub(crate) async fn health(pool: &Pool) -> Response {
    async fn check(pool: &Pool) -> Result<bool, Box<dyn std::error::Error + Send + Sync>> {
        let mut client = pool.get().await?;
        let db = client.build_transaction().read_only(true).start().await?;
        // Bound server-side lock waits too, without changing settings on pooled connections.
        db.batch_execute("SET LOCAL statement_timeout = '4s'")
            .await?;
        db.query("SELECT course_enrollments.teacher_id, course_enrollments.active, course_enrollments.handbook_received, course_enrollments.folder_received_on, course_enrollments.quran_juz_received_on, course_enrollments.notes, course_enrollments.grade_decisions, app_accounts.invitation_request_id, app_accounts.invitation_username, app_accounts.verified_phone, app_accounts.invitation_phone, app_accounts.invitation_birth_date, app_accounts.invitation_requires_setup, students.whatsapp, students.location, students.birth_year, courses.open, courses.visible_to_parents, courses.requires_enrollment, courses.attendance_minimum, courses.practical_minimum, courses.theory_minimum, courses.global_default, telegram_conversation_turns.turn FROM app_accounts, teachers, students, courses, course_enrollments, events, telegram_conversation_turns, neon_auth.\"user\", neon_auth.account, neon_auth.session, neon_auth.verification LIMIT 0", &[]).await?;
        db.query("SELECT 1 FROM neon_auth.\"oauthClient\", neon_auth.\"oauthClientResource\", neon_auth.\"oauthResource\", neon_auth.\"oauthAccessToken\", neon_auth.\"oauthRefreshToken\", neon_auth.\"oauthConsent\", neon_auth.\"oauthClientAssertion\" LIMIT 0", &[]).await?;
        let assignment = db.query_opt("SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'students' AND column_name = 'teacher_id'", &[]).await?;
        if assignment.is_none_or(|row| row.get::<_, String>(0) != "YES") {
            return Ok(false);
        }
        if db
            .query_opt(
                "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
             AND table_name = 'courses' AND column_name = 'points_enabled'
             AND data_type = 'boolean' AND is_nullable = 'NO' AND column_default = 'true'",
                &[],
            )
            .await?
            .is_none()
        {
            return Ok(false);
        }
        if db.query_opt("SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0] WHERE i.indexrelid = to_regclass('public.app_accounts_verified_phone_idx') AND i.indrelid = 'public.app_accounts'::regclass AND a.attname = 'verified_phone' AND i.indisunique AND i.indisvalid AND i.indisready AND i.indnkeyatts = 1 AND i.indpred IS NULL", &[]).await?.is_none() { return Ok(false); }
        if db.query_opt("SELECT 1 FROM pg_index WHERE indexrelid = to_regclass('public.courses_global_default_idx') AND indisunique AND indisvalid AND indisready AND indpred IS NOT NULL", &[]).await?.is_none() { return Ok(false); }
        let sync: i32 = db.query_one("SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = 'public'::regnamespace AND t.tgname = 'notify_workspace_changed' AND t.tgenabled IN ('O','A') AND c.relname IN ('app_accounts','teachers','students','courses','course_enrollments','events') AND to_regclass('public.grade_sync_receipts') IS NOT NULL", &[]).await?.get(0);
        let versions: i32 = db.query_one("SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE c.relnamespace = 'public'::regnamespace AND t.tgname = 'wartaq_edit_version' AND t.tgenabled IN ('O','A') AND c.relname IN ('students','courses','course_enrollments')", &[]).await?.get(0);
        db.query(
            "SELECT edit_time, wartaq_event_payload(payload, payload_packed, student_id, enrollment_id) FROM public.events LIMIT 0",
            &[],
        )
            .await?;
        db.query("SELECT students.qr_revision, students.deleted_at, qr_scan_sessions.last_student_id, qr_scan_sessions.link_nonce, qr_scan_sessions.link_hash, qr_scan_sessions.auto_approve, qr_scan_sessions.activated_by, qr_scan_sessions.activation_id, qr_pair_limits.attempts, qr_station_activity.review_of, qr_station_activity.auto_approved, qr_station_activity.scanned_by FROM students, qr_scan_sessions, qr_pair_limits, qr_station_activity LIMIT 0", &[]).await?;
        db.query("SELECT name_key, split_name_key, public.ashbal_student_name_qualifier(id, name, first_name, last_name, father_name, birth_year) FROM public.students LIMIT 0", &[]).await?;
        db.query(
            "SELECT personal_phone, father_phone, mother_phone, other_phone, other_phone_label, unspecified_phone FROM public.students LIMIT 0",
            &[],
        )
        .await?;
        db.query("SELECT id, auth_user_id, request_hash, applied FROM public.desktop_checkin_receipts LIMIT 0", &[]).await?;
        if crate::homework::installed(&db)
            .await
            .map_err(|_| "Homework schema lookup failed")?
        {
            db.query("SELECT o.family_note, o.personal_points, o.official_points, e.sequence, r.seen_sequence, p.candidate
                 FROM public.homework_occurrences o, public.homework_report_events e,
                 public.homework_read_receipts r, public.homework_program_proposals p LIMIT 0", &[]).await?;
        }
        db.query(
            "SELECT a.roster_provisioned, g.revision, s.id FROM public.app_accounts a, public.guardian_access g, public.guardian_students s LIMIT 0",
            &[],
        )
        .await?;
        db.query(
            "SELECT r.reviewer, m.operation_id, p.pending_contact_id
             FROM public.contact_reviewers r, public.contact_messages m,
                  public.direct_message_push_subscriptions p LIMIT 0",
            &[],
        )
        .await?;
        let roster_accounts: bool = db.query_one(
            "SELECT to_regprocedure('public.ashbal_provision_roster_student(uuid)') IS NOT NULL
                AND to_regprocedure('public.ashbal_provision_roster_teacher(uuid)') IS NOT NULL
                AND to_regprocedure('public.ashbal_replace_roster_identity(text)') IS NOT NULL
                AND to_regprocedure('public.ashbal_release_unused_roster_student(uuid,text)') IS NOT NULL
                AND to_regprocedure('public.ashbal_refresh_roster_sign_in(text[])') IS NOT NULL",
            &[],
        ).await?.get(0);
        db.query(
            "SELECT student_id, flag FROM public.student_flags LIMIT 0",
            &[],
        )
        .await?;
        db.query(
            "SELECT staff_subject, peer_subject, peer_is_student, author_subject, sequence, sender_name, body
             FROM public.direct_messages LIMIT 0",
            &[],
        )
        .await?;
        db.query(
            "SELECT owner_account_id, access_fingerprint, teacher_scope, revision, turn_serial, messages, context
             FROM public.assistant_chats LIMIT 0",
            &[],
        )
        .await?;
        db.query(
            "SELECT feedback_id, chat_id, observed_at, tools, features, rating
             FROM public.assistant_quality_events LIMIT 0",
            &[],
        )
        .await?;
        db.query(
            "SELECT session_number, turn_number FROM public.assistant_quality_review LIMIT 0",
            &[],
        )
        .await?;
        db.query(
            "SELECT settings.revision, settings.model, settings.effort, settings.mode, settings.fast_mode,
                    usage.date, usage.channel, usage.requests, usage.metered_requests,
                    usage.input_tokens, usage.output_tokens, usage.reasoning_tokens
             FROM public.assistant_model_settings settings, public.assistant_model_usage usage LIMIT 0",
            &[],
        )
        .await?;
        db.commit().await?;
        Ok(sync == 6 && versions == 3 && roster_accounts)
    }
    let ok = sanad_core::runtime::health_check(HEALTH_DEADLINE, check(pool)).await;
    (
        if ok {
            StatusCode::OK
        } else {
            StatusCode::SERVICE_UNAVAILABLE
        },
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({"ok": ok})),
    )
        .into_response()
}

pub(crate) async fn maintain(pool: Pool) {
    let mut timer = tokio::time::interval(Duration::from_secs(3600));
    loop {
        timer.tick().await;
        let result = async {
            let db = pool.get().await?;
            db.execute(
                "DELETE FROM telegram_conversation_turns WHERE received_at < now() - interval '3 days'",
                &[],
            )
            .await?;
            // Leave time for the last second of a proof's accepted clock window.
            db.execute(
                r#"DELETE FROM neon_auth.verification
                   WHERE (starts_with(identifier, 'dpop-proof:') AND "expiresAt" < now() - interval '1 minute')
                      OR (starts_with(identifier, $1) AND "expiresAt" <= now())"#,
                &[&crate::auth_telegram::PREFIX],
            )
            .await?;
            Ok::<(), Box<dyn std::error::Error + Send + Sync>>(())
        }
        .await;
        if result.is_err() {
            eprintln!("Database cleanup failed");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use deadpool_postgres::{Manager, Object};
    use sanad_core::database::retire_idle;
    use tokio_postgres::NoTls;

    #[tokio::test]
    #[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
    async fn idle_connections_can_expire_during_a_transaction_and_reopen() {
        let url = crate::test_support::database_url();
        let api = crate::api::create(
            &url,
            "http://localhost",
            "synthetic idle pool test signing secret".into(),
            None,
        )
        .unwrap();
        let pool = api.pool();
        let mut active = pool.get().await.unwrap();
        let transaction = active.transaction().await.unwrap();
        let first = pool.get().await.unwrap();
        let last = pool.get().await.unwrap();
        let last_id = Object::id(&last);
        drop(first);
        drop(last);
        retire_idle(pool, Duration::from_secs(120));
        assert_eq!(pool.status().available, 2);
        assert_eq!(Object::id(&pool.get().await.unwrap()), last_id);

        retire_idle(pool, Duration::ZERO);
        assert_eq!(pool.status().size, 1);
        transaction.query_one("SELECT 1", &[]).await.unwrap();
        transaction.commit().await.unwrap();
        drop(active);
        retire_idle(pool, Duration::ZERO);
        assert_eq!(pool.status().size, 0);
        assert_eq!(health(pool).await.status(), StatusCode::OK);
    }

    #[tokio::test]
    #[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
    async fn health_recovers_after_pool_checkout_times_out() {
        let url = crate::test_support::database_url();
        let pool = Pool::builder(Manager::new(url.parse().unwrap(), NoTls))
            .max_size(1)
            .build()
            .unwrap();
        let client = pool.get().await.unwrap();

        let unavailable =
            tokio::time::timeout(HEALTH_DEADLINE + Duration::from_secs(2), health(&pool))
                .await
                .expect("health exceeded its pool checkout deadline");
        assert_eq!(unavailable.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(unavailable.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(
            to_bytes(unavailable.into_body(), 128).await.unwrap(),
            r#"{"ok":false}"#,
        );

        drop(client);
        let ready = health(&pool).await;
        assert_eq!(ready.status(), StatusCode::OK);
        assert_eq!(ready.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(
            to_bytes(ready.into_body(), 128).await.unwrap(),
            r#"{"ok":true}"#,
        );
    }
}
