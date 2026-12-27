use super::*;
use axum::{Router, body::Body, http::Method};
use deadpool_postgres::{Manager, Pool, Runtime};
use serde_json::Value;
use std::{future::poll_fn, time::Duration};
use tokio_postgres::{AsyncMessage, NoTls};
use tower::ServiceExt;

const PATH: &str = "/api/auth/oauth2/attendance-checkins";
const SECRET: &str = "synthetic check-in signing fixture";

async fn issue(app: &Router, origin: &str, user: &str, scope: &str) -> Value {
    let resource = format!("{origin}/api/auth/oauth2/userinfo");
    let redirect = "http://127.0.0.1:39147/oauth/ashbal/callback";
    let cookie =
        crate::auth_get_session::signed_cookie("session_token", user, SECRET, false, false);
    let cookie = cookie.split(';').next().unwrap();
    let verifier = oauth::random_token().unwrap();
    let query = url::form_urlencoded::Serializer::new(String::new())
        .extend_pairs([
            ("client_id", oauth_client::ATTENDANCE),
            ("response_type", "code"),
            ("redirect_uri", redirect),
            ("scope", scope),
            ("resource", &resource),
            ("state", "desktop-test"),
            ("code_challenge_method", "S256"),
            ("code_challenge", &oauth::hash(verifier.as_bytes())),
        ])
        .finish();
    let authorize = Request::builder()
        .uri(format!("/api/auth/oauth2/authorize?{query}"))
        .header(header::ACCEPT, "application/json")
        .header(header::COOKIE, cookie)
        .body(Body::empty())
        .unwrap();
    let prompt = app.clone().oneshot(authorize).await.unwrap();
    assert_eq!(prompt.status(), StatusCode::OK);
    let prompt: Value =
        serde_json::from_slice(&to_bytes(prompt.into_body(), 8192).await.unwrap()).unwrap();
    let destination = url::Url::parse(origin)
        .unwrap()
        .join(prompt["url"].as_str().unwrap())
        .unwrap();
    let consent = Request::builder()
        .method(Method::POST)
        .uri("/api/auth/oauth2/consent")
        .header(header::ORIGIN, origin)
        .header("x-user-id", user)
        .header(header::COOKIE, cookie)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .body(Body::from(
            json!({"accept":true,"oauth_query":destination.query().unwrap()}).to_string(),
        ))
        .unwrap();
    let approved = app.clone().oneshot(consent).await.unwrap();
    assert_eq!(approved.status(), StatusCode::OK);
    let approved: Value =
        serde_json::from_slice(&to_bytes(approved.into_body(), 8192).await.unwrap()).unwrap();
    let callback = url::Url::parse(approved["url"].as_str().unwrap()).unwrap();
    let code = callback
        .query_pairs()
        .find(|(key, _)| key == "code")
        .unwrap()
        .1;
    token(
        app,
        [
            ("grant_type", "authorization_code"),
            ("code", &code),
            ("redirect_uri", redirect),
            ("resource", &resource),
            ("code_verifier", &verifier),
        ],
    )
    .await
}

async fn token<const N: usize>(app: &Router, pairs: [(&str, &str); N]) -> Value {
    let response = machine_request(app, "/api/auth/oauth2/token", pairs).await;
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 2048).await.unwrap()).unwrap()
}

async fn machine_request<const N: usize>(
    app: &Router,
    path: &str,
    pairs: [(&str, &str); N],
) -> Response {
    let form = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("client_id", oauth_client::ATTENDANCE)
        .extend_pairs(pairs)
        .finish();
    let request = Request::builder()
        .method(Method::POST)
        .uri(path)
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body(Body::from(form))
        .unwrap();
    app.clone().oneshot(request).await.unwrap()
}

async fn post(app: &Router, token: Option<&str>, body: &Value) -> (StatusCode, Value) {
    post_at(app, token, PATH, body.to_string()).await
}

async fn post_at(
    app: &Router,
    token: Option<&str>,
    path: &str,
    body: String,
) -> (StatusCode, Value) {
    let mut request = Request::builder()
        .method("POST")
        .uri(path)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::from(body)).unwrap())
        .await
        .unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let status = response.status();
    let result = if status == StatusCode::OK {
        serde_json::from_slice(&to_bytes(response.into_body(), 128).await.unwrap()).unwrap()
    } else {
        Value::Null
    };
    (status, result)
}

const RESOLVE_PATH: &str = "/api/auth/oauth2/attendance-resolve";

async fn resolve_name(
    app: &Router,
    token: Option<&str>,
    course: &str,
    name: &str,
) -> (StatusCode, Value) {
    post_at(
        app,
        token,
        RESOLVE_PATH,
        json!({"courseId": course, "name": name}).to_string(),
    )
    .await
}

#[test]
fn resolve_validates_names_and_request_shape() {
    let course = "9f25e1bd-e013-4f69-be03-cef917705a39";
    let body = |name| json!({"courseId": course, "name": name}).to_string();
    assert_eq!(
        Resolve::parse(body("  Synthetic\u{a0}\t Name\n").as_bytes())
            .unwrap()
            .name,
        "Synthetic Name"
    );
    for name in [
        "",
        " \t\n",
        "Synthetic",
        "Synthetic Na\0me",
        &"x ".repeat(129),
    ] {
        assert!(Resolve::parse(body(name).as_bytes()).is_err());
    }
    for invalid in [
        "{",
        r#"{"courseId":"invalid","name":"Synthetic Name"}"#,
        r#"{"courseId":"9f25e1bd-e013-4f69-be03-cef917705a39","name":"Synthetic Name","extra":false}"#,
    ] {
        assert!(Resolve::parse(invalid.as_bytes()).is_err());
    }
}

async fn profile(app: &Router, token: Option<&str>, student: &str) -> (StatusCode, Value) {
    read_desktop(
        app,
        token,
        format!("attendance-profile?studentId={student}"),
    )
    .await
}

async fn dashboard(app: &Router, token: Option<&str>, course: &str) -> (StatusCode, Value) {
    read_desktop(
        app,
        token,
        format!("attendance-dashboard?courseId={course}"),
    )
    .await
}

async fn read_desktop(app: &Router, token: Option<&str>, path: String) -> (StatusCode, Value) {
    let mut request = Request::builder().uri(format!("/api/auth/oauth2/{path}"));
    if let Some(token) = token {
        request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let status = response.status();
    let body = to_bytes(response.into_body(), 1024).await.unwrap();
    (
        status,
        if body.is_empty() {
            Value::Null
        } else {
            serde_json::from_slice(&body).unwrap()
        },
    )
}

async fn notebook_read(app: &Router, user: &str, origin: &str, tag: Option<&str>) -> Response {
    let cookie =
        crate::auth_get_session::signed_cookie("session_token", user, SECRET, false, false);
    let mut request = Request::builder()
        .uri("/api/notebook")
        .header(header::ORIGIN, origin)
        .header("x-user-id", user)
        .header(header::COOKIE, cookie.split(';').next().unwrap());
    if let Some(tag) = tag {
        request = request.header(header::IF_NONE_MATCH, tag);
    }
    app.clone()
        .oneshot(request.body(Body::empty()).unwrap())
        .await
        .unwrap()
}

async fn browser_mark(app: &Router, user: &str, origin: &str, record: Value) {
    let cookie =
        crate::auth_get_session::signed_cookie("session_token", user, SECRET, false, false);
    let request = Request::builder()
        .method(Method::POST)
        .uri("/api/attendance/sync")
        .header(header::ORIGIN, origin)
        .header("x-user-id", user)
        .header(header::COOKIE, cookie.split(';').next().unwrap())
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({"accountId":user,"records":[record]}).to_string(),
        ))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 1024).await.unwrap()).unwrap();
    assert_eq!(body["outcomes"][0]["kind"], "saved");
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn desktop_grants_scope_profiles_and_protect_marks_and_retries() {
    let url = crate::test_support::database_url();
    let application_name = format!("checkins-{}", oauth::random_token().unwrap());
    let mut config: tokio_postgres::Config = url.parse().unwrap();
    config.application_name(&application_name);
    let pool = Pool::builder(Manager::new(config, NoTls))
        .runtime(Runtime::Tokio1)
        .max_size(4)
        .build()
        .unwrap();
    let db = pool.get().await.unwrap();
    let ids = db
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,14))",
            &[],
        )
        .await
        .unwrap()
        .get::<_, Vec<String>>(0);
    let [
        user,
        course,
        student,
        unassigned,
        mark,
        undo,
        repeat,
        web_mark,
        no_overwrite,
        protected_undo,
        later_checkin,
        hidden_course,
        withdrawn,
        inactive,
    ] = ids.as_slice()
    else {
        unreachable!()
    };
    let all_requests = vec![
        mark,
        undo,
        repeat,
        no_overwrite,
        protected_undo,
        later_checkin,
    ];
    let origin = format!("http://desktop-checkins-{user}.localhost");
    let resource = format!("{origin}/api/auth/oauth2/userinfo");
    let app = oauth::router(pool.clone(), origin.parse().unwrap(), SECRET.into(), false);
    let client = oauth_client::ATTENDANCE;
    db.execute(r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid,'Desktop test user',$1 || '@example.test')"#, &[user]).await.unwrap();
    db.execute(r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid,$1,now() + interval '1 hour')"#, &[user]).await.unwrap();
    db.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid,$1,'Desktop test teacher','read_write')", &[user]).await.unwrap();
    db.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1,'teacher',$1::text::uuid)", &[user]).await.unwrap();
    db.execute("INSERT INTO students (id, name, teacher_id) VALUES ($1::text::uuid, $1, $3::text::uuid),($2::text::uuid,$2,NULL)", &[student, unassigned, user]).await.unwrap();
    db.execute(
        "INSERT INTO courses (id, name, requires_enrollment) VALUES ($1::text::uuid,'Desktop check-in course',false)",
        &[course],
    )
    .await
    .unwrap();
    db.execute("INSERT INTO groups (id,course_id,name,teacher_id) VALUES ($1::text::uuid,$1::text::uuid,'Synthetic group',$2::text::uuid)", &[course,user]).await.unwrap();
    db.execute("UPDATE students SET whatsapp='+12025550123',father_name='Synthetic parent',birth_year=2015,group_id=$2::text::uuid WHERE id=$1::text::uuid", &[student,course]).await.unwrap();
    let browser_grant = issue(
        &app,
        &origin,
        user,
        &oauth_client::ATTENDANCE_PROFILE_SCOPES.join(" "),
    )
    .await;
    let scope = oauth_client::ATTENDANCE_CHECKIN_PROFILE_SCOPES.join(" ");
    let other_station = issue(&app, &origin, user, &scope).await;
    let granted = issue(&app, &origin, user, &scope).await;
    // The browser session can expire and be cleaned up while the station is idle.
    db.execute(
        r#"UPDATE neon_auth.session SET "expiresAt"=now() WHERE token=$1"#,
        &[user],
    )
    .await
    .unwrap();
    let refresh_token = granted["refresh_token"].as_str().unwrap();
    let retry = oauth::random_token().unwrap();
    let exchange = [
        ("grant_type", "refresh_token"),
        ("refresh_token", refresh_token),
        ("resource", &resource),
        ("desktop_retry", retry.as_str()),
    ];
    let rotated = token(&app, exchange).await;
    // Simulate losing the response and restarting from the last encrypted file.
    let recovered = token(&app, exchange).await;
    assert_eq!(rotated["refresh_token"], recovered["refresh_token"]);
    assert_ne!(rotated["access_token"], recovered["access_token"]);
    assert_eq!(rotated["scope"], scope);
    assert_ne!(rotated["refresh_token"].as_str().unwrap(), refresh_token);
    db.execute("DELETE FROM neon_auth.session WHERE token=$1", &[user])
        .await
        .unwrap();
    let persistent: bool = db
        .query_one(
            r#"SELECT NOT isfinite(r."expiresAt") AND NOT isfinite(s."expiresAt")
              FROM neon_auth."oauthRefreshToken" r JOIN neon_auth.session s ON s.id=r."sessionId"
             WHERE r.token=$1"#,
            &[&oauth::hash(
                rotated["refresh_token"].as_str().unwrap().as_bytes(),
            )],
        )
        .await
        .unwrap()
        .get(0);
    assert!(persistent);
    assert_eq!(rotated["expires_in"], 300);
    let token = rotated["access_token"].as_str().unwrap();
    assert_eq!(profile(&app, Some(token), student).await.0, StatusCode::OK);
    assert_eq!(
        profile(&app, browser_grant["access_token"].as_str(), student)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );

    // Revoking one installation leaves the other signed in.
    let sign_out = machine_request(
        &app,
        "/api/auth/oauth2/revoke",
        [
            ("token_type_hint", "refresh_token"),
            ("token", other_station["refresh_token"].as_str().unwrap()),
        ],
    )
    .await;
    assert_eq!(sign_out.status(), StatusCode::OK);
    assert_eq!(
        profile(&app, other_station["access_token"].as_str(), student)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(profile(&app, Some(token), student).await.0, StatusCode::OK);

    // Restore the browser and its scoped grants for the remaining web comparisons.
    db.execute(r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid,$1,now() + interval '1 hour')"#, &[user]).await.unwrap();
    let replayed = issue(&app, &origin, user, &scope).await;
    let mut replay = exchange;
    replay[1].1 = replayed["refresh_token"].as_str().unwrap();
    let rotated_again = self::token(&app, replay).await;
    let wrong_key = oauth::random_token().unwrap();
    replay[3].1 = &wrong_key;
    assert_eq!(
        machine_request(&app, "/api/auth/oauth2/token", replay)
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        profile(&app, rotated_again["access_token"].as_str(), student)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    let read = issue(&app, &origin, user, "identity attendance:courses").await;
    let identity = issue(&app, &origin, user, "identity").await;
    let fingerprints = issue(
        &app,
        &origin,
        user,
        "identity attendance:courses attendance:fingerprints",
    )
    .await;
    let previous = issue(
        &app,
        &origin,
        user,
        &oauth_client::ATTENDANCE_CHECKIN_SCOPES.join(" "),
    )
    .await;
    let profiles = issue(
        &app,
        &origin,
        user,
        &oauth_client::ATTENDANCE_PROFILE_SCOPES.join(" "),
    )
    .await;
    let missing = (StatusCode::OK, json!({"studentId":null}));
    let student_name = format!("Synthetic {student}");
    let other_name = format!("Synthetic {unassigned}");
    db.execute(
        "UPDATE students SET name=$2 WHERE id=$1::text::uuid",
        &[student, &format!(" Synthetic\u{a0}\t{student} ")],
    )
    .await
    .unwrap();
    db.execute(
        "UPDATE students SET name=$2 WHERE id=$1::text::uuid",
        &[unassigned, &other_name],
    )
    .await
    .unwrap();
    assert_eq!(
        resolve_name(&app, None, course, &student_name).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        resolve_name(&app, Some("invalid"), course, &student_name)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    for grant in [&read, &identity, &previous, &profiles, &fingerprints] {
        assert_eq!(
            resolve_name(&app, grant["access_token"].as_str(), course, &student_name)
                .await
                .0,
            StatusCode::FORBIDDEN
        );
    }
    assert_eq!(
        resolve_name(
            &app,
            Some(token),
            course,
            &format!("\tSynthetic  {student}\n")
        )
        .await,
        (StatusCode::OK, json!({"studentId":student}))
    );
    assert_eq!(
        resolve_name(&app, Some(token), course, &student_name.to_lowercase()).await,
        missing
    );
    assert_eq!(
        resolve_name(&app, Some(token), course, &other_name).await,
        missing
    );
    assert_eq!(
        resolve_name(&app, Some(token), mark, &student_name).await,
        missing
    );
    assert_eq!(
        resolve_name(&app, Some(token), course, &"x ".repeat(1024))
            .await
            .0,
        StatusCode::PAYLOAD_TOO_LARGE
    );
    db.execute(
        "UPDATE students SET name=$2 WHERE id=$1::text::uuid",
        &[unassigned, &student_name],
    )
    .await
    .unwrap();
    assert_eq!(
        resolve_name(&app, Some(token), course, &student_name).await,
        missing
    );
    db.execute(
        "UPDATE students SET name=$2 WHERE id=$1::text::uuid",
        &[unassigned, &other_name],
    )
    .await
    .unwrap();
    assert!(
        !db.query_one(
            "SELECT EXISTS(SELECT 1 FROM course_enrollments WHERE course_id=$1::text::uuid)
             OR EXISTS(SELECT 1 FROM events WHERE student_id=$2::text::uuid)
             OR EXISTS(SELECT 1 FROM desktop_checkin_receipts WHERE auth_user_id=$3::text::uuid)",
            &[course, student, user],
        )
        .await
        .unwrap()
        .get::<_, bool>(0)
    );
    let profile_token = profiles["access_token"].as_str();
    let course_token = read["access_token"].as_str();
    let empty = (StatusCode::OK, json!({"days":[]}));
    assert_eq!(
        dashboard(&app, None, course).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        dashboard(&app, identity["access_token"].as_str(), course)
            .await
            .0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        dashboard(&app, course_token, "malformed").await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        dashboard(&app, course_token, mark).await.0,
        StatusCode::NOT_FOUND
    );
    for grant in [&read, &previous, &profiles, &fingerprints, &rotated] {
        assert_eq!(
            dashboard(&app, grant["access_token"].as_str(), course).await,
            empty
        );
    }
    let expected_profile = json!({"whatsapp":"+12025550123","fatherName":"Synthetic parent","birthYear":2015,"group":"Synthetic group","teacherName":"Desktop test teacher"});
    assert_eq!(
        profile(&app, None, student).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        profile(&app, read["access_token"].as_str(), student)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        profile(&app, previous["access_token"].as_str(), student)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        profile(&app, profile_token, "malformed").await.0,
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        profile(&app, profile_token, unassigned).await,
        (StatusCode::NOT_FOUND, Value::Null)
    );
    assert_eq!(
        profile(&app, profile_token, course).await,
        (StatusCode::NOT_FOUND, Value::Null)
    );
    assert_eq!(
        profile(&app, profile_token, student).await,
        (StatusCode::OK, expected_profile.clone())
    );
    assert_eq!(
        profile(&app, Some(token), student).await,
        (StatusCode::OK, expected_profile)
    );

    let first = json!({"id":mark, "courseId":course, "studentId":student, "date":"2026-03-11", "at":"2026-03-10T21:05:00.000Z"});
    assert_eq!(post(&app, None, &first).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(
        post(&app, read["access_token"].as_str(), &first).await.0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        post(&app, profile_token, &first).await.0,
        StatusCode::FORBIDDEN
    );
    let submit = |body: Value| {
        let app = &app;
        async move { post(app, Some(token), &body).await }
    };
    let mut other = first.clone();
    other["studentId"] = json!(unassigned);
    assert_eq!(submit(other).await.0, StatusCode::UNPROCESSABLE_ENTITY);
    let mut wrong_day = first.clone();
    wrong_day["date"] = json!("2026-03-10");
    assert_eq!(submit(wrong_day).await.0, StatusCode::BAD_REQUEST);

    let web = crate::api::create(&url, &origin, SECRET.into(), None)
        .unwrap()
        .router();
    let before = notebook_read(&web, user, &origin, None).await;
    assert_eq!(before.status(), StatusCode::OK);
    let previous_tag = before.headers()[header::ETAG].to_str().unwrap().to_owned();

    let (listener, mut listener_connection) = tokio_postgres::connect(&url, NoTls).await.unwrap();
    let (send_notification, mut notifications) = tokio::sync::mpsc::unbounded_channel();
    let watch = tokio::spawn(async move {
        while let Some(Ok(message)) = poll_fn(|cx| listener_connection.poll_message(cx)).await {
            if let AsyncMessage::Notification(notice) = message
                && notice.channel() == "wartaq_workspace_changed"
                && notice.payload() == "ledger"
                && send_notification.send(notice.process_id()).is_err()
            {
                break;
            }
        }
    });
    listener
        .batch_execute("LISTEN wartaq_workspace_changed")
        .await
        .unwrap();
    let synced = (StatusCode::OK, json!({"status":"synced"}));
    let unchanged = (StatusCode::OK, json!({"status":"unchanged"}));
    let concurrent = tokio::join!(
        post(&app, previous["access_token"].as_str(), &first),
        submit(first.clone())
    );
    assert_eq!(concurrent, (synced.clone(), synced.clone()));
    assert_eq!(
        dashboard(&app, course_token, course).await,
        (
            StatusCode::OK,
            json!({"days":[{"date":"2026-03-11","count":1}]})
        )
    );
    let checkin_connections = db
        .query_one(
            "SELECT array(SELECT pid FROM pg_stat_activity WHERE application_name=$1)",
            &[&application_name],
        )
        .await
        .unwrap()
        .get::<_, Vec<i32>>(0);
    tokio::time::timeout(Duration::from_secs(5), async {
        while !checkin_connections.contains(&notifications.recv().await.unwrap()) {}
    })
    .await
    .expect("desktop check-in must publish a ledger notification");
    drop(listener);
    watch.abort();
    let refreshed = notebook_read(&web, user, &origin, Some(&previous_tag)).await;
    assert_eq!(refreshed.status(), StatusCode::OK);
    assert_ne!(refreshed.headers()[header::ETAG], previous_tag);
    let snapshot: Value =
        serde_json::from_slice(&to_bytes(refreshed.into_body(), 2_000_000).await.unwrap()).unwrap();
    assert!(
        snapshot["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|event| { event["id"] == *mark && event["payload"]["status"] == "present" })
    );
    let mut conflict = first.clone();
    conflict["at"] = json!("2026-03-10T21:06:00.000Z");
    assert_eq!(submit(conflict).await.0, StatusCode::CONFLICT);

    let mut repeated = first.clone();
    repeated["id"] = json!(repeat);
    assert_eq!(submit(repeated.clone()).await, unchanged);
    let mut reverse = first.clone();
    reverse["id"] = json!(undo);
    reverse["undoOf"] = json!(mark);
    assert_eq!(submit(reverse.clone()).await, synced);
    assert_eq!(submit(reverse).await, synced);
    assert_eq!(submit(repeated).await, unchanged);
    assert_eq!(dashboard(&app, course_token, course).await, empty);

    let enrollment = db.query_one("SELECT id::text FROM course_enrollments WHERE course_id=$1::text::uuid AND student_id=$2::text::uuid", &[course, student]).await.unwrap().get::<_, String>(0);
    let mut later = first.clone();
    later["id"] = json!(later_checkin);
    later["at"] = json!("2026-03-11T03:01:00.000Z");
    assert_eq!(submit(later).await, synced);
    let manual = json!({"kind":"attendance", "studentId":student, "enrollmentId":enrollment, "date":first["date"], "status":"absent"});
    browser_mark(&web, user, &origin, json!({
        "expectedEventId":later_checkin, "event":{
                "id":web_mark, "actor":"Desktop test teacher", "clientTime":"2026-03-11T04:00:00.000Z",
                "receivedAt":"2026-03-11T04:00:00.000Z", "payload":manual
        }
    })).await;
    assert_eq!(
        dashboard(&app, course_token, course).await,
        (
            StatusCode::OK,
            json!({"days":[{"date":"2026-03-11","count":0}]})
        )
    );
    let mut checkin = first.clone();
    checkin["id"] = json!(no_overwrite);
    assert_eq!(submit(checkin.clone()).await, unchanged);
    let mut undo_changed = checkin;
    undo_changed["id"] = json!(protected_undo);
    undo_changed["undoOf"] = json!(later_checkin);
    assert_eq!(submit(undo_changed).await, unchanged);

    let rows = db.query("SELECT id::text, payload->>'kind', payload->>'status' FROM events WHERE student_id=$1::text::uuid ORDER BY sequence", &[student]).await.unwrap();
    let stored: Vec<(&str, &str, Option<&str>)> = rows
        .iter()
        .map(|row| (row.get(0), row.get(1), row.get(2)))
        .collect();
    assert_eq!(
        stored,
        vec![
            (mark.as_str(), "attendance", Some("present")),
            (undo.as_str(), "reversal", None),
            (later_checkin.as_str(), "attendance", Some("present")),
            (web_mark.as_str(), "attendance", Some("absent"))
        ]
    );

    db.execute(
        "INSERT INTO courses (id,name,requires_enrollment) VALUES ($1::text::uuid,'Hidden desktop course',true)",
        &[hidden_course],
    )
    .await
    .unwrap();
    db.execute("INSERT INTO students (id,name,teacher_id,active) VALUES ($1::text::uuid,$1,$3::text::uuid,true),($2::text::uuid,$2,$3::text::uuid,false)", &[withdrawn,inactive,user]).await.unwrap();
    db.execute(
        "INSERT INTO course_enrollments (id,course_id,student_id,active) VALUES
          (gen_random_uuid(),$1::text::uuid,$2::text::uuid,true),
          (gen_random_uuid(),$3::text::uuid,$2::text::uuid,true),
          (gen_random_uuid(),$1::text::uuid,$4::text::uuid,false),
          (gen_random_uuid(),$1::text::uuid,$5::text::uuid,true)",
        &[course, unassigned, hidden_course, withdrawn, inactive],
    )
    .await
    .unwrap();
    db.execute(
        "INSERT INTO events (id,teacher_id,student_id,enrollment_id,actor,client_time,payload)
         SELECT gen_random_uuid(),$1::text::uuid,ce.student_id,ce.id,'Synthetic ledger fixture',now(),
                jsonb_build_object('kind','attendance','studentId',ce.student_id,'enrollmentId',ce.id,'date',d.day,'status',d.status)
         FROM course_enrollments ce JOIN (VALUES
           (1,$2::text::uuid,'2026-03-11','early'),(2,$3::text::uuid,'2026-03-11','present'),(3,$4::text::uuid,'2026-03-11','present'),
           (4,$5::text::uuid,'2099-12-31','present'),(5,$5::text::uuid,'2026-03-12','present'),(6,$5::text::uuid,'2026-03-12',NULL)
         ) AS d(sequence,student_id,day,status) ON d.student_id=ce.student_id
         WHERE ce.course_id=$6::text::uuid ORDER BY d.sequence",
        &[user,unassigned,withdrawn,inactive,student,course],
    ).await.unwrap();
    db.execute(
        "INSERT INTO events (id,teacher_id,student_id,enrollment_id,actor,client_time,payload)
         SELECT gen_random_uuid(),$1::text::uuid,$2::text::uuid,$3::text::uuid,'Synthetic older mark',now(),
                jsonb_build_object('kind','attendance','studentId',$2,'enrollmentId',$3,'date',to_char(d,'YYYY-MM-DD'),
                                   'status',CASE WHEN extract(day FROM d) = 15 THEN 'late' ELSE 'excused' END)
         FROM generate_series(date '2026-02-01', date '2026-02-15', interval '1 day') d",
        &[user,student,&enrollment],
    ).await.unwrap();
    let mut expected_days: Vec<_> = (3..=15)
        .map(|day| json!({"date":format!("2026-02-{day:02}"),"count":usize::from(day == 15)}))
        .collect();
    expected_days.push(json!({"date":"2026-03-11","count":0}));
    assert_eq!(
        dashboard(&app, course_token, course).await,
        (StatusCode::OK, json!({"days":expected_days}))
    );
    assert_eq!(
        dashboard(&app, course_token, hidden_course).await.0,
        StatusCode::NOT_FOUND
    );
    db.execute(
        "UPDATE app_accounts SET role='administrator' WHERE auth_user_id=$1",
        &[user],
    )
    .await
    .unwrap();
    expected_days.last_mut().unwrap()["count"] = json!(1);
    assert_eq!(
        dashboard(&app, course_token, course).await,
        (StatusCode::OK, json!({"days":expected_days}))
    );
    assert_eq!(dashboard(&app, course_token, hidden_course).await, empty);
    db.execute(
        "UPDATE app_accounts SET role='teacher' WHERE auth_user_id=$1",
        &[user],
    )
    .await
    .unwrap();
    db.execute(
        "UPDATE courses SET open=false WHERE id=$1::text::uuid",
        &[course],
    )
    .await
    .unwrap();
    assert_eq!(
        resolve_name(&app, Some(token), course, &student_name).await,
        missing
    );
    assert_eq!(
        dashboard(&app, course_token, course).await.0,
        StatusCode::NOT_FOUND
    );
    db.execute(
        "UPDATE courses SET open=true WHERE id=$1::text::uuid",
        &[course],
    )
    .await
    .unwrap();

    db.execute(
        "UPDATE teachers SET access_mode='read_only' WHERE id=$1::text::uuid",
        &[user],
    )
    .await
    .unwrap();
    assert_eq!(
        resolve_name(&app, Some(token), course, &student_name)
            .await
            .0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(submit(first.clone()).await.0, StatusCode::FORBIDDEN);
    assert_eq!(
        profile(&app, profile_token, student).await.0,
        StatusCode::OK
    );
    db.execute(
        r#"DELETE FROM neon_auth.session WHERE "userId"=$1::text::uuid"#,
        &[user],
    )
    .await
    .unwrap();
    assert_eq!(submit(first).await.0, StatusCode::UNAUTHORIZED);
    assert_eq!(
        dashboard(&app, course_token, course).await.0,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        profile(&app, profile_token, student).await.0,
        StatusCode::UNAUTHORIZED
    );

    db.execute(
        "DELETE FROM desktop_checkin_receipts WHERE id::text=ANY($1)",
        &[&all_requests],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM events WHERE student_id::text=ANY($1)",
        &[&vec![student, unassigned, withdrawn, inactive]],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM course_enrollments WHERE course_id::text=ANY($1)",
        &[&vec![course, hidden_course]],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM students WHERE id::text=ANY($1)",
        &[&vec![student, unassigned, withdrawn, inactive]],
    )
    .await
    .unwrap();
    db.execute("DELETE FROM groups WHERE id=$1::text::uuid", &[course])
        .await
        .unwrap();
    db.execute(
        "DELETE FROM courses WHERE id::text=ANY($1)",
        &[&vec![course, hidden_course]],
    )
    .await
    .unwrap();
    db.execute("DELETE FROM app_accounts WHERE auth_user_id=$1", &[user])
        .await
        .unwrap();
    db.execute(
        "DELETE FROM groups WHERE teacher_id=$1::text::uuid",
        &[user],
    )
    .await
    .unwrap();
    db.execute("DELETE FROM teachers WHERE id=$1::text::uuid", &[user])
        .await
        .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."oauthAccessToken" WHERE "userId"=$1::text::uuid"#,
        &[user],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."oauthRefreshToken" WHERE "userId"=$1::text::uuid"#,
        &[user],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."oauthConsent" WHERE "userId"=$1::text::uuid"#,
        &[user],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id=$1::text::uuid"#,
        &[user],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."oauthClientResource" WHERE "clientId"=$1 AND "resourceId"=$2"#,
        &[&client, &resource],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."oauthResource" WHERE identifier=ANY($1)"#,
        &[&vec![resource, format!("{origin}/mcp")]],
    )
    .await
    .unwrap();
}
