use super::*;
use axum::{
    Router,
    body::{Body, to_bytes},
};
use deadpool_postgres::{Manager, Pool, Runtime};
use serde_json::json;
use tokio_postgres::NoTls;
use tower::ServiceExt;

const PATH: &str = "/api/auth/oauth2/attendance-roster";

async fn get(app: &Router, query: &str, bearer: Option<&str>) -> (StatusCode, Value) {
    let mut request = Request::builder().uri(format!("{PATH}?{query}"));
    if let Some(bearer) = bearer {
        request = request.header(header::AUTHORIZATION, format!("Bearer {bearer}"));
    }
    let result = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(result.headers()[header::CACHE_CONTROL], "no-store");
    let status = result.status();
    let body = to_bytes(result.into_body(), 1024 * 1024).await.unwrap();
    let value = if status == StatusCode::OK {
        serde_json::from_slice(&body).unwrap()
    } else {
        assert!(body.is_empty());
        Value::Null
    };
    (status, value)
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn roster_requires_current_grant_and_returns_visible_active_students() {
    let url = crate::test_support::database_url();
    let pool = Pool::builder(Manager::new(url.parse().unwrap(), NoTls))
        .runtime(Runtime::Tokio1)
        .build()
        .unwrap();
    let db = pool.get().await.unwrap();
    let ids: Vec<String> = db
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,11))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let [
        user,
        first,
        second,
        walk_in,
        unassigned,
        inactive,
        course,
        hidden,
        closed,
        automatic,
        unknown,
    ] = ids.as_slice()
    else {
        unreachable!()
    };
    let origin = format!("http://desktop-roster-{user}.localhost");
    let resource = format!("{origin}/api/auth/oauth2/userinfo");
    let app = oauth::router(
        pool,
        origin.parse().unwrap(),
        "synthetic roster secret".into(),
        false,
    );
    let client = oauth_client::ATTENDANCE;
    let session = oauth::random_token().unwrap();
    let roster_token = oauth::random_token().unwrap();
    let profiles_token = oauth::random_token().unwrap();
    let roster_hash = oauth::hash(roster_token.as_bytes());
    let profiles_hash = oauth::hash(profiles_token.as_bytes());
    let scopes = json!(oauth_client::ATTENDANCE_CHECKIN_PROFILE_SCOPES);
    let profiles = json!(oauth_client::ATTENDANCE_PROFILE_SCOPES);
    let name = format!("Synthetic {user}");
    db.batch_execute(&format!(r#"
        INSERT INTO neon_auth."user" (id, name, email) VALUES ('{user}', 'Roster fixture', '{user}@example.test');
        INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ('{user}', '{session}', now() + interval '1 hour');
        INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ('{user}', '{user}', 'Roster teacher', 'read_write');
        INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ('{user}', 'teacher', '{user}');
        INSERT INTO students (id, name, first_name, last_name, father_name, teacher_id, active, whatsapp, birth_year) VALUES
          ('{first}', '{name}', 'Synthetic', '{user}', 'Parent One', '{user}', true, '+12025550123', 2014),
          ('{second}', '{name}', 'Synthetic', '{user}', 'Parent Two', '{user}', true, NULL, 2015),
          ('{walk_in}', 'Walk-in {user}', NULL, NULL, 'Private parent', '{user}', true, NULL, NULL),
          ('{unassigned}', 'Unassigned {user}', NULL, NULL, NULL, NULL, true, NULL, NULL),
          ('{inactive}', 'Inactive {user}', NULL, NULL, NULL, '{user}', false, NULL, NULL);
        INSERT INTO courses (id, name, open, requires_enrollment) VALUES
          ('{course}', 'Roster manual', true, true), ('{hidden}', 'Roster outside assignment', true, true),
          ('{closed}', 'Roster closed', false, false), ('{automatic}', 'Roster automatic', true, false);
        INSERT INTO course_enrollments (id, course_id, student_id, active) VALUES
          (gen_random_uuid(), '{course}', '{first}', true), (gen_random_uuid(), '{course}', '{second}', false),
          (gen_random_uuid(), '{course}', '{inactive}', true), (gen_random_uuid(), '{hidden}', '{unassigned}', true);
        INSERT INTO neon_auth."oauthClient"
          ("clientId", "redirectUris", "tokenEndpointAuthMethod", "applicationType", "grantTypes", "responseTypes", scopes, "requirePKCE")
          VALUES ('{client}', '["http://127.0.0.1/oauth/ashbal/callback"]', 'none', 'native',
            '["authorization_code"]', '["code"]', '["identity"]', true) ON CONFLICT DO NOTHING;
        INSERT INTO neon_auth."oauthResource" (identifier, name) VALUES ('{resource}', 'Roster fixture');
        INSERT INTO neon_auth."oauthClientResource" ("clientId", "resourceId") VALUES ('{client}', '{resource}');
        INSERT INTO neon_auth."oauthAccessToken" (token, "clientId", "sessionId", "userId", resources, "expiresAt", "createdAt", scopes)
          SELECT v.token, '{client}', s.id, s."userId", jsonb_build_array('{resource}'),
            now() + interval '5 minutes', now(), v.scopes::jsonb
          FROM neon_auth.session s CROSS JOIN (VALUES ('{roster_hash}', '{scopes}'), ('{profiles_hash}', '{profiles}')) v(token,scopes)
          WHERE s.token='{session}';
    "#)).await.unwrap();

    let query = format!("courseId={course}");
    let authorized = Some(roster_token.as_str());
    assert_eq!(get(&app, &query, None).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(
        get(&app, &query, Some("unknown-token")).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        get(&app, &query, Some(&profiles_token)).await.0,
        StatusCode::FORBIDDEN
    );
    for query in ["", "courseId=invalid", &format!("{query}&{query}")] {
        assert_eq!(
            get(&app, query, authorized).await.0,
            StatusCode::BAD_REQUEST
        );
    }
    for id in [hidden, closed, unknown] {
        assert_eq!(
            get(&app, &format!("courseId={id}"), authorized).await.0,
            StatusCode::NOT_FOUND
        );
    }

    let (status, teacher) = get(&app, &query, authorized).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(teacher["courseId"], *course);
    let rows = teacher["students"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    for (id, parent, enrolled) in [(first, "Parent One", true), (second, "Parent Two", false)] {
        assert!(
            rows.contains(&json!({"id": id, "name": name, "firstName": "Synthetic",
            "lastName": user, "nameQualifier": parent, "enrolled": enrolled}))
        );
    }
    assert!(
        rows.contains(&json!({"id": walk_in, "name": format!("Walk-in {user}"),
        "firstName": null, "lastName": null, "nameQualifier": null, "enrolled": false}))
    );

    let (status, automatic_roster) = get(&app, &format!("courseId={automatic}"), authorized).await;
    assert_eq!(status, StatusCode::OK);
    let automatic_rows = automatic_roster["students"].as_array().unwrap();
    assert_eq!(automatic_rows.len(), 3);
    assert!(automatic_rows.iter().all(|row| row["enrolled"] == false));
    let memberships: i64 = db
        .query_one(
            "SELECT count(*) FROM course_enrollments WHERE course_id=$1::text::uuid",
            &[automatic],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(memberships, 0);

    // The existing grant checks re-read access and assignments even when the bearer still lives.
    db.execute(
        "UPDATE students SET teacher_id=NULL WHERE id=$1::text::uuid",
        &[first],
    )
    .await
    .unwrap();
    let (status, withdrawn_only) = get(&app, &query, authorized).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(withdrawn_only["students"].as_array().unwrap().len(), 2);
    assert!(
        !withdrawn_only["students"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["id"] == *first)
    );

    for (update, expected) in [
        (format!("UPDATE teachers SET access_mode='read_only' WHERE id='{user}'"), StatusCode::FORBIDDEN),
        (format!("UPDATE teachers SET access_mode='read_write' WHERE id='{user}';
                  UPDATE app_accounts SET invitation_username='{user}', invitation_requires_setup=true WHERE auth_user_id='{user}'"), StatusCode::FORBIDDEN),
        // Use the phone-less profile so the role check runs with the original session.
        (format!("UPDATE app_accounts SET invitation_requires_setup=false, role='student', teacher_id=NULL, student_id='{second}' WHERE auth_user_id='{user}'"), StatusCode::FORBIDDEN),
        (format!("UPDATE app_accounts SET role='administrator', teacher_id='{user}', student_id=NULL WHERE auth_user_id='{user}';
                  UPDATE teachers SET access_mode='write_only' WHERE id='{user}'"), StatusCode::FORBIDDEN),
        (format!("UPDATE teachers SET access_mode='read_write' WHERE id='{user}'"), StatusCode::OK),
    ] {
        db.batch_execute(&update).await.unwrap();
        assert_eq!(get(&app, &query, authorized).await.0, expected);
    }

    let (status, admin) = get(&app, &format!("courseId={hidden}"), authorized).await;
    assert_eq!(status, StatusCode::OK);
    let rows = admin["students"].as_array().unwrap();
    assert!(
        rows.iter()
            .any(|row| row["id"] == *unassigned && row["enrolled"] == true)
    );
    assert!(
        rows.iter()
            .any(|row| row["id"] == *first && row["enrolled"] == false)
    );
    assert!(!rows.iter().any(|row| row["id"] == *inactive));
    assert_eq!(
        get(&app, &format!("courseId={closed}"), authorized).await.0,
        StatusCode::NOT_FOUND
    );

    db.execute(
        r#"UPDATE neon_auth."oauthAccessToken" SET "expiresAt"=now() WHERE token=$1"#,
        &[&roster_hash],
    )
    .await
    .unwrap();
    assert_eq!(
        get(&app, &query, authorized).await.0,
        StatusCode::UNAUTHORIZED
    );

    db.batch_execute(&format!(r#"
        DELETE FROM neon_auth."oauthAccessToken" WHERE "userId"='{user}';
        DELETE FROM neon_auth."oauthClientResource" WHERE "resourceId"='{resource}';
        DELETE FROM neon_auth."oauthResource" WHERE identifier='{resource}';
        DELETE FROM neon_auth.session WHERE "userId"='{user}';
        DELETE FROM neon_auth."user" WHERE id='{user}';
        DELETE FROM app_accounts WHERE auth_user_id='{user}';
        DELETE FROM course_enrollments WHERE course_id IN ('{course}','{hidden}','{closed}','{automatic}');
        DELETE FROM courses WHERE id IN ('{course}','{hidden}','{closed}','{automatic}');
        DELETE FROM students WHERE id IN ('{first}','{second}','{walk_in}','{unassigned}','{inactive}');
        DELETE FROM groups WHERE teacher_id='{user}';
        DELETE FROM teachers WHERE id='{user}';
    "#)).await.unwrap();
}
