use axum::{
    Router,
    body::{Body, to_bytes},
    http::header,
    response::Response,
};
use deadpool_postgres::{Manager, Pool};
use ring::signature::{ED25519, UnparsedPublicKey};
use serde_json::Value;
use tokio_postgres::NoTls;
use tower::ServiceExt;

use super::*;
use crate::{auth_get_session::signed_cookie, oauth};

const ORIGIN: &str = "http://peers.example.test";
const BROWSER: &str = "/api/peers/authorize";
const STATION: &str = "/attendance-station/peers/authorize";

async fn authorize(
    app: &Router,
    path: &str,
    cookie: &str,
    subject: Option<&str>,
    body: Value,
) -> Response {
    let mut request = Request::post(path)
        .header(header::ORIGIN, ORIGIN)
        .header(header::COOKIE, cookie)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(subject) = subject {
        request = request.header("x-user-id", subject);
    }
    let response = app
        .clone()
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap();
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert!(!response.headers().contains_key(header::SET_COOKIE));
    response
}

async fn signed_claims(response: Response) -> (String, Value) {
    assert_eq!(response.status(), StatusCode::OK);
    let envelope: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 2048).await.unwrap()).unwrap();
    assert_eq!(envelope.as_object().unwrap().len(), 3);
    let issuer = envelope["issuer"].as_str().unwrap();
    let certificate = envelope["certificate"].as_str().unwrap();
    let signature = URL_SAFE_NO_PAD
        .decode(envelope["signature"].as_str().unwrap())
        .unwrap();
    UnparsedPublicKey::new(&ED25519, URL_SAFE_NO_PAD.decode(issuer).unwrap())
        .verify(
            format!("ashbal-peer-v1.{certificate}").as_bytes(),
            &signature,
        )
        .unwrap();
    let claims = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(certificate).unwrap()).unwrap();
    (issuer.to_owned(), claims)
}

#[tokio::test]
async fn peer_authorization_checks_live_grants_and_station_windows() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let config = url
        .parse()
        .expect("invalid disposable test database configuration");
    let pool = Pool::builder(Manager::new(config, NoTls)).build().unwrap();
    let mut db = pool.get().await.unwrap();
    let owner: String = db
        .query_one("SELECT gen_random_uuid()::text", &[])
        .await
        .unwrap()
        .get(0);
    let token = format!("peer-fixture-{owner}");
    let station_token = URL_SAFE_NO_PAD.encode(crate::qr_sessions::bytes::<32>().unwrap());
    let digest = oauth::hash(station_token.as_bytes());
    let pairing = pairing_id(&digest);
    let tx = db.transaction().await.unwrap();
    tx.execute(
        r#"INSERT INTO neon_auth."user" (id, name, email)
           VALUES ($1::text::uuid, 'Peer test staff', $1 || '@example.test')"#,
        &[&owner],
    )
    .await
    .unwrap();
    tx.execute(
        r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt")
           VALUES ($1::text::uuid, $2, now() + interval '3 hours')"#,
        &[&owner, &token],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode, expires_at)
         VALUES ($1::text::uuid, $1, 'Peer test staff', 'read_write', now() + interval '2 hours')",
        &[&owner],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO courses (id, name) VALUES ($1::text::uuid, 'Peer test course')",
        &[&owner],
    )
    .await
    .unwrap();
    let window = tx
        .query_one(
            r#"INSERT INTO qr_scan_sessions
             (owner_id, auth_session_id, course_id, session_date, mode, expires_at, cookie_hash)
           SELECT $1, id::text, $1::text::uuid, (now() AT TIME ZONE 'Asia/Damascus')::date,
             'mounted', now() + interval '15 minutes', $2
           FROM neon_auth.session WHERE token = $3
           RETURNING session_date::text, (session_date - 1)::text,
             floor(extract(epoch FROM LEAST(expires_at,
               (session_date + 1)::timestamp AT TIME ZONE 'Asia/Damascus')) * 1000)::bigint"#,
            &[&owner, &digest, &token],
        )
        .await
        .unwrap();
    let date: &str = window.get(0);
    let previous_date: &str = window.get(1);
    let station_expiry: i64 = window.get(2);
    tx.commit().await.unwrap();

    let secret = URL_SAFE_NO_PAD.encode(crate::qr_sessions::bytes::<32>().unwrap());
    let app = crate::qr_sessions::router(pool, ORIGIN.into(), secret.as_str().into());
    let cookie = signed_cookie("session_token", &token, &secret, false, false);
    let cookie = cookie.split(';').next().unwrap();
    let station_cookie = format!("ashbal_attendance_station={station_token}");
    let peer =
        Ed25519KeyPair::from_seed_unchecked(&crate::qr_sessions::bytes::<32>().unwrap()).unwrap();
    let key = URL_SAFE_NO_PAD.encode(peer.public_key().as_ref());
    let browser = || authorize(&app, BROWSER, cookie, Some(&owner), json!({"key": key}));
    let station = |date| {
        authorize(
            &app,
            STATION,
            &station_cookie,
            None,
            json!({
                "key": key, "pairingId": pairing, "date": date,
            }),
        )
    };

    assert_eq!(browser().await.status(), StatusCode::FORBIDDEN);
    assert_eq!(station(date).await.status(), StatusCode::FORBIDDEN);
    let grant_expiry: i64 = db
        .query_one(
            "INSERT INTO app_accounts (auth_user_id, role, teacher_id, expires_at)
             VALUES ($1, 'teacher', $1::text::uuid, now() + interval '1 hour')
             RETURNING floor(extract(epoch from expires_at) * 1000)::bigint",
            &[&owner],
        )
        .await
        .unwrap()
        .get(0);
    let (issuer, claims) = signed_claims(browser().await).await;
    assert_eq!(
        claims,
        json!({
            "v": 1, "key": key, "role": "teacher", "canWrite": true,
            "expiresAt": grant_expiry, "courseId": null, "date": null,
        })
    );
    let (station_issuer, claims) = signed_claims(station(date).await).await;
    assert_eq!(station_issuer, issuer);
    assert_eq!(
        claims,
        json!({
            "v": 1, "key": key, "role": "station", "canWrite": true,
            "expiresAt": station_expiry, "courseId": owner, "date": date,
        })
    );
    let challenge = b"synthetic peer proof";
    let certified_key = URL_SAFE_NO_PAD
        .decode(claims["key"].as_str().unwrap())
        .unwrap();
    UnparsedPublicKey::new(&ED25519, certified_key)
        .verify(challenge, peer.sign(challenge).as_ref())
        .unwrap();

    assert_eq!(station(previous_date).await.status(), StatusCode::GONE);
    db.execute(
        "UPDATE qr_scan_sessions SET session_date=session_date-1 WHERE owner_id=$1",
        &[&owner],
    )
    .await
    .unwrap();
    assert_eq!(station(previous_date).await.status(), StatusCode::GONE);
    db.execute(
        "UPDATE qr_scan_sessions SET session_date=session_date+1 WHERE owner_id=$1",
        &[&owner],
    )
    .await
    .unwrap();
    let unknown_token = URL_SAFE_NO_PAD.encode(crate::qr_sessions::bytes::<32>().unwrap());
    let unknown_pairing = pairing_id(&oauth::hash(unknown_token.as_bytes()));
    assert_eq!(
        authorize(
            &app,
            STATION,
            &format!("ashbal_attendance_station={unknown_token}"),
            None,
            json!({"key": key, "pairingId": unknown_pairing, "date": date})
        )
        .await
        .status(),
        StatusCode::GONE,
    );
    assert_eq!(
        authorize(
            &app,
            BROWSER,
            cookie,
            Some("different-subject"),
            json!({"key": key})
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED,
    );
    for (disable, restore) in [
        (
            "UPDATE qr_scan_sessions SET enabled=false WHERE owner_id=$1",
            "UPDATE qr_scan_sessions SET enabled=true WHERE owner_id=$1",
        ),
        (
            "UPDATE qr_scan_sessions SET ended=true WHERE owner_id=$1",
            "UPDATE qr_scan_sessions SET ended=false WHERE owner_id=$1",
        ),
        (
            "UPDATE qr_scan_sessions SET expires_at=now()-interval '1 minute' WHERE owner_id=$1",
            "UPDATE qr_scan_sessions SET expires_at=now()+interval '15 minutes' WHERE owner_id=$1",
        ),
        (
            "UPDATE courses SET open=false WHERE id=$1::text::uuid",
            "UPDATE courses SET open=true WHERE id=$1::text::uuid",
        ),
    ] {
        db.execute(disable, &[&owner]).await.unwrap();
        assert_eq!(station(date).await.status(), StatusCode::GONE, "{disable}");
        db.execute(restore, &[&owner]).await.unwrap();
    }

    db.execute(
        "UPDATE app_accounts SET role='administrator' WHERE auth_user_id=$1",
        &[&owner],
    )
    .await
    .unwrap();
    db.execute(
        "UPDATE teachers SET access_mode='read_only' WHERE auth_user_id=$1",
        &[&owner],
    )
    .await
    .unwrap();
    let (_, claims) = signed_claims(browser().await).await;
    assert_eq!(claims["role"], "administrator");
    assert_eq!(claims["canWrite"], false);
    assert_eq!(station(date).await.status(), StatusCode::FORBIDDEN);
    db.execute(
        "UPDATE app_accounts SET active=false WHERE auth_user_id=$1",
        &[&owner],
    )
    .await
    .unwrap();
    assert_eq!(browser().await.status(), StatusCode::FORBIDDEN);
    assert_eq!(station(date).await.status(), StatusCode::FORBIDDEN);
    db.execute(
        "UPDATE app_accounts SET active=true, role='teacher' WHERE auth_user_id=$1",
        &[&owner],
    )
    .await
    .unwrap();
    db.execute(
        r#"UPDATE neon_auth.session SET "expiresAt"=now()-interval '1 minute' WHERE token=$1"#,
        &[&token],
    )
    .await
    .unwrap();
    assert_eq!(browser().await.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(station(date).await.status(), StatusCode::GONE);

    let tx = db.transaction().await.unwrap();
    for query in [
        "DELETE FROM qr_scan_sessions WHERE owner_id=$1",
        "DELETE FROM courses WHERE id=$1::text::uuid",
        "DELETE FROM app_accounts WHERE auth_user_id=$1",
        "DELETE FROM teachers WHERE id=$1::text::uuid",
        r#"DELETE FROM neon_auth."user" WHERE id=$1::text::uuid"#,
    ] {
        tx.execute(query, &[&owner]).await.unwrap();
    }
    tx.commit().await.unwrap();
}
