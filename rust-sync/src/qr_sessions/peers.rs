use std::time::{SystemTime, UNIX_EPOCH};

use axum::{
    extract::{Request, State},
    http::StatusCode,
    response::Response,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::{
    hmac,
    signature::{Ed25519KeyPair, KeyPair},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio_postgres::Transaction;

use crate::{access, ledger};

use super::{
    ACTIVATOR, ACTIVE_WINDOW, QrState, Reply, browser, browser_session, grant, json_body,
    pairing_id, respond, session, station, unavailable, validate_post,
};

pub(super) mod rendezvous;

const ISSUER_PURPOSE: &[u8] = b"ashbal:peer-certificate:ed25519:v1";
const SIGNATURE_PREFIX: &str = "ashbal-peer-v1.";
const MEMBER_PURPOSE: &[u8] = b"ashbal:peer-staff-member:v1\0";
const DIRECTORY_PREFIX: &str = "ashbal-peer-directory-v1.";
const MAX_STAFF_MEMBERS: i64 = 4096;

// Keep these predicates and the effective expiry in sync with access::load.
pub(super) const STAFF_CAN_WRITE: &str = "(a.role='teacher' OR t.access_mode<>'read_only')";
const STAFF_EXPIRY_MS: &str =
    "floor(extract(epoch from LEAST(a.expires_at, t.expires_at)) * 1000)::bigint";
pub(super) const ACTIVE_STAFF: &str =
    "a.role IN ('administrator','teacher') AND a.active AND t.active
    AND t.archived_at IS NULL AND (a.role='teacher' OR t.access_mode<>'write_only')
    AND NOT (a.invitation_requires_setup
      AND (a.invitation_username IS NOT NULL OR a.invitation_request_id IS NOT NULL))";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BrowserRequest {
    key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StationRequest {
    key: String,
    pairing_id: String,
    date: String,
}

#[derive(Serialize)]
#[serde(rename_all = "snake_case")]
enum Role {
    Administrator,
    Teacher,
    Student,
    Station,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Certificate<'a> {
    v: u8,
    key: &'a str,
    role: Role,
    can_write: bool,
    expires_at: Option<i64>,
    course_id: Option<&'a str>,
    date: Option<&'a str>,
    member: Option<&'a str>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct StaffDirectory {
    v: u8,
    issued_at: i64,
    members: Vec<String>,
}

struct BrowserAuthorization {
    session_id: String,
    role: Role,
    can_write: bool,
    expires_at: Option<i64>,
    live_expires_at: i64,
    member: Option<String>,
    directory: Option<StaffDirectory>,
}

struct StationAuthorization {
    owner: String,
    course_id: String,
    date: String,
    expires_at: i64,
    activation_id: Option<String>,
}

pub(super) async fn authorize_browser(State(state): State<QrState>, req: Request) -> Response {
    respond(browser_certificate(&state, req).await)
}

async fn browser_certificate(state: &QrState, req: Request) -> Reply {
    validate_post(state, &req)?;
    let (owner, token) = browser(state, req.headers())?;
    let BrowserRequest { key } = json_body(req).await?;
    validate_key(&key)?;

    let auth = browser_authorization(state, &owner, &token, true).await?;
    issue(
        &state.secret,
        Certificate {
            v: 2,
            key: &key,
            role: auth.role,
            can_write: auth.can_write,
            expires_at: auth.expires_at,
            course_id: None,
            date: None,
            member: auth.member.as_deref(),
        },
        auth.directory,
    )
}

async fn browser_authorization(
    state: &QrState,
    owner: &str,
    token: &str,
    include_directory: bool,
) -> Result<BrowserAuthorization, StatusCode> {
    let mut db = state.pool.get().await.map_err(unavailable)?;
    let tx = db.transaction().await.map_err(unavailable)?;
    let session_id = browser_session(&tx, owner, token).await?;
    let grant = access::load(&tx, owner)
        .await
        .map_err(unavailable)?
        .filter(|grant| grant.can_read() && !grant.requires_setup())
        .ok_or(StatusCode::FORBIDDEN)?;
    let role = if grant.is_admin() {
        Role::Administrator
    } else if grant.is_student() {
        Role::Student
    } else {
        // The grant loader only returns administrator, student, and teacher grants.
        Role::Teacher
    };
    let directory = if include_directory && !grant.is_student() {
        Some(staff_directory(&tx, &state.secret).await?)
    } else {
        None
    };
    // Recheck the same session after reading the locked grant and any directory.
    let row = tx
        .query_opt(
            r#"SELECT floor(extract(epoch from LEAST(s."expiresAt", $4::text::timestamptz)) * 1000)::bigint,
                      floor(extract(epoch from $4::text::timestamptz) * 1000)::bigint
               FROM neon_auth.session s
               WHERE s.id::text=$1 AND s."userId"::text=$2 AND s.token=$3
                 AND s."expiresAt">clock_timestamp()"#,
            &[&session_id, &owner, &token, &grant.expires_at()],
        )
        .await
        .map_err(unavailable)?
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let live_expires_at: i64 = row.get(0);
    if live_expires_at <= now_ms()? {
        return Err(StatusCode::GONE);
    }
    let grant_expiry = row.get(1);
    let can_write = !grant.is_student() && grant.can_write();
    let member = (!grant.is_student()).then(|| {
        staff_member(
            &state.secret,
            owner,
            grant.id(),
            grant.is_admin(),
            can_write,
            grant_expiry,
        )
    });
    if let Some(directory) = &directory
        && !member
            .as_ref()
            .is_some_and(|member| directory.members.binary_search(member).is_ok())
    {
        return Err(StatusCode::GONE);
    }
    tx.commit().await.map_err(unavailable)?;
    Ok(BrowserAuthorization {
        session_id,
        role,
        can_write,
        expires_at: if grant.is_student() {
            Some(live_expires_at)
        } else {
            grant_expiry
        },
        live_expires_at,
        member,
        directory,
    })
}

fn staff_member(
    secret: &str,
    owner: &str,
    teacher: &str,
    administrator: bool,
    can_write: bool,
    expires_at: Option<i64>,
) -> String {
    let role = if administrator {
        "administrator"
    } else {
        "teacher"
    };
    let grant = json!([owner, teacher, role, can_write, expires_at]).to_string();
    let key = hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes());
    let mut mac = hmac::Context::with_key(&key);
    mac.update(MEMBER_PURPOSE);
    mac.update(grant.as_bytes());
    URL_SAFE_NO_PAD.encode(mac.sign().as_ref())
}

async fn staff_directory(tx: &Transaction<'_>, secret: &str) -> Result<StaffDirectory, StatusCode> {
    let sql = format!(
        "WITH snapshot AS (
           SELECT floor(extract(epoch from statement_timestamp()) * 1000)::bigint AS issued_at
         )
         SELECT a.auth_user_id, t.id::text, a.role='administrator', {STAFF_CAN_WRITE},
                {STAFF_EXPIRY_MS}, snapshot.issued_at
         FROM app_accounts a JOIN teachers t ON t.id=a.teacher_id CROSS JOIN snapshot
         WHERE {ACTIVE_STAFF}
           AND COALESCE({STAFF_EXPIRY_MS}>snapshot.issued_at, true)
         LIMIT $1"
    );
    let rows = tx
        .query(&sql, &[&(MAX_STAFF_MEMBERS + 1)])
        .await
        .map_err(unavailable)?;
    if rows.len() > MAX_STAFF_MEMBERS as usize {
        return Err(StatusCode::SERVICE_UNAVAILABLE);
    }
    let issued_at = rows.first().ok_or(StatusCode::GONE)?.get(5);
    let mut members: Vec<_> = rows
        .iter()
        .map(|row| {
            staff_member(
                secret,
                row.get(0),
                row.get(1),
                row.get(2),
                row.get(3),
                row.get(4),
            )
        })
        .collect();
    members.sort_unstable();
    Ok(StaffDirectory {
        v: 1,
        issued_at,
        members,
    })
}

pub(super) async fn authorize_station(State(state): State<QrState>, req: Request) -> Response {
    respond(station_certificate(&state, req).await)
}

async fn station_certificate(state: &QrState, req: Request) -> Reply {
    validate_post(state, &req)?;
    let digest = station(req.headers())?;
    let input: StationRequest = json_body(req).await?;
    validate_key(&input.key)?;
    let auth = station_authorization(state, &digest, &input.pairing_id, &input.date).await?;
    issue(
        &state.secret,
        Certificate {
            v: 2,
            key: &input.key,
            role: Role::Station,
            can_write: true,
            expires_at: Some(auth.expires_at),
            course_id: Some(&auth.course_id),
            date: Some(&auth.date),
            member: None,
        },
        None,
    )
}

async fn station_authorization(
    state: &QrState,
    digest: &str,
    pairing: &str,
    date: &str,
) -> Result<StationAuthorization, StatusCode> {
    if !ledger::date(date) || date.starts_with("0000") {
        return Err(StatusCode::BAD_REQUEST);
    }
    if !super::long_code(pairing) {
        return Err(StatusCode::CONFLICT);
    }
    let mut db = state.pool.get().await.map_err(unavailable)?;
    let tx = db.transaction().await.map_err(unavailable)?;
    let candidate = session(&tx, "q.cookie_hash=$1 AND q.mode='mounted'", digest, false).await?;
    let activation_id: Option<&str> = candidate.get("activation_id");
    if pairing != pairing_id(digest, activation_id) {
        return Err(StatusCode::CONFLICT);
    }
    let owner: &str = candidate.get("activator");
    let session_id: &str = candidate.get("session_id");
    let grant = grant(&tx, owner, true).await?;
    if !grant.is_admin() {
        return Err(StatusCode::FORBIDDEN);
    }
    // Recheck the live pairing, date and activating login together after locking the
    // grant. Durable pairing alone can survive a disabled or expired station window.
    let sql = format!(
        r#"SELECT q.course_id::text, q.session_date::text,
             floor(extract(epoch from LEAST(q.expires_at, s."expiresAt", $5::text::timestamptz,
               ((q.session_date+1)::timestamp AT TIME ZONE 'Asia/Damascus'))) * 1000)::bigint
           FROM qr_scan_sessions q JOIN courses c ON c.id=q.course_id
           JOIN neon_auth.session s ON s.id::text=q.auth_session_id AND s."userId"::text={ACTIVATOR}
           WHERE q.id=$1::text::uuid AND {ACTIVATOR}=$2 AND q.cookie_hash=$3 AND q.mode='mounted'
             AND q.session_date=$4::text::date AND q.enabled AND {ACTIVE_WINDOW}
             AND q.activation_id::text IS NOT DISTINCT FROM $6
             AND s."expiresAt">clock_timestamp()"#,
    );
    let row = tx
        .query_opt(
            &sql,
            &[
                &session_id,
                &owner,
                &digest,
                &date,
                &grant.expires_at(),
                &activation_id,
            ],
        )
        .await
        .map_err(unavailable)?
        .ok_or(StatusCode::GONE)?;
    tx.commit().await.map_err(unavailable)?;
    Ok(StationAuthorization {
        owner: owner.to_owned(),
        course_id: row.get(0),
        date: row.get(1),
        expires_at: row.get(2),
        activation_id: activation_id.map(str::to_owned),
    })
}

fn validate_key(key: &str) -> Result<(), StatusCode> {
    let mut raw = [0; 32];
    if key.len() != 43 || URL_SAFE_NO_PAD.decode_slice(key, &mut raw) != Ok(raw.len()) {
        return Err(StatusCode::BAD_REQUEST);
    }
    Ok(())
}

fn now_ms() -> Result<i64, StatusCode> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(unavailable)?;
    i64::try_from(elapsed.as_millis()).map_err(unavailable)
}

fn issue(secret: &str, claims: Certificate<'_>, directory: Option<StaffDirectory>) -> Reply {
    if let Some(expiry) = claims.expires_at
        && expiry <= now_ms()?
    {
        return Err(StatusCode::GONE);
    }

    let seed = hmac::sign(
        &hmac::Key::new(hmac::HMAC_SHA256, secret.as_bytes()),
        ISSUER_PURPOSE,
    );
    let issuer = Ed25519KeyPair::from_seed_unchecked(seed.as_ref()).map_err(unavailable)?;
    let certificate = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims).map_err(unavailable)?);
    let signature = issuer.sign(format!("{SIGNATURE_PREFIX}{certificate}").as_bytes());
    let mut envelope = json!({
        "issuer": URL_SAFE_NO_PAD.encode(issuer.public_key().as_ref()),
        "certificate": certificate,
        "signature": URL_SAFE_NO_PAD.encode(signature.as_ref()),
    });
    if let Some(directory) = directory {
        let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&directory).map_err(unavailable)?);
        let signature = issuer.sign(format!("{DIRECTORY_PREFIX}{payload}").as_bytes());
        envelope["directory"] = json!({
            "payload": payload,
            "signature": URL_SAFE_NO_PAD.encode(signature.as_ref()),
        });
    }
    Ok((envelope, None))
}

#[cfg(test)]
mod verification;

#[cfg(test)]
mod tests {
    use axum::{body::Body, http::header};
    use ring::signature::{ED25519, UnparsedPublicKey};
    use serde_json::Value;
    use tower::ServiceExt as _;

    use super::*;

    const SECRET: &str = "synthetic-peer-certificate-fixture";
    const COURSE: &str = "41a45ebc-286b-4e31-bf65-7337ac4b17bf";
    const DATE: &str = "2026-12-15";

    fn key() -> String {
        URL_SAFE_NO_PAD.encode(
            Ed25519KeyPair::from_seed_unchecked(&[7; 32])
                .unwrap()
                .public_key()
                .as_ref(),
        )
    }

    #[test]
    fn certificate_envelope_and_claims_are_signed_in_the_peer_domain() {
        let key = key();
        let expiry = now_ms().unwrap() + 60_000;
        let claims = Certificate {
            v: 2,
            key: &key,
            role: Role::Station,
            can_write: true,
            expires_at: Some(expiry),
            course_id: Some(COURSE),
            date: Some(DATE),
            member: None,
        };
        let (envelope, cookie) = issue(SECRET, claims, None).unwrap();
        assert!(cookie.is_none());
        assert_eq!(envelope.as_object().unwrap().len(), 3);
        let issuer = URL_SAFE_NO_PAD
            .decode(envelope["issuer"].as_str().unwrap())
            .unwrap();
        let signature = URL_SAFE_NO_PAD
            .decode(envelope["signature"].as_str().unwrap())
            .unwrap();
        let certificate = envelope["certificate"].as_str().unwrap();
        assert_eq!(issuer.len(), 32);
        assert_eq!(signature.len(), 64);
        let verifier = UnparsedPublicKey::new(&ED25519, issuer);
        verifier
            .verify(
                format!("ashbal-peer-v1.{certificate}").as_bytes(),
                &signature,
            )
            .unwrap();
        assert!(verifier.verify(certificate.as_bytes(), &signature).is_err());

        let payload = String::from_utf8(URL_SAFE_NO_PAD.decode(certificate).unwrap()).unwrap();
        let claims: Value = serde_json::from_str(&payload).unwrap();
        assert_eq!(
            claims,
            json!({
                "v": 2,
                "key": key,
                "role": "station",
                "canWrite": true,
                "expiresAt": expiry,
                "courseId": COURSE,
                "date": DATE,
                "member": null,
            })
        );
        for (field, value) in [
            ("key", json!(URL_SAFE_NO_PAD.encode([9; 32]))),
            ("role", json!("administrator")),
            ("canWrite", json!(false)),
            ("expiresAt", json!(expiry + 1)),
            ("courseId", Value::Null),
            ("date", json!("2026-12-16")),
            ("member", json!(URL_SAFE_NO_PAD.encode([15; 32]))),
        ] {
            let original = format!("\"{field}\":{}", claims[field]);
            let replacement = format!("\"{field}\":{value}");
            let changed = URL_SAFE_NO_PAD.encode(payload.replacen(&original, &replacement, 1));
            assert!(
                verifier
                    .verify(format!("ashbal-peer-v1.{changed}").as_bytes(), &signature)
                    .is_err(),
                "changing {field} invalidates the signature"
            );
        }
    }

    #[test]
    fn browser_claims_use_the_same_issuer_and_keep_grant_expiry() {
        let key = key();
        let now = now_ms().unwrap();
        let make_claims = |role, can_write, expires_at, member| Certificate {
            v: 2,
            key: &key,
            role,
            can_write,
            expires_at,
            course_id: None,
            date: None,
            member,
        };
        let member = staff_member(SECRET, "owner", "teacher", true, false, None);
        let mut issuer = None;
        for (role, label, can_write, expiry, member) in [
            (
                Role::Administrator,
                "administrator",
                false,
                None,
                Some(member.as_str()),
            ),
            (
                Role::Teacher,
                "teacher",
                true,
                Some(now + 2 * 86_400_000),
                Some(member.as_str()),
            ),
            (
                Role::Student,
                "student",
                false,
                Some(now + 86_400_000),
                None,
            ),
        ] {
            let (envelope, _) =
                issue(SECRET, make_claims(role, can_write, expiry, member), None).unwrap();
            if let Some(expected) = &issuer {
                assert_eq!(&envelope["issuer"], expected);
            }
            issuer = Some(envelope["issuer"].clone());
            let claims: Value = serde_json::from_slice(
                &URL_SAFE_NO_PAD
                    .decode(envelope["certificate"].as_str().unwrap())
                    .unwrap(),
            )
            .unwrap();
            assert_eq!(claims["role"], label);
            assert_eq!(claims["canWrite"], can_write);
            assert_eq!(
                claims.as_object().unwrap().get("courseId"),
                Some(&Value::Null)
            );
            assert_eq!(claims.as_object().unwrap().get("date"), Some(&Value::Null));
            assert_eq!(claims["expiresAt"], json!(expiry));
            assert_eq!(claims["member"], json!(member));
        }
        let (other, _) = issue(
            "different-fixture-secret",
            make_claims(Role::Student, false, Some(i64::MAX), None),
            None,
        )
        .unwrap();
        assert_ne!(other["issuer"], issuer.unwrap());
        assert_eq!(
            issue(
                SECRET,
                make_claims(Role::Student, false, Some(now), None),
                None
            ),
            Err(StatusCode::GONE)
        );
    }

    #[test]
    fn staff_member_is_opaque_and_bound_to_each_effective_grant_field() {
        let member = staff_member(SECRET, "owner", "teacher", true, false, None);
        assert_eq!(validate_key(&member), Ok(()));
        for changed in [
            staff_member("other-secret", "owner", "teacher", true, false, None),
            staff_member(SECRET, "other-owner", "teacher", true, false, None),
            staff_member(SECRET, "owner", "other-teacher", true, false, None),
            staff_member(SECRET, "owner", "teacher", false, false, None),
            staff_member(SECRET, "owner", "teacher", true, true, None),
            staff_member(SECRET, "owner", "teacher", true, false, Some(1_000)),
        ] {
            assert_ne!(member, changed);
        }
    }

    #[test]
    fn public_key_requires_canonical_unpadded_base64url() {
        assert_eq!(validate_key(&key()), Ok(()));
        for invalid in [
            String::new(),
            format!("{}=", key()),
            format!("{} ", key()),
            URL_SAFE_NO_PAD.encode([0; 31]),
            URL_SAFE_NO_PAD.encode([0; 33]),
            format!("{}B", "A".repeat(42)),
            format!("/{}", "A".repeat(42)),
        ] {
            assert_eq!(validate_key(&invalid), Err(StatusCode::BAD_REQUEST));
        }
    }

    #[tokio::test]
    async fn routes_reject_untrusted_requests_before_database_access() {
        let origin = "http://notes.example.test";
        let manager =
            deadpool_postgres::Manager::new(tokio_postgres::Config::new(), tokio_postgres::NoTls);
        let pool = deadpool_postgres::Pool::builder(manager).build().unwrap();
        let router = super::super::router(pool, origin.into(), SECRET.into());
        let token = "fixture-token";
        let signature = base64::engine::general_purpose::STANDARD.encode(
            hmac::sign(
                &hmac::Key::new(hmac::HMAC_SHA256, SECRET.as_bytes()),
                token.as_bytes(),
            )
            .as_ref(),
        );
        let browser_cookie = format!("better-auth.session_token={token}.{signature}");
        let station_token = URL_SAFE_NO_PAD.encode([42; 32]);
        let station_cookie = format!("ashbal_attendance_station={station_token}");
        let pairing = pairing_id(&crate::oauth::hash(station_token.as_bytes()), None);
        let browser_path = "/api/peers/authorize";
        let station_path = "/attendance-station/peers/authorize";
        let browser_poll = "/api/peers/rendezvous";
        let station_poll = "/attendance-station/peers/rendezvous";
        let request = |path, cookie: &str, subject: Option<&str>, body: Value| {
            let req = Request::post(path)
                .header(header::ORIGIN, origin)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::COOKIE, cookie);
            let req = if let Some(subject) = subject {
                req.header("x-user-id", subject)
            } else {
                req
            };
            req.body(Body::from(body.to_string())).unwrap()
        };
        let cases = [
            (
                Request::post(browser_path).body(Body::empty()).unwrap(),
                StatusCode::FORBIDDEN,
            ),
            (
                request(browser_path, &browser_cookie, None, json!({ "key": key() })),
                StatusCode::UNAUTHORIZED,
            ),
            (
                request(
                    browser_path,
                    &browser_cookie,
                    Some("fixture"),
                    json!({ "key": key(), "role": "administrator" }),
                ),
                StatusCode::BAD_REQUEST,
            ),
            (
                request(
                    station_path,
                    &browser_cookie,
                    Some("fixture"),
                    json!({ "key": key(), "pairingId": pairing, "date": DATE }),
                ),
                StatusCode::UNAUTHORIZED,
            ),
            (
                request(
                    station_path,
                    &station_cookie,
                    None,
                    json!({ "key": key(), "pairingId": pairing, "date": "2026-02-30" }),
                ),
                StatusCode::BAD_REQUEST,
            ),
            (
                request(
                    station_path,
                    &station_cookie,
                    None,
                    json!({ "key": key(), "pairingId": "other", "date": DATE }),
                ),
                StatusCode::CONFLICT,
            ),
            (
                Request::post(browser_poll)
                    .header(header::ORIGIN, "https://different.example.test")
                    .body(Body::empty())
                    .unwrap(),
                StatusCode::FORBIDDEN,
            ),
            (
                Request::post(station_poll).body(Body::empty()).unwrap(),
                StatusCode::FORBIDDEN,
            ),
            (
                request(browser_poll, &browser_cookie, None, json!({ "key": key() })),
                StatusCode::UNAUTHORIZED,
            ),
            (
                request(
                    browser_poll,
                    &browser_cookie,
                    Some("fixture"),
                    json!({ "key": key(), "owner": "other" }),
                ),
                StatusCode::BAD_REQUEST,
            ),
            (
                request(
                    station_poll,
                    &browser_cookie,
                    Some("fixture"),
                    json!({ "key": key(), "pairingId": pairing, "date": DATE }),
                ),
                StatusCode::UNAUTHORIZED,
            ),
        ];
        for (request, expected) in cases {
            let response = router.clone().oneshot(request).await.unwrap();
            assert_eq!(response.status(), expected);
            assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        }
    }
}
