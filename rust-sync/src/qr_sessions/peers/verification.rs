use axum::{
    Router,
    body::{Body, to_bytes},
    http::header,
    response::Response,
};
use deadpool_postgres::{GenericClient, Manager, Pool};
use ring::signature::{ED25519, UnparsedPublicKey};
use serde_json::Value;
use tokio_postgres::NoTls;
use tower::ServiceExt;

use super::*;
use crate::{auth_get_session::signed_cookie, oauth};

const ORIGIN: &str = "http://peers.example.test";
const BROWSER: &str = "/api/peers/authorize";
const STATION: &str = "/attendance-station/peers/authorize";
const BROWSER_POLL: &str = "/api/peers/rendezvous";
const STATION_POLL: &str = "/attendance-station/peers/rendezvous";

async fn authorize(
    app: &Router,
    path: &str,
    cookie: &str,
    subject: Option<&str>,
    body: Value,
) -> Response {
    with_forwarding(app, path, cookie, subject, &[], body).await
}

async fn with_forwarding(
    app: &Router,
    path: &str,
    cookie: &str,
    subject: Option<&str>,
    forwarded: &[&str],
    body: Value,
) -> Response {
    let mut request = Request::post(path)
        .header(header::ORIGIN, ORIGIN)
        .header(header::COOKIE, cookie)
        .header(header::CONTENT_TYPE, "application/json");
    if let Some(subject) = subject {
        request = request.header("x-user-id", subject);
    }
    for address in forwarded {
        request = request.header("x-forwarded-for", *address);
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

async fn poll_body(response: Response) -> Value {
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 64 * 1024).await.unwrap()).unwrap()
}

async fn fixture_login(tx: &tokio_postgres::Transaction<'_>) -> (String, String) {
    let owner: String = tx
        .query_one(
            r#"INSERT INTO neon_auth."user" (id, name, email)
               SELECT id, 'Peer test account', id::text || '@example.test'
               FROM (SELECT gen_random_uuid() id) fixture RETURNING id::text"#,
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let token = format!("peer-fixture-{owner}");
    tx.execute(
        r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt")
           VALUES ($1::text::uuid, $2, now() + interval '3 hours')"#,
        &[&owner, &token],
    )
    .await
    .unwrap();
    (owner, token)
}

async fn fixture_station(
    db: &impl GenericClient,
    owner: &str,
    token: &str,
    digest: &str,
) -> tokio_postgres::Row {
    db.execute(
        "INSERT INTO courses (id, name) VALUES ($1::text::uuid, 'Peer test course')",
        &[&owner],
    )
    .await
    .unwrap();
    db.query_one(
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
    .unwrap()
}

#[tokio::test]
async fn peer_routes_check_live_grants_station_windows_and_discovery_scope() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let config = url
        .parse()
        .expect("invalid disposable test database configuration");
    let pool = Pool::builder(Manager::new(config, NoTls)).build().unwrap();
    let mut db = pool.get().await.unwrap();
    let station_token = URL_SAFE_NO_PAD.encode(crate::qr_sessions::bytes::<32>().unwrap());
    let digest = oauth::hash(station_token.as_bytes());
    let pairing = pairing_id(&digest);
    let tx = db.transaction().await.unwrap();
    let (owner, token) = fixture_login(&tx).await;
    let (other, other_token) = fixture_login(&tx).await;
    tx.execute(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode, expires_at)
         VALUES ($1::text::uuid, $1, 'Peer test staff', 'read_write', now() + interval '2 hours')",
        &[&owner],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO students (id, name, teacher_id) VALUES ($1::text::uuid, 'Peer test student', $2::text::uuid)",
        &[&other, &owner],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO app_accounts (auth_user_id, role, student_id) VALUES ($1, 'student', $1::text::uuid)",
        &[&other],
    )
    .await
    .unwrap();
    let window = fixture_station(&tx, &owner, &token, &digest).await;
    let date: &str = window.get(0);
    let previous_date: &str = window.get(1);
    let station_expiry: i64 = window.get(2);
    tx.commit().await.unwrap();
    let secret = URL_SAFE_NO_PAD.encode(crate::qr_sessions::bytes::<32>().unwrap());
    let app = crate::qr_sessions::router(pool, ORIGIN.into(), secret.as_str().into());
    let cookie = signed_cookie("session_token", &token, &secret, false, false);
    let cookie = cookie.split(';').next().unwrap();
    let other_cookie = signed_cookie("session_token", &other_token, &secret, false, false);
    let other_cookie = other_cookie.split(';').next().unwrap();
    let station_cookie = format!("ashbal_attendance_station={station_token}");
    let peer =
        Ed25519KeyPair::from_seed_unchecked(&crate::qr_sessions::bytes::<32>().unwrap()).unwrap();
    let key = URL_SAFE_NO_PAD.encode(peer.public_key().as_ref());
    let station_key = URL_SAFE_NO_PAD.encode([42; 32]);
    let other_key = URL_SAFE_NO_PAD.encode([43; 32]);
    let browser = || authorize(&app, BROWSER, cookie, Some(&owner), json!({"key": key}));
    let browser_poll = |body| authorize(&app, BROWSER_POLL, cookie, Some(&owner), body);
    let other_poll = |body| authorize(&app, BROWSER_POLL, other_cookie, Some(&other), body);
    let station_poll = |body| authorize(&app, STATION_POLL, &station_cookie, None, body);
    let owner_network = ["2001:db8:0:1::1"];
    let other_network = ["2001:db8:0:1::2"];
    let active_station = || json!({"key": station_key, "pairingId": pairing, "date": date});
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
    assert_eq!(
        browser_poll(json!({"key": key})).await.status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        station_poll(active_station()).await.status(),
        StatusCode::FORBIDDEN
    );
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

    assert_eq!(
        poll_body(station_poll(active_station()).await).await,
        json!({"host": null, "peers": [], "inbox": []})
    );
    assert_eq!(
        poll_body(browser_poll(json!({"key": key})).await).await,
        json!({"host": key, "peers": [station_key], "inbox": []})
    );
    let status = app
        .clone()
        .oneshot(
            Request::get("/attendance-station/status")
                .header(header::COOKIE, &station_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(status.status(), StatusCode::OK);
    assert_eq!(status.headers()["x-ashbal-peers"], "1");
    let (_, student_claims) = signed_claims(
        authorize(
            &app,
            BROWSER,
            other_cookie,
            Some(&other),
            json!({"key": other_key}),
        )
        .await,
    )
    .await;
    assert_eq!(student_claims["role"], "student");
    assert_eq!(
        other_poll(json!({"key": other_key})).await.status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        with_forwarding(
            &app,
            BROWSER_POLL,
            other_cookie,
            Some(&other),
            &other_network,
            json!({"key": other_key}),
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );
    db.execute(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode)
         VALUES ($1::text::uuid, $1, 'Other peer test staff', 'read_write')",
        &[&other],
    )
    .await
    .unwrap();
    db.execute(
        "UPDATE app_accounts SET role='teacher', student_id=NULL, teacher_id=$1::text::uuid WHERE auth_user_id=$1",
        &[&other],
    ).await.unwrap();
    assert_eq!(
        poll_body(other_poll(json!({"key": other_key})).await).await,
        json!({"host": other_key, "peers": [], "inbox": []})
    );
    let code = format!("ASHBAL-PEERS-1:[\"{}\"]", "A".repeat(1381));
    assert_eq!(code.len(), 1400);
    for rejected in [
        format!("{code}A"),
        "ASHBAL-PEERS-1:é".into(),
        "OTHER:offer".into(),
    ] {
        assert_eq!(
            browser_poll(json!({"key": key, "to": station_key, "code": rejected}))
                .await
                .status(),
            StatusCode::BAD_REQUEST
        );
    }
    assert_eq!(
        browser_poll(json!({"key": key, "to": station_key}))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        station_poll(json!({"key": station_key, "date": date}))
            .await
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        station_poll(json!({"key": station_key, "pairingId": "wrong", "date": date}))
            .await
            .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        other_poll(json!({"key": other_key, "to": key, "code": code}))
            .await
            .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        station_poll(json!({"key": station_key, "pairingId": pairing, "date": date, "to": other_key, "code": code})).await.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        browser_poll(json!({"key": key, "to": station_key, "code": code}))
            .await
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        poll_body(station_poll(active_station()).await).await,
        json!({"host": key, "peers": [], "inbox": [{"from": key, "code": code}]})
    );
    assert_eq!(
        poll_body(other_poll(json!({"key": other_key})).await).await,
        json!({"host": other_key, "peers": [], "inbox": []})
    );

    let nearby_browser = |body| {
        with_forwarding(
            &app,
            BROWSER_POLL,
            cookie,
            Some(&owner),
            &owner_network,
            body,
        )
    };
    assert_eq!(
        poll_body(nearby_browser(json!({"key": key})).await).await,
        json!({"host": key, "peers": [], "inbox": []})
    );
    assert_eq!(
        poll_body(
            with_forwarding(
                &app,
                STATION_POLL,
                &station_cookie,
                None,
                &["2001:db8:0:1::1, 2001:db8:0:1::2"],
                active_station()
            )
            .await
        )
        .await,
        json!({"host": key, "peers": [], "inbox": []})
    );
    for (forwarded, expected) in [
        (["2001:db8:0:2::1"].as_slice(), other_key.as_str()),
        (&["2001:db8:0:1::1, 2001:db8:0:1::2"], other_key.as_str()),
        (&["2001:db8:0:1::1", "2001:db8:0:1::2"], other_key.as_str()),
        (&other_network, key.as_str()),
    ] {
        let response = with_forwarding(
            &app,
            BROWSER_POLL,
            other_cookie,
            Some(&other),
            forwarded,
            json!({"key": other_key}),
        );
        assert_eq!(
            poll_body(response.await).await,
            json!({"host": expected, "peers": [], "inbox": []})
        );
    }
    db.execute(
        "UPDATE app_accounts SET role='administrator' WHERE auth_user_id=$1",
        &[&other],
    )
    .await
    .unwrap();
    let other_station_token = URL_SAFE_NO_PAD.encode(crate::qr_sessions::bytes::<32>().unwrap());
    let other_digest = oauth::hash(other_station_token.as_bytes());
    let other_pairing = pairing_id(&other_digest);
    let tx = db.transaction().await.unwrap();
    let other_window = fixture_station(&tx, &other, &other_token, &other_digest).await;
    tx.commit().await.unwrap();
    let other_date: &str = other_window.get(0);
    let other_station_cookie = format!("ashbal_attendance_station={other_station_token}");
    let other_station_key = URL_SAFE_NO_PAD.encode([44; 32]);
    let other_station = || {
        with_forwarding(
            &app,
            STATION_POLL,
            &other_station_cookie,
            None,
            &other_network,
            json!({"key": other_station_key, "pairingId": other_pairing, "date": other_date}),
        )
    };
    assert_eq!(
        poll_body(
            with_forwarding(
                &app,
                STATION_POLL,
                &station_cookie,
                None,
                &owner_network,
                active_station()
            )
            .await
        )
        .await,
        json!({"host": key, "peers": [], "inbox": []})
    );
    assert_eq!(
        poll_body(other_station().await).await,
        json!({"host": key, "peers": [], "inbox": []})
    );
    let other_network_poll = |key| {
        with_forwarding(
            &app,
            BROWSER_POLL,
            other_cookie,
            Some(&other),
            &other_network,
            json!({"key": key}),
        )
    };
    assert_eq!(
        other_network_poll(key.as_str()).await.status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        poll_body(other_network_poll(other_key.as_str()).await).await,
        json!({"host": key, "peers": [], "inbox": []})
    );
    assert_eq!(
        poll_body(nearby_browser(json!({"key": key, "to": other_station_key, "code": code})).await)
            .await,
        json!({"host": key, "peers": [other_key, station_key, other_station_key], "inbox": []})
    );
    assert_eq!(
        poll_body(other_station().await).await,
        json!({"host": key, "peers": [], "inbox": [{"from": key, "code": code}]})
    );
    assert_eq!(
        poll_body(browser_poll(json!({"key": key})).await).await,
        json!({"host": key, "peers": [station_key], "inbox": []})
    );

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
    assert_eq!(
        station_poll(json!({"key": station_key, "pairingId": pairing, "date": previous_date}))
            .await
            .status(),
        StatusCode::GONE
    );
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
        assert_eq!(
            station_poll(active_station()).await.status(),
            StatusCode::GONE,
            "{disable}"
        );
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
    assert_eq!(
        browser_poll(json!({"key": key})).await.status(),
        StatusCode::OK
    );
    assert_eq!(
        station_poll(active_station()).await.status(),
        StatusCode::FORBIDDEN
    );
    db.execute(
        "UPDATE app_accounts SET active=false WHERE auth_user_id=$1",
        &[&owner],
    )
    .await
    .unwrap();
    assert_eq!(browser().await.status(), StatusCode::FORBIDDEN);
    assert_eq!(station(date).await.status(), StatusCode::FORBIDDEN);
    assert_eq!(
        browser_poll(json!({"key": key})).await.status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        station_poll(active_station()).await.status(),
        StatusCode::FORBIDDEN
    );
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
    assert_eq!(
        browser_poll(json!({"key": key})).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        station_poll(active_station()).await.status(),
        StatusCode::GONE
    );

    let tx = db.transaction().await.unwrap();
    for query in [
        "DELETE FROM qr_scan_sessions WHERE owner_id=$1",
        "DELETE FROM courses WHERE id=$1::text::uuid",
        "DELETE FROM app_accounts WHERE auth_user_id=$1",
        "DELETE FROM students WHERE id=$1::text::uuid",
        "DELETE FROM groups WHERE teacher_id=$1::text::uuid",
        "DELETE FROM teachers WHERE id=$1::text::uuid",
        r#"DELETE FROM neon_auth."user" WHERE id=$1::text::uuid"#,
    ] {
        tx.execute(query, &[&other]).await.unwrap();
    }
    for query in [
        "DELETE FROM qr_scan_sessions WHERE owner_id=$1",
        "DELETE FROM courses WHERE id=$1::text::uuid",
        "DELETE FROM app_accounts WHERE auth_user_id=$1",
        "DELETE FROM groups WHERE teacher_id=$1::text::uuid",
        "DELETE FROM teachers WHERE id=$1::text::uuid",
        r#"DELETE FROM neon_auth."user" WHERE id=$1::text::uuid"#,
    ] {
        tx.execute(query, &[&owner]).await.unwrap();
    }
    tx.commit().await.unwrap();
}
