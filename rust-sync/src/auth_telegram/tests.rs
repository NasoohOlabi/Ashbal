use super::*;
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
    response::Response,
};
use ring::signature::{Ed25519KeyPair, KeyPair};
use serde_json::{Value, json};
use tower::ServiceExt;

const BOT_ID: u64 = 9_000_000_001;
const ACTOR: u64 = 9_000_000_002;
const ORIGIN: &str = "https://ashbal.example.test";
const WORKER_SECRET: &str = "synthetic-web-sign-in-worker";
const PHONE: &str = "+12025550180";

fn bot() -> (Bot, Ed25519KeyPair) {
    let signer = Ed25519KeyPair::from_seed_unchecked(&[7; 32]).unwrap();
    let bot = Bot {
        id: BOT_ID,
        key: signer.public_key().as_ref().try_into().unwrap(),
    };
    (bot, signer)
}

fn init_data(signer: &Ed25519KeyPair, actor: u64, date: u64) -> String {
    let user = json!({"id":actor,"first_name":"Synthetic + Person"}).to_string();
    let check = format!("{BOT_ID}:WebAppData\nauth_date={date}\nquery_id=launch\nuser={user}");
    let signature = URL_SAFE_NO_PAD.encode(signer.sign(check.as_bytes()));
    url::form_urlencoded::Serializer::new(String::new())
        .append_pair("user", &user)
        .append_pair("signature", &signature)
        .append_pair("query_id", "launch")
        .append_pair("auth_date", &date.to_string())
        .append_pair("hash", "ignored")
        .finish()
}

#[test]
fn init_data_binds_actor_bot_and_freshness_to_the_signed_fields() {
    let (bot, signer) = bot();
    let now = 1_800_000_000;
    let data = init_data(&signer, ACTOR, now);
    assert_eq!(bot.verify(&data, now), Some(ACTOR));
    assert_eq!(bot.verify(&data, now + 301), None);
    assert_eq!(bot.verify(&data, now - 6), None);
    assert_eq!(
        Bot {
            id: BOT_ID + 1,
            ..bot
        }
        .verify(&data, now),
        None
    );
    assert_eq!(
        Bot {
            key: TELEGRAM_PRODUCTION_KEY,
            ..bot
        }
        .verify(&data, now),
        None
    );
    assert_eq!(
        bot.verify(&data.replace("query_id=launch", "query_id=edited"), now),
        None
    );
    assert_eq!(bot.verify(&format!("{data}&auth_date={now}"), now), None);
    assert_eq!(bot.verify(&format!("{data}&%68ash=duplicate"), now), None);
    assert_eq!(
        bot.verify(&format!("{data}&key%0Auser=ambiguous"), now),
        None
    );
}

async fn request(router: &Router, path: &str, headers: (&str, &str), value: Value) -> Response {
    let response = router
        .clone()
        .oneshot(
            Request::post(path)
                .header(headers.0, headers.1)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(value.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    response
}

async fn browser(router: &Router, value: Value) -> Response {
    request(
        router,
        "/api/auth/sign-in/telegram",
        ("origin", ORIGIN),
        value,
    )
    .await
}

async fn json_body(response: Response) -> Value {
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    serde_json::from_slice(&to_bytes(response.into_body(), 8192).await.unwrap()).unwrap()
}

fn clock() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

async fn start(router: &Router, signer: &Ed25519KeyPair, actor: u64) -> Response {
    browser(
        router,
        json!({"action":"begin","initData":init_data(signer, actor, clock())}),
    )
    .await
}

async fn attempt(response: Response) -> String {
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(
        response
            .headers()
            .get_all(header::SET_COOKIE)
            .iter()
            .count(),
        0
    );
    json_body(response).await["attempt"]
        .as_str()
        .unwrap()
        .to_owned()
}

async fn share(router: &Router, actor: u64, phone: &str, date: u64) -> bool {
    let response = request(
        router,
        "/api/telegram/web-sign-in",
        ("authorization", &format!("Bearer {WORKER_SECRET}")),
        json!({"telegramUserId":actor.to_string(),"phone":phone,"messageDate":date}),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    json_body(response).await["accepted"].as_bool().unwrap()
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn signed_telegram_route_issues_session_once_for_an_eligible_verified_phone() {
    let url = crate::test_support::database_url();
    let (bot, signer) = bot();
    let api = crate::api::create(
        &url,
        ORIGIN,
        "synthetic-web-sign-in-auth-secret".into(),
        Some(WORKER_SECRET.into()),
    )
    .unwrap()
    .with_telegram_bot(bot);
    let router = api.router();
    for path in ["/api/auth/sign-in/telegram", "/api/telegram/web-sign-in"] {
        let rejected = router
            .clone()
            .oneshot(Request::get(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(rejected.status(), StatusCode::METHOD_NOT_ALLOWED);
        assert_eq!(rejected.headers()[header::CACHE_CONTROL], "no-store");
    }
    let db = api.pool().get().await.unwrap();
    let ids = db
        .query_one(
            "SELECT gen_random_uuid()::text, gen_random_uuid()::text",
            &[],
        )
        .await
        .unwrap();
    let user_id: &str = ids.get(0);
    let student_id: &str = ids.get(1);
    db.execute(r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Synthetic Telegram identity', $1 || '@example.test')"#, &[&user_id]).await.unwrap();
    db.execute("INSERT INTO students (id, name, whatsapp) VALUES ($1::text::uuid, 'Synthetic Telegram student', $2)", &[&student_id, &"+12025550181"]).await.unwrap();
    db.execute("INSERT INTO app_accounts (auth_user_id, role, student_id, verified_phone) VALUES ($1, 'student', $2::text::uuid, $3)", &[&user_id, &student_id, &PHONE]).await.unwrap();

    let denied = request(
        &router,
        "/api/auth/sign-in/telegram",
        ("origin", "https://other.example.test"),
        json!({"action":"begin","initData":init_data(&signer, ACTOR, clock())}),
    )
    .await;
    assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    let denied = request(
        &router,
        "/api/telegram/web-sign-in",
        ("authorization", "Bearer wrong"),
        json!({"telegramUserId":ACTOR.to_string(),"phone":PHONE,"messageDate":clock()}),
    )
    .await;
    assert_eq!(denied.status(), StatusCode::UNAUTHORIZED);
    assert!(!share(&router, ACTOR, PHONE, clock()).await);

    let (one, two) = tokio::join!(
        start(&router, &signer, ACTOR),
        start(&router, &signer, ACTOR)
    );
    let (success, conflict) = if one.status().is_success() {
        (one, two)
    } else {
        (two, one)
    };
    assert_eq!(conflict.status(), StatusCode::CONFLICT);
    let proof = attempt(success).await;
    let stored = db
        .query_one(
            "SELECT value FROM neon_auth.verification WHERE identifier = $1",
            &[&bot.identifier(ACTOR)],
        )
        .await
        .unwrap();
    assert_eq!(
        stored.get::<_, String>(0),
        telegram_student::hash(proof.split_once('.').unwrap().1.as_bytes()),
    );
    let finish = json!({"action":"finish","attempt":proof});
    assert_eq!(
        browser(&router, finish.clone()).await.status(),
        StatusCode::ACCEPTED
    );
    assert!(!share(&router, ACTOR + 1, PHONE, clock()).await);
    assert!(!share(&router, ACTOR, PHONE, clock() - 3).await);
    assert!(!share(&router, ACTOR, PHONE, clock() + 10).await);
    assert!(share(&router, ACTOR, PHONE.trim_start_matches('+'), clock()).await);
    assert!(!share(&router, ACTOR, "+12025550181", clock()).await);

    let (one, two) = tokio::join!(browser(&router, finish.clone()), browser(&router, finish));
    let (success, replay) = if one.status().is_success() {
        (one, two)
    } else {
        (two, one)
    };
    assert_eq!(success.status(), StatusCode::OK);
    assert_eq!(replay.status(), StatusCode::UNAUTHORIZED);
    let cookies: Vec<_> = success
        .headers()
        .get_all(header::SET_COOKIE)
        .iter()
        .map(|cookie| cookie.to_str().unwrap())
        .collect();
    assert_eq!(cookies.len(), 2);
    assert!(cookies[1].starts_with("__Secure-device-session-"));
    let cookie = cookies[0];
    assert!(cookie.starts_with("__Secure-better-auth.session_token="));
    assert!(cookie.ends_with("; HttpOnly; SameSite=Lax; Secure"));
    let session = router
        .clone()
        .oneshot(
            Request::get("/api/auth/get-session")
                .header(header::COOKIE, cookie.split(';').next().unwrap())
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(session.status(), StatusCode::OK);
    assert_eq!(json_body(session).await["user"]["id"], user_id);
    assert_eq!(json_body(success).await, json!({"ok":true}));

    let proof = attempt(start(&router, &signer, ACTOR + 1).await).await;
    let roster_only = "+12025550181";
    assert!(share(&router, ACTOR + 1, roster_only, clock()).await);
    assert_eq!(
        browser(&router, json!({"action":"finish","attempt":proof}))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );

    db.execute(
        "UPDATE app_accounts SET invitation_requires_setup = true WHERE auth_user_id = $1",
        &[&user_id],
    )
    .await
    .unwrap();
    let proof = attempt(start(&router, &signer, ACTOR + 2).await).await;
    assert!(share(&router, ACTOR + 2, PHONE, clock()).await);
    assert_eq!(
        browser(&router, json!({"action":"finish","attempt":proof}))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );

    db.execute("UPDATE app_accounts SET invitation_requires_setup = false, invitation_request_id = gen_random_uuid() WHERE auth_user_id = $1", &[&user_id]).await.unwrap();
    db.execute(r#"INSERT INTO neon_auth.account ("accountId", "providerId", "userId") VALUES ($1, 'credential', $1::text::uuid)"#, &[&user_id]).await.unwrap();
    let proof = attempt(start(&router, &signer, ACTOR + 5).await).await;
    assert!(share(&router, ACTOR + 5, PHONE, clock()).await);
    assert_eq!(
        browser(&router, json!({"action":"finish","attempt":proof}))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );

    let proof = attempt(start(&router, &signer, ACTOR + 3).await).await;
    assert!(share(&router, ACTOR + 3, PHONE, clock()).await);
    db.execute("UPDATE app_accounts SET invitation_requires_setup = false, active = false WHERE auth_user_id = $1", &[&user_id]).await.unwrap();
    assert_eq!(
        browser(&router, json!({"action":"finish","attempt":proof}))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );

    let proof = attempt(start(&router, &signer, ACTOR + 4).await).await;
    let bogus = format!("{}.{}", ACTOR + 4, URL_SAFE_NO_PAD.encode([0; 32]));
    assert_eq!(
        browser(&router, json!({"action":"cancel","attempt":bogus}))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        browser(&router, json!({"action":"cancel","attempt":proof}))
            .await
            .status(),
        StatusCode::OK
    );
    assert!(!share(&router, ACTOR + 4, PHONE, clock()).await);
    assert_eq!(
        browser(&router, json!({"action":"finish","attempt":proof}))
            .await
            .status(),
        StatusCode::UNAUTHORIZED
    );

    db.execute(
        "DELETE FROM app_accounts WHERE auth_user_id = $1",
        &[&user_id],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id = $1::text::uuid"#,
        &[&user_id],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM students WHERE id = $1::text::uuid",
        &[&student_id],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM neon_auth.verification WHERE starts_with(identifier, $1)",
        &[&format!("{PREFIX}{BOT_ID}:")],
    )
    .await
    .unwrap();
}
