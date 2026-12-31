use super::*;
use crate::{mcp_http, oauth};
use axum::{body::to_bytes, routing::post};
use deadpool_postgres::{Manager, Runtime};
use tokio_postgres::NoTls;
use tower::ServiceExt;

const SECRET: &str = "synthetic auth outage signing secret";

#[tokio::test]
async fn requests_without_a_session_do_not_check_out_a_connection() {
    let api = create(
        "postgresql://127.0.0.1/unused",
        "http://localhost",
        SECRET.into(),
        None,
    )
    .unwrap();
    api.pool.close();
    let app = api.router();
    let session = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/auth/get-session")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(session.status(), StatusCode::OK);
    assert_eq!(to_bytes(session.into_body(), 128).await.unwrap(), "null");
    let notebook = app
        .oneshot(
            Request::builder()
                .uri("/api/notebook")
                .header("x-user-id", "synthetic-user")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(notebook.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn write_routes_require_a_single_matching_origin() {
    const ORIGIN: &str = "http://localhost";
    let api = create(
        "postgresql://127.0.0.1/unused",
        ORIGIN,
        "synthetic origin verification signing secret".into(),
        None,
    )
    .unwrap();
    api.pool.close();

    let app = api.router();
    for (origins, status) in [
        (vec![ORIGIN], StatusCode::UNAUTHORIZED),
        (vec![], StatusCode::FORBIDDEN),
        (vec![""], StatusCode::FORBIDDEN),
        (vec![ORIGIN, ORIGIN], StatusCode::FORBIDDEN),
        (vec![ORIGIN, "http://other.test"], StatusCode::FORBIDDEN),
    ] {
        let mut request = Request::builder().method(Method::POST).uri("/api/events");
        for origin in origins {
            request = request.header(header::ORIGIN, origin);
        }
        let response = app
            .clone()
            .oneshot(request.body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), status);
        if status == StatusCode::UNAUTHORIZED {
            assert_eq!(
                response.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
                ORIGIN
            );
        }
    }
}

#[tokio::test]
#[ignore = "requires a separate TEST_SESSION_OUTAGE_DATABASE_URL"]
async fn auth_outage_preserves_browser_and_mcp_sessions_and_allows_exact_write_retry() {
    // This test briefly locks the session table, so it needs a dedicated migrated test database.
    let url = std::env::var("TEST_SESSION_OUTAGE_DATABASE_URL")
        .expect("set a separate migrated session outage database");
    let (mut db, connection) = tokio_postgres::connect(&url, NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let ids = db
        .query_one(
            "SELECT gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text",
            &[],
        )
        .await
        .unwrap();
    let user: &str = ids.get(0);
    let student: &str = ids.get(1);
    let event: &str = ids.get(2);
    let host = format!("outage-{user}.localhost");
    let origin = format!("http://{host}");
    let resource = format!("{origin}/mcp");
    let bearer = format!("auth-outage-test-{user}");
    let token_hash = oauth::hash(bearer.as_bytes());

    db.execute(
        r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Original name', $1 || '@example.test')"#,
        &[&user],
    ).await.unwrap();
    db.execute(
        r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#,
        &[&user],
    ).await.unwrap();
    db.execute(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Outage test teacher', 'read_write')",
        &[&user],
    ).await.unwrap();
    db.execute(
        "INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, 'teacher', $1::text::uuid)",
        &[&user],
    ).await.unwrap();
    db.execute(
        "INSERT INTO students (id, name, teacher_id) VALUES ($1::text::uuid, 'Outage test student', $2::text::uuid)",
        &[&student, &user],
    ).await.unwrap();
    db.execute(
        r#"INSERT INTO neon_auth."oauthClient" ("clientId", "redirectUris") VALUES ($1, '[]')"#,
        &[&user],
    )
    .await
    .unwrap();
    db.execute(
        r#"INSERT INTO neon_auth."oauthResource" (identifier, name) VALUES ($1, 'Outage test MCP')"#,
        &[&resource],
    ).await.unwrap();
    db.execute(
        r#"INSERT INTO neon_auth."oauthAccessToken" (token, "clientId", "sessionId", "userId", scopes, resources, "createdAt", "expiresAt")
           SELECT $1, $2, id, "userId", '["mcp:read"]', jsonb_build_array($3::text), now(), now() + interval '1 hour'
           FROM neon_auth.session WHERE token = $2"#,
        &[&token_hash, &user, &resource],
    ).await.unwrap();

    let mut config: tokio_postgres::Config = url.parse().unwrap();
    config.options("-c lock_timeout=150ms");
    let pool = Pool::builder(Manager::new(config, NoTls))
        .runtime(Runtime::Tokio1)
        .build()
        .unwrap();
    let mut api = create(&url, &origin, SECRET.into(), None).unwrap();
    api.pool = pool.clone();
    let app = api.router().route(
        "/mcp",
        post({
            let pool = pool.clone();
            let origin = origin.clone();
            move |request| async move { mcp_http::public(&pool, &origin, None, None, request).await }
        }),
    );
    let cookie = auth_get_session::signed_cookie("session_token", user, SECRET, false, false);
    let browser = |path, expected, body: Option<Value>| {
        app.clone().oneshot(
            Request::builder()
                .method(if body.is_some() {
                    Method::POST
                } else {
                    Method::GET
                })
                .uri(path)
                .header(header::ORIGIN, &origin)
                .header("x-user-id", expected)
                .header(header::COOKIE, cookie.split(';').next().unwrap())
                .header(header::CONTENT_TYPE, "application/json")
                .body(body.map_or_else(Body::empty, |value| Body::from(value.to_string())))
                .unwrap(),
        )
    };
    let mcp = |token: &str| {
        app.clone().oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/mcp")
                .header(header::HOST, &host)
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .header(header::ACCEPT, "application/json, text/event-stream")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"jsonrpc":"2.0","id":1,"method":"ping"}"#))
                .unwrap(),
        )
    };
    let profile = || {
        browser(
            "/api/auth/update-user",
            user,
            Some(json!({"name":"Recovered name"})),
        )
    };
    let note = || {
        browser(
            "/api/student/sync",
            user,
            Some(json!({
                "accountId": user,
                "operation": {"kind":"note", "event": {"id":event, "actor":"Outage test teacher",
                    "clientTime":"2026-12-01T10:00:00.000Z", "receivedAt":"", "payload": {"kind":"note", "studentId":student,
                        "date":"2026-12-01", "text":"Saved after recovery", "tags":["test"]}}}
            })),
        )
    };
    let me = || browser("/api/me", user, None);
    let notebook = || browser("/api/notebook", user, None);
    let account = me().await.unwrap();
    assert_eq!(account.status(), StatusCode::OK);
    assert_eq!(account.headers()["x-ashbal-peers"], "1");
    assert_eq!(notebook().await.unwrap().status(), StatusCode::OK);
    assert_eq!(mcp(&bearer).await.unwrap().status(), StatusCode::OK);

    db.execute(
        r#"UPDATE neon_auth."oauthClient" SET "clientDiscoveryId"='cimd', "redirectUris"='{}' WHERE "clientId"=$1"#,
        &[&user],
    ).await.unwrap();
    let malformed_client = mcp(&bearer).await.unwrap();
    db.execute(
        r#"UPDATE neon_auth."oauthClient" SET "clientDiscoveryId"=NULL, "redirectUris"='[]' WHERE "clientId"=$1"#,
        &[&user],
    ).await.unwrap();
    assert_eq!(malformed_client.status(), StatusCode::SERVICE_UNAVAILABLE);
    assert!(
        malformed_client
            .headers()
            .get(header::WWW_AUTHENTICATE)
            .is_none()
    );

    let fault = db.transaction().await.unwrap();
    fault
        .batch_execute("LOCK TABLE neon_auth.session IN ACCESS EXCLUSIVE MODE")
        .await
        .unwrap();
    let responses = tokio::join!(me(), notebook(), note(), mcp(&bearer), profile());
    fault.rollback().await.unwrap();
    let paths = ["account", "notebook", "note sync", "MCP", "profile save"];
    let responses = [
        responses.0,
        responses.1,
        responses.2,
        responses.3,
        responses.4,
    ]
    .map(Result::unwrap);
    assert_eq!(
        responses.each_ref().map(Response::status),
        paths.map(|_| StatusCode::SERVICE_UNAVAILABLE),
        "outage status in {paths:?}"
    );
    for response in responses {
        assert!(response.headers().get(header::SET_COOKIE).is_none());
        assert!(response.headers().get(header::WWW_AUTHENTICATE).is_none());
    }

    let saved_name = || async {
        db.query_one(
            r#"SELECT name FROM neon_auth."user" WHERE id=$1::text::uuid"#,
            &[&user],
        )
        .await
        .unwrap()
        .get::<_, String>(0)
    };
    let note_count = || async {
        db.query_one(
            "SELECT count(*) FROM events WHERE id=$1::text::uuid",
            &[&event],
        )
        .await
        .unwrap()
        .get::<_, i64>(0)
    };
    assert_eq!(saved_name().await, "Original name");
    assert_eq!(note_count().await, 0);
    assert_eq!(me().await.unwrap().status(), StatusCode::OK);
    assert_eq!(notebook().await.unwrap().status(), StatusCode::OK);
    assert_eq!(mcp(&bearer).await.unwrap().status(), StatusCode::OK);
    assert_eq!(profile().await.unwrap().status(), StatusCode::OK);
    assert_eq!(saved_name().await, "Recovered name");
    for _ in 0..2 {
        let response = note().await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), 1024).await.unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(status, StatusCode::OK, "{body}");
        assert_eq!(body["kind"], "saved");
    }
    assert_eq!(note_count().await, 1);

    let wrong = browser("/api/me", student, None).await.unwrap();
    assert_eq!(wrong.status(), StatusCode::UNAUTHORIZED);
    db.execute(
        "UPDATE app_accounts SET active=false WHERE auth_user_id=$1",
        &[&user],
    )
    .await
    .unwrap();
    assert_eq!(me().await.unwrap().status(), StatusCode::FORBIDDEN);
    assert_eq!(mcp(&bearer).await.unwrap().status(), StatusCode::FORBIDDEN);
    db.execute(
        r#"UPDATE neon_auth.session SET "expiresAt"=now() - interval '1 hour' WHERE token=$1"#,
        &[&user],
    )
    .await
    .unwrap();
    assert_eq!(me().await.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert_eq!(profile().await.unwrap().status(), StatusCode::UNAUTHORIZED);
    let denied = mcp(&bearer).await.unwrap();
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
    assert!(
        denied.headers()[header::WWW_AUTHENTICATE]
            .to_str()
            .unwrap()
            .contains("invalid_token")
    );

    pool.close();
    for unavailable in [me().await, profile().await, mcp(&bearer).await].map(Result::unwrap) {
        assert_eq!(unavailable.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert!(
            unavailable
                .headers()
                .get(header::WWW_AUTHENTICATE)
                .is_none()
        );
        assert!(unavailable.headers().get(header::SET_COOKIE).is_none());
    }
}
