use std::{net::SocketAddr, sync::Arc};

use axum::{
    Json, Router,
    body::to_bytes,
    extract::{ConnectInfo, Path, Query, Request, State},
    http::{HeaderMap, Method, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use deadpool_postgres::Pool;
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio_postgres::{Row, Transaction};

use crate::{
    access::{self, Grant},
    ledger, oauth, qr_scan, session_identity,
    writes::Error,
};

mod peers;
mod review;

#[derive(Clone)]
struct QrState {
    pool: Pool,
    origin: String,
    secret: Arc<str>,
    rendezvous: Arc<std::sync::Mutex<peers::rendezvous::Rooms>>,
}

type Reply = Result<(Value, Option<String>), StatusCode>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    course_id: String,
    date: String,
    mode: Mode,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Mode {
    Handheld,
    Mounted,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pair {
    code: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Scan {
    sequence: i32,
    qr: String,
    date: Option<String>,
    pairing_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StationList {
    course_id: String,
    date: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CompetitionQuery {
    course_id: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum StationAction {
    Rename {
        name: String,
    },
    SetEnabled {
        enabled: bool,
        date: Option<String>,
    },
    SetAutoApprove {
        #[serde(rename = "autoApprove")]
        auto_approve: bool,
    },
    NewCode,
    GetLink,
    RotateLink,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ActivityPage {
    before: Option<i64>,
}

const COOKIE: &str = "ashbal_attendance_station";
const PAIR_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const PARENT_ALIVE: &str = r#"EXISTS (
    SELECT 1 FROM neon_auth.session s WHERE s.id::text=q.auth_session_id
      AND s."userId"::text=q.owner_id AND s."expiresAt">clock_timestamp()
)"#;
const ACTIVE_WINDOW: &str = "NOT q.ended AND q.expires_at>clock_timestamp() AND c.open
    AND (q.mode='handheld' OR q.session_date=(clock_timestamp() AT TIME ZONE 'Asia/Damascus')::date)";
const STATION_PROJECTION: &str = r#"q.id::text AS session_id, q.station_name, q.enabled AS switched_on,
    q.ended, q.auto_approve, q.cookie_hash IS NOT NULL AS paired, q.session_date::text AS date,
    to_char(q.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS expiry"#;
const SESSION_PROJECTION: &str = r#"q.mode, q.owner_id, q.auth_session_id, q.course_id::text AS course,
    q.last_student_id::text AS last_student, q.last_sequence, q.last_digest, q.last_outcome,
    q.last_status, c.name AS course_name, c.open AS course_open, q.link_nonce, q.link_hash, q.cookie_hash,
    to_char(q.pair_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS pair_expiry"#;
const SESSION_EXPIRY: &str = r#"LEAST(clock_timestamp()+interval '4 hours',s."expiresAt",
    $7::text::timestamptz,CASE WHEN $5='mounted' THEN
      (date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Damascus')+interval '1 day')
      AT TIME ZONE 'Asia/Damascus' END)"#;
const STATION_LIMIT: i64 = 24;
const ACTIVITY_PAGE_SIZE: usize = 50;

pub(crate) fn router(pool: Pool, origin: String, secret: Arc<str>) -> Router {
    Router::new()
        .route("/api/attendance/qr/sessions", get(stations).post(create))
        .route("/api/attendance/qr/competition", get(competition))
        .route("/api/attendance/qr/sessions/{id}", get(staff_status))
        .route("/api/attendance/qr/sessions/{id}/end", post(end))
        .route("/api/attendance/qr/sessions/{id}/scan", post(staff_scan))
        .route(
            "/api/attendance/qr/sessions/{id}/activity",
            get(station_activity),
        )
        .route(
            "/api/attendance/qr/sessions/{id}/review",
            get(review::list).post(review::decide),
        )
        .route(
            "/api/attendance/qr/sessions/{id}/station",
            post(update_station),
        )
        .route("/attendance-station/pair", post(pair))
        .route("/attendance-station/status", get(station_status))
        .route("/attendance-station/progress", get(station_progress))
        .route("/attendance-station/scan", post(station_scan))
        .route("/api/peers/authorize", post(peers::authorize_browser))
        .route(
            "/attendance-station/peers/authorize",
            post(peers::authorize_station),
        )
        .route(
            "/api/peers/rendezvous",
            post(peers::rendezvous::browser_poll),
        )
        .route(
            "/attendance-station/peers/rendezvous",
            post(peers::rendezvous::station_poll),
        )
        .with_state(QrState {
            pool,
            origin,
            secret,
            rendezvous: Default::default(),
        })
}

fn respond(result: Reply) -> Response {
    let (mut response, cookie) = match result {
        Ok((value, cookie)) => (Json(value).into_response(), cookie),
        Err(status) => (
            (status, Json(json!({"error":status.canonical_reason()}))).into_response(),
            None,
        ),
    };
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        header::HeaderValue::from_static("no-store"),
    );
    if response.status() == StatusCode::TOO_MANY_REQUESTS {
        response
            .headers_mut()
            .insert(header::RETRY_AFTER, header::HeaderValue::from_static("60"));
    }
    if let Some(cookie) = cookie.and_then(|value| value.parse().ok()) {
        response.headers_mut().insert(header::SET_COOKIE, cookie);
    }
    response
}

fn unavailable(_: impl std::fmt::Debug) -> StatusCode {
    StatusCode::SERVICE_UNAVAILABLE
}

fn error(error: Error) -> StatusCode {
    match error {
        Error::Invalid | Error::StudentName(_) => StatusCode::BAD_REQUEST,
        Error::Forbidden => StatusCode::FORBIDDEN,
        Error::Conflict => StatusCode::CONFLICT,
        Error::NotFound => StatusCode::NOT_FOUND,
        Error::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
        Error::Other(_) => StatusCode::SERVICE_UNAVAILABLE,
    }
}

fn validate_post(state: &QrState, req: &Request) -> Result<(), StatusCode> {
    if req.method() == Method::POST
        && req
            .headers()
            .get(header::ORIGIN)
            .and_then(|value| value.to_str().ok())
            != Some(state.origin.as_str())
    {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(())
}

async fn json_body<T: DeserializeOwned>(request: Request) -> Result<T, StatusCode> {
    json_body_with_limit(request, 1024).await
}

async fn json_body_with_limit<T: DeserializeOwned>(
    request: Request,
    limit: usize,
) -> Result<T, StatusCode> {
    let content_type = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if content_type.split(';').next() != Some("application/json") {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    let bytes = to_bytes(request.into_body(), limit)
        .await
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    serde_json::from_slice(&bytes).map_err(|_| StatusCode::BAD_REQUEST)
}

fn browser(state: &QrState, headers: &HeaderMap) -> Result<(String, String), StatusCode> {
    let subject = headers
        .get("x-user-id")
        .and_then(|v| v.to_str().ok())
        .filter(|id| !id.is_empty() && id.len() <= 128)
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let token =
        session_identity::token(headers, &state.secret, state.origin.starts_with("https://"))
            .ok_or(StatusCode::UNAUTHORIZED)?;
    Ok((subject.to_owned(), token))
}

fn station(headers: &HeaderMap) -> Result<String, StatusCode> {
    let value = headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .filter_map(|v| v.trim().split_once('='))
        .find_map(|(name, value)| (name == COOKIE).then_some(value))
        .filter(|v| long_code(v))
        .ok_or(StatusCode::UNAUTHORIZED)?;
    Ok(oauth::hash(value.as_bytes()))
}

async fn grant(tx: &Transaction<'_>, owner: &str, lock: bool) -> Result<Grant, StatusCode> {
    let mut grant = access::load_with_lock(tx, owner, lock)
        .await
        .map_err(unavailable)?
        .filter(|g| !g.is_student() && g.can_read() && g.can_write() && !g.requires_setup())
        .ok_or(StatusCode::FORBIDDEN)?;
    grant.enable_browser_scope();
    Ok(grant)
}

fn bytes<const N: usize>() -> Result<[u8; N], StatusCode> {
    let mut bytes = [0; N];
    SystemRandom::new().fill(&mut bytes).map_err(unavailable)?;
    Ok(bytes)
}

fn pairing_code() -> Result<String, StatusCode> {
    Ok(bytes::<10>()?
        .into_iter()
        .map(|byte| char::from(PAIR_ALPHABET[usize::from(byte & 31)]))
        .collect())
}

fn long_code(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn magic_code(state: &QrState, id: &str, nonce: &str) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, state.secret.as_bytes());
    let message = format!("ashbal:attendance-station:link:v1:{id}:{nonce}");
    URL_SAFE_NO_PAD.encode(hmac::sign(&key, message.as_bytes()).as_ref())
}

fn pairing_id(cookie_digest: &str) -> String {
    oauth::hash(format!("ashbal:attendance-station:pairing:v1:{cookie_digest}").as_bytes())
}

async fn issue_link(
    state: &QrState,
    tx: &Transaction<'_>,
    id: &str,
    row: &Row,
    rotate: bool,
) -> Result<String, StatusCode> {
    let nonce = match row.get::<_, Option<String>>("link_nonce") {
        Some(nonce) if !rotate => nonce,
        _ => URL_SAFE_NO_PAD.encode(bytes::<32>()?),
    };
    let code = magic_code(state, id, &nonce);
    let hash = oauth::hash(code.as_bytes());
    if row.get::<_, Option<String>>("link_hash").as_deref() != Some(&hash) || rotate {
        tx.execute(
            "UPDATE qr_scan_sessions SET link_nonce=$2,link_hash=$3,
              cookie_hash=CASE WHEN $4 THEN NULL ELSE cookie_hash END,
              pair_hash=CASE WHEN $4 THEN NULL ELSE pair_hash END,
              pair_expires_at=CASE WHEN $4 THEN NULL ELSE pair_expires_at END
             WHERE id=$1::text::uuid",
            &[&id, &nonce, &hash, &rotate],
        )
        .await
        .map_err(unavailable)?;
    }
    Ok(code)
}

fn station_name() -> Result<String, StatusCode> {
    const COLORS: [&str; 8] = [
        "Amber", "Blue", "Coral", "Gold", "Green", "Jade", "Rose", "Silver",
    ];
    const TREES: [&str; 8] = [
        "Cedar", "Cypress", "Fig", "Olive", "Palm", "Pine", "Maple", "Willow",
    ];
    let [words, high, low] = bytes::<3>()?;
    let color = COLORS[usize::from(words & 7)];
    let tree = TREES[usize::from((words >> 3) & 7)];
    let number = u16::from_be_bytes([high, low]) % 1000;
    Ok(format!("{color} {tree} {number:03}"))
}

fn enabled(row: &Row) -> bool {
    row.get::<_, bool>("switched_on") && row.get::<_, bool>("active_window")
}

fn durable(row: &Row) -> bool {
    row.get::<_, Option<String>>("link_nonce").is_some()
}

fn station_summary(row: &Row, selected_date: Option<&str>) -> Value {
    let for_date = selected_date.is_none_or(|date| row.get::<_, String>("date") == date);
    json!({
        "sessionId": row.get::<_, String>("session_id"),
        "name": row.get::<_, String>("station_name"),
        "enabled": enabled(row) && for_date,
        "autoApprove": row.get::<_, bool>("auto_approve"),
        "ended": row.get::<_, bool>("ended"),
        "paired": row.get::<_, bool>("paired"),
        "expiresAt": row.get::<_, String>("expiry"),
    })
}

fn add_pairing_details(value: &mut Value, row: &Row, code: String) {
    value["pairingCode"] = json!(code);
    value["pairingExpiresAt"] = json!(row.get::<_, String>("pair_expiry"));
}

fn status(row: &Row, station_cookie_digest: Option<&str>) -> Value {
    let mut value = json!({"courseName":row.get::<_, String>("course_name"),"date":row.get::<_, String>("date"),"expiresAt":row.get::<_, String>("expiry"),"nextSequence":row.get::<_, i32>("last_sequence") + 1,"paired":row.get::<_, bool>("paired")});
    if let Some(digest) = station_cookie_digest {
        value["pairingId"] = json!(pairing_id(digest));
    } else {
        value["sessionId"] = json!(row.get::<_, String>("session_id"));
        value["courseId"] = json!(row.get::<_, String>("course"));
    }
    if row.get::<_, String>("mode") == "mounted" {
        value["name"] = json!(row.get::<_, String>("station_name"));
        value["enabled"] = json!(enabled(row));
        if station_cookie_digest.is_none() {
            value["ended"] = json!(row.get::<_, bool>("ended"));
            value["autoApprove"] = json!(row.get::<_, bool>("auto_approve"));
        }
    }
    value
}

async fn session(
    tx: &Transaction<'_>,
    selector: &str,
    value: &str,
    lock: bool,
) -> Result<Row, StatusCode> {
    let sql = format!(
        "SELECT {STATION_PROJECTION}, {SESSION_PROJECTION}, ({ACTIVE_WINDOW} AND {PARENT_ALIVE}) AS active_window
         FROM qr_scan_sessions q JOIN courses c ON c.id=q.course_id WHERE {selector}{}",
        if lock { " FOR UPDATE OF q" } else { "" }
    );
    tx.query_opt(&sql, &[&value])
        .await
        .map_err(unavailable)?
        .ok_or(StatusCode::GONE)
}

async fn browser_session(
    tx: &Transaction<'_>,
    owner: &str,
    token: &str,
) -> Result<String, StatusCode> {
    tx.query_opt(
        "SELECT id::text FROM neon_auth.session WHERE token=$1 AND \"userId\"::text=$2 AND \"expiresAt\">clock_timestamp()",
        &[&token, &owner],
    )
    .await
    .map_err(unavailable)?
    .map(|row| row.get(0))
    .ok_or(StatusCode::UNAUTHORIZED)
}

async fn stations(
    State(state): State<QrState>,
    Query(input): Query<StationList>,
    req: Request,
) -> Response {
    respond(list_stations(&state, input, req.headers()).await)
}

async fn list_stations(state: &QrState, input: StationList, headers: &HeaderMap) -> Reply {
    let (owner, token) = browser(state, headers)?;
    if !ledger::valid_uuid(&input.course_id) || !ledger::date(&input.date) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mut db = state.pool.get().await.map_err(unavailable)?;
    let tx = db.transaction().await.map_err(unavailable)?;
    let auth_id = browser_session(&tx, &owner, &token).await?;
    grant(&tx, &owner, true).await?;
    let sql = format!(
        "SELECT {STATION_PROJECTION}, ({ACTIVE_WINDOW} AND {PARENT_ALIVE}) AS active_window
         FROM qr_scan_sessions q JOIN courses c ON c.id=q.course_id
         WHERE q.owner_id=$1 AND q.course_id=$3::text::uuid AND q.mode='mounted'
           AND (q.link_nonce IS NOT NULL
             OR (q.auth_session_id=$2 AND {ACTIVE_WINDOW})
             OR EXISTS (SELECT 1 FROM qr_station_activity a WHERE a.station_id=q.id))
         ORDER BY q.ended, q.expires_at DESC, q.id"
    );
    let rows = tx
        .query(&sql, &[&owner, &auth_id, &input.course_id])
        .await
        .map_err(unavailable)?;
    let stations: Vec<Value> = rows
        .iter()
        .map(|row| station_summary(row, Some(&input.date)))
        .collect();
    tx.commit().await.map_err(unavailable)?;
    Ok((json!({"stations": stations}), None))
}

async fn create(State(state): State<QrState>, req: Request) -> Response {
    respond(create_session(&state, req).await)
}

async fn create_session(state: &QrState, req: Request) -> Reply {
    validate_post(state, &req)?;
    let (owner, token) = browser(state, req.headers())?;
    let input: Create = json_body(req).await?;
    if !ledger::valid_uuid(&input.course_id) || !ledger::date(&input.date) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let mounted = input.mode == Mode::Mounted;
    let mode = if mounted { "mounted" } else { "handheld" };
    let code = mounted.then(pairing_code).transpose()?;
    let name = mounted.then(station_name).transpose()?;
    let pair_hash = code.as_ref().map(|value| oauth::hash(value.as_bytes()));
    let mut db = state.pool.get().await.map_err(unavailable)?;
    let tx = db.transaction().await.map_err(unavailable)?;
    let auth_id = browser_session(&tx, &owner, &token).await?;
    // The grant locks the staff account so concurrent creation shares one station limit.
    let grant = grant(&tx, &owner, true).await?;
    if mounted {
        let count: i64 = tx
            .query_one(
                "SELECT count(*) FROM qr_scan_sessions q WHERE q.owner_id=$1 AND q.mode='mounted'
                   AND NOT q.ended AND (q.link_nonce IS NOT NULL OR q.expires_at>clock_timestamp()
                   OR EXISTS (SELECT 1 FROM qr_station_activity a WHERE a.station_id=q.id))",
                &[&owner],
            )
            .await
            .map_err(unavailable)?
            .get(0);
        if count >= STATION_LIMIT {
            return Err(StatusCode::CONFLICT);
        }
    }
    tx.execute(
        "DELETE FROM qr_scan_sessions WHERE id IN (
           SELECT q.id FROM qr_scan_sessions q WHERE q.expires_at<clock_timestamp()-interval '1 day'
             AND q.link_nonce IS NULL
             AND NOT EXISTS (SELECT 1 FROM qr_station_activity a WHERE a.station_id=q.id)
           LIMIT 100 FOR UPDATE OF q SKIP LOCKED
         )",
        &[],
    )
    .await
    .map_err(unavailable)?;
    let sql = format!(
        r#"INSERT INTO qr_scan_sessions
             (owner_id,auth_session_id,course_id,session_date,mode,expires_at,pair_hash,pair_expires_at,station_name)
           SELECT $1,$2,c.id,$4::text::date,$5,{SESSION_EXPIRY},$6,
             CASE WHEN $5='mounted' THEN clock_timestamp()+interval '3 minutes' END,
             COALESCE($8::text,'Station')
           FROM courses c JOIN neon_auth.session s ON s.id::text=$2
           WHERE c.id=$3::text::uuid AND c.open AND s."expiresAt">clock_timestamp()
             AND ($5<>'mounted' OR $4::text::date=(clock_timestamp() AT TIME ZONE 'Asia/Damascus')::date)
           RETURNING id::text"#
    );
    let row = tx
        .query_opt(
            &sql,
            &[
                &owner,
                &auth_id,
                &input.course_id,
                &input.date,
                &mode,
                &pair_hash,
                &grant.expires_at(),
                &name,
            ],
        )
        .await
        .map_err(unavailable)?
        .ok_or(StatusCode::FORBIDDEN)?;
    let id: String = row.get(0);
    let row = session(&tx, "q.id=$1::text::uuid", &id, false).await?;
    let mut value = status(&row, None);
    if let Some(code) = code {
        add_pairing_details(&mut value, &row, code);
        value["magicCode"] = json!(issue_link(state, &tx, &id, &row, false).await?);
        record_activity(&tx, &id, &input.date, "enabled", None).await?;
    }
    tx.commit().await.map_err(unavailable)?;
    Ok((value, None))
}

enum Credential {
    Staff {
        id: String,
        owner: String,
        token: String,
    },
    Station {
        digest: String,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Access {
    Read,
    Progress,
    Scan,
    Update,
    End,
    Activity,
    Review,
}

impl Credential {
    fn staff(state: &QrState, id: String, req: &Request) -> Result<Self, StatusCode> {
        if !ledger::valid_uuid(&id) {
            return Err(StatusCode::BAD_REQUEST);
        }
        let (owner, token) = browser(state, req.headers())?;
        Ok(Self::Staff { id, owner, token })
    }

    fn station(req: &Request) -> Result<Self, StatusCode> {
        Ok(Self::Station {
            digest: station(req.headers())?,
        })
    }

    fn mounted(&self) -> bool {
        matches!(self, Self::Station { .. })
    }

    async fn lookup(&self, tx: &Transaction<'_>, lock: bool) -> Result<Row, StatusCode> {
        match self {
            Self::Staff { id, .. } => session(tx, "q.id=$1::text::uuid", id, lock).await,
            Self::Station { digest } => {
                session(tx, "q.cookie_hash=$1 AND q.mode='mounted'", digest, lock).await
            }
        }
    }
}

async fn authorize(
    tx: &Transaction<'_>,
    key: &Credential,
    access: Access,
) -> Result<(Row, Grant, Option<String>), StatusCode> {
    let candidate = key.lookup(tx, false).await?;
    let owner: String = candidate.get("owner_id");
    let mounted = candidate.get::<_, String>("mode") == "mounted";
    let staff_session = if let Credential::Staff {
        owner: subject,
        token,
        ..
    } = key
    {
        if *subject != owner || (access == Access::Scan && mounted) {
            return Err(StatusCode::FORBIDDEN);
        }
        let auth_id = browser_session(tx, subject, token).await?;
        if !mounted && candidate.get::<_, String>("auth_session_id") != auth_id {
            return Err(StatusCode::GONE);
        }
        Some(auth_id)
    } else {
        None
    };
    let grant = grant(tx, &owner, access != Access::Progress).await?;
    let lock = matches!(
        access,
        Access::Scan | Access::Update | Access::End | Access::Review
    );
    let row = key.lookup(tx, lock).await?;
    if matches!(access, Access::End | Access::Activity | Access::Review) {
        return Ok((row, grant, staff_session));
    }
    if row.get::<_, bool>("ended") || !row.get::<_, bool>("course_open") {
        return Err(StatusCode::GONE);
    }
    let may_wait = mounted && (durable(&row) || staff_session.is_some());
    if !row.get::<_, bool>("active_window") && !may_wait {
        return Err(StatusCode::GONE);
    }
    Ok((row, grant, staff_session))
}

async fn staff_status(
    State(state): State<QrState>,
    Path(id): Path<String>,
    req: Request,
) -> Response {
    respond(
        async move {
            let key = Credential::staff(&state, id, &req)?;
            read_status(&state, key).await
        }
        .await,
    )
}

fn station_setup(result: Reply) -> Response {
    let mut response = respond(result);
    if response.status().is_success() {
        response
            .headers_mut()
            .insert("x-ashbal-peers", header::HeaderValue::from_static("1"));
    }
    response
}

async fn station_status(State(state): State<QrState>, req: Request) -> Response {
    station_setup(
        async move {
            let key = Credential::station(&req)?;
            read_status(&state, key).await
        }
        .await,
    )
}

async fn read_status(state: &QrState, key: Credential) -> Reply {
    let mut db = state.pool.get().await.map_err(unavailable)?;
    let tx = db.transaction().await.map_err(unavailable)?;
    let (row, _, _) = authorize(&tx, &key, Access::Read).await?;
    let value = status(
        &row,
        match &key {
            Credential::Station { digest } => Some(digest),
            Credential::Staff { .. } => None,
        },
    );
    tx.commit().await.map_err(unavailable)?;
    Ok((value, None))
}

async fn station_progress(State(state): State<QrState>, req: Request) -> Response {
    respond(
        async move {
            let key = Credential::station(&req)?;
            let mut db = state.pool.get().await.map_err(unavailable)?;
            let tx = db
                .build_transaction()
                .read_only(true)
                .start()
                .await
                .map_err(unavailable)?;
            let (station, _, _) = authorize(&tx, &key, Access::Progress).await?;
            let id: String = station.get("session_id");
            let digest: String = station.get("cookie_hash");
            let rows = course_competition(&tx, &id, Some(&digest)).await?;
            let progress = rows
                .iter()
                .find(|row| row.get::<_, Option<&str>>("session_id") == Some(id.as_str()))
                .ok_or(StatusCode::GONE)?;
            let value = json!({
                "today": progress.get::<_, i64>("today"),
                "yesterday": progress.get::<_, i64>("yesterday"),
                "rank": progress.get::<_, Option<i64>>("today_rank"),
                "rankedStations": progress.get::<_, i64>("ranked_stations"),
                "competition": competition_value(&rows, Some(&id)),
            });
            tx.commit().await.map_err(unavailable)?;
            Ok((value, None))
        }
        .await,
    )
}

async fn competition(
    State(state): State<QrState>,
    Query(input): Query<CompetitionQuery>,
    req: Request,
) -> Response {
    respond(
        async move {
            let (owner, token) = browser(&state, req.headers())?;
            if !ledger::valid_uuid(&input.course_id) {
                return Err(StatusCode::BAD_REQUEST);
            }
            let mut db = state.pool.get().await.map_err(unavailable)?;
            let tx = db
                .build_transaction()
                .read_only(true)
                .start()
                .await
                .map_err(unavailable)?;
            browser_session(&tx, &owner, &token).await?;
            access::load_with_lock(&tx, &owner, false)
                .await
                .map_err(unavailable)?
                .filter(|g| !g.is_student() && g.can_read() && !g.requires_setup())
                .ok_or(StatusCode::FORBIDDEN)?;
            tx.query_opt(
                "SELECT 1 FROM courses WHERE id=$1::text::uuid",
                &[&input.course_id],
            )
            .await
            .map_err(unavailable)?
            .ok_or(StatusCode::NOT_FOUND)?;
            let rows = course_competition(&tx, &input.course_id, None).await?;
            let value = competition_value(&rows, None);
            tx.commit().await.map_err(unavailable)?;
            Ok((value, None))
        }
        .await,
    )
}

async fn course_competition(
    tx: &Transaction<'_>,
    course_or_station_id: &str,
    cookie_hash: Option<&str>,
) -> Result<Vec<Row>, StatusCode> {
    tx.query(
        r#"WITH course AS (
            SELECT $1::text::uuid AS id WHERE $2::text IS NULL
            UNION ALL
            SELECT q.course_id
            FROM qr_scan_sessions q JOIN courses c ON c.id=q.course_id
            WHERE q.id=$1::text::uuid AND q.cookie_hash=$2 AND NOT q.ended AND c.open
          ), day AS (
            SELECT (statement_timestamp() AT TIME ZONE 'Asia/Damascus')::date AS today
          ), totals AS (
            SELECT q.id::text AS session_id, q.station_name, NOT q.ended AS active,
              count(*) FILTER (WHERE a.session_date=day.today) AS today,
              count(*) FILTER (WHERE a.session_date=day.today-1) AS yesterday,
              count(a.sequence) AS total
            FROM course JOIN qr_scan_sessions q ON q.course_id=course.id CROSS JOIN day
            LEFT JOIN qr_station_activity a ON a.station_id=q.id AND (a.kind='approved' OR a.auto_approved)
            WHERE q.mode='mounted'
            GROUP BY q.id, q.station_name, q.ended
            HAVING NOT q.ended OR count(a.sequence) > 0
          ), ranked AS (
            SELECT *,
              CASE WHEN active AND today>0 THEN rank() OVER (PARTITION BY active ORDER BY today DESC) END AS today_rank,
              CASE WHEN yesterday>0 THEN rank() OVER (ORDER BY yesterday DESC) END AS yesterday_rank,
              CASE WHEN total>0 THEN rank() OVER (ORDER BY total DESC) END AS total_rank,
              count(*) FILTER (WHERE active AND today>0) OVER () AS ranked_stations
            FROM totals
          )
          SELECT day.today::text AS day_today, (day.today-1)::text AS day_yesterday, ranked.*
          FROM course CROSS JOIN day LEFT JOIN ranked ON true
          ORDER BY active DESC, ranked.today DESC, total DESC, station_name ASC, session_id ASC"#,
        &[&course_or_station_id, &cookie_hash],
    )
    .await
    .map_err(unavailable)
}

fn competition_value(rows: &[Row], paired_id: Option<&str>) -> Value {
    let stations: Vec<Value> = rows
        .iter()
        .filter_map(|row| {
            let id = row.get::<_, Option<&str>>("session_id")?;
            let mut value = json!({
                "name": row.get::<_, &str>("station_name"),
                "active": row.get::<_, bool>("active"),
                "today": row.get::<_, i64>("today"),
                "yesterday": row.get::<_, i64>("yesterday"),
                "total": row.get::<_, i64>("total"),
                "todayRank": row.get::<_, Option<i64>>("today_rank"),
                "yesterdayRank": row.get::<_, Option<i64>>("yesterday_rank"),
                "totalRank": row.get::<_, Option<i64>>("total_rank"),
            });
            match paired_id {
                Some(paired_id) => value["current"] = json!(id == paired_id),
                None => value["sessionId"] = json!(id),
            }
            Some(value)
        })
        .collect();
    json!({
        "today": rows[0].get::<_, &str>("day_today"),
        "yesterday": rows[0].get::<_, &str>("day_yesterday"),
        "stations": stations,
    })
}

async fn record_activity(
    tx: &Transaction<'_>,
    id: &str,
    date: &str,
    kind: &str,
    student_id: Option<&str>,
) -> Result<(), StatusCode> {
    tx.execute(
        "INSERT INTO qr_station_activity(station_id,session_date,kind,student_id,auto_approved)
         VALUES ($1::text::uuid,$2::text::date,
           CASE WHEN $3='auto_approved' THEN 'saved' ELSE $3 END,$4::text::uuid,$3='auto_approved')",
        &[&id, &date, &kind, &student_id],
    )
    .await
    .map_err(unavailable)?;
    Ok(())
}

async fn station_activity(
    State(state): State<QrState>,
    Path(id): Path<String>,
    Query(page): Query<ActivityPage>,
    req: Request,
) -> Response {
    respond(
        async move {
            let key = Credential::staff(&state, id.clone(), &req)?;
            if page.before.is_some_and(|before| before <= 0) {
                return Err(StatusCode::BAD_REQUEST);
            }
            let mut db = state.pool.get().await.map_err(unavailable)?;
            let tx = db.transaction().await.map_err(unavailable)?;
            let (row, _, _) = authorize(&tx, &key, Access::Activity).await?;
            if row.get::<_, String>("mode") != "mounted" {
                return Err(StatusCode::FORBIDDEN);
            }
            let rows = tx
                .query(
                    r#"SELECT a.sequence::text AS id, a.session_date::text AS date, a.kind, a.auto_approved,
                        to_char(a.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
                        s.name, public.ashbal_student_name_qualifier(
                          s.id,s.name,s.first_name,s.last_name,s.father_name,s.birth_year
                        ) AS qualifier
                       FROM qr_station_activity a LEFT JOIN students s ON s.id=a.student_id
                       WHERE a.station_id=$1::text::uuid AND ($2::bigint IS NULL OR a.sequence<$2)
                       ORDER BY a.sequence DESC LIMIT $3"#,
                    &[&id, &page.before, &((ACTIVITY_PAGE_SIZE + 1) as i64)],
                )
                .await
                .map_err(unavailable)?;
            let entries: Vec<Value> = rows
                .iter()
                .take(ACTIVITY_PAGE_SIZE)
                .map(|row| {
                    let name = row.get::<_, Option<String>>("name").map(|name| {
                        crate::staff_reads::student_display_name(name, row.get("qualifier"))
                    });
                    let mut entry = json!({
                        "id":row.get::<_, String>("id"),
                        "at":row.get::<_, String>("at"),
                        "date":row.get::<_, String>("date"),
                        "kind":row.get::<_, String>("kind"),
                        "studentName":name,
                    });
                    if row.get::<_, bool>("auto_approved") {
                        entry["autoApproved"] = json!(true);
                    }
                    entry
                })
                .collect();
            let next_before = (rows.len() > ACTIVITY_PAGE_SIZE)
                .then(|| rows[ACTIVITY_PAGE_SIZE - 1].get::<_, String>("id"));
            tx.commit().await.map_err(unavailable)?;
            Ok((json!({"entries":entries,"nextBefore":next_before}), None))
        }
        .await,
    )
}

async fn update_station(
    State(state): State<QrState>,
    Path(id): Path<String>,
    req: Request,
) -> Response {
    respond(update_station_session(&state, id, req).await)
}

async fn update_station_session(state: &QrState, id: String, req: Request) -> Reply {
    validate_post(state, &req)?;
    let key = Credential::staff(state, id.clone(), &req)?;
    let action: StationAction = json_body(req).await?;
    let mut db = state.pool.get().await.map_err(unavailable)?;
    let tx = db.transaction().await.map_err(unavailable)?;
    let (row, grant, staff_session) = authorize(&tx, &key, Access::Update).await?;
    if row.get::<_, String>("mode") != "mounted" {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut code = None;
    let mut link = None;
    match action {
        StationAction::Rename { name } => {
            let trimmed = name.trim();
            if !(1..=60).contains(&trimmed.chars().count()) || name.chars().any(char::is_control) {
                return Err(StatusCode::BAD_REQUEST);
            }
            tx.execute(
                "UPDATE qr_scan_sessions SET station_name=$2 WHERE id=$1::text::uuid",
                &[&id, &trimmed],
            )
            .await
            .map_err(unavailable)?;
        }
        StationAction::SetEnabled {
            enabled: true,
            date,
        } => {
            let auth_id = staff_session.ok_or(StatusCode::UNAUTHORIZED)?;
            let current_date: String = row.get("date");
            let date = date.as_deref().unwrap_or(&current_date);
            if !ledger::date(date) {
                return Err(StatusCode::BAD_REQUEST);
            }
            let same_session = row.get::<_, String>("auth_session_id") == auth_id;
            enable_station(&tx, &id, &auth_id, date, grant.expires_at()).await?;
            if !enabled(&row) || date != current_date || !same_session {
                record_activity(&tx, &id, date, "enabled", None).await?;
            }
        }
        StationAction::SetEnabled { enabled: false, .. } => {
            if row.get("switched_on") {
                tx.execute(
                    "UPDATE qr_scan_sessions SET enabled=false WHERE id=$1::text::uuid",
                    &[&id],
                )
                .await
                .map_err(unavailable)?;
                record_activity(&tx, &id, row.get("date"), "disabled", None).await?;
            }
        }
        StationAction::SetAutoApprove { auto_approve } => {
            tx.execute(
                "UPDATE qr_scan_sessions SET auto_approve=$2 WHERE id=$1::text::uuid",
                &[&id, &auto_approve],
            )
            .await
            .map_err(unavailable)?;
        }
        StationAction::NewCode => {
            if row.get::<_, bool>("paired") || !enabled(&row) {
                return Err(StatusCode::CONFLICT);
            }
            let generated = pairing_code()?;
            let hash = oauth::hash(generated.as_bytes());
            tx.execute(
                "UPDATE qr_scan_sessions SET pair_hash=$2,pair_expires_at=clock_timestamp()+interval '3 minutes' WHERE id=$1::text::uuid",
                &[&id, &hash],
            )
            .await
            .map_err(unavailable)?;
            code = Some(generated);
        }
        StationAction::GetLink => {
            link = Some(issue_link(state, &tx, &id, &row, false).await?);
        }
        StationAction::RotateLink => {
            link = Some(issue_link(state, &tx, &id, &row, true).await?);
            record_activity(&tx, &id, row.get("date"), "link_rotated", None).await?;
        }
    }
    let row = key.lookup(&tx, false).await?;
    let mut value = station_summary(&row, None);
    if let Some(code) = code {
        add_pairing_details(&mut value, &row, code);
    }
    if let Some(link) = link {
        value["magicCode"] = json!(link);
    }
    tx.commit().await.map_err(unavailable)?;
    Ok((value, None))
}

async fn enable_station(
    tx: &Transaction<'_>,
    id: &str,
    auth_id: &str,
    date: &str,
    grant_expiry: Option<&str>,
) -> Result<(), StatusCode> {
    let changed = tx
        .execute(
            r#"UPDATE qr_scan_sessions q SET enabled=true, auth_session_id=$2,
                 session_date=$3::text::date,
                 last_digest=CASE WHEN q.session_date=$3::text::date THEN q.last_digest END,
                 expires_at=CASE
                   WHEN q.auth_session_id=$2 AND q.session_date=$3::text::date
                     AND q.expires_at>clock_timestamp() THEN q.expires_at
                   ELSE LEAST(clock_timestamp()+interval '4 hours',s."expiresAt",$4::text::timestamptz,
                     (date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Damascus')+interval '1 day')
                     AT TIME ZONE 'Asia/Damascus')
                 END
               FROM neon_auth.session s WHERE q.id=$1::text::uuid AND s.id::text=$2
                 AND s."userId"::text=q.owner_id AND s."expiresAt">clock_timestamp()
                 AND $3::text::date=(clock_timestamp() AT TIME ZONE 'Asia/Damascus')::date"#,
            &[&id, &auth_id, &date, &grant_expiry],
        )
        .await
        .map_err(unavailable)?;
    if changed == 0 {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(())
}

async fn end(State(state): State<QrState>, Path(id): Path<String>, req: Request) -> Response {
    respond(
        async move {
            validate_post(&state, &req)?;
            let key = Credential::staff(&state, id.clone(), &req)?;
            let mut db = state.pool.get().await.map_err(unavailable)?;
            let tx = db.transaction().await.map_err(unavailable)?;
            let (row, _, _) = authorize(&tx, &key, Access::End).await?;
            if !row.get::<_, bool>("ended") {
                tx.execute(
                    "UPDATE qr_scan_sessions SET ended=true,enabled=false,cookie_hash=NULL,
                       link_hash=NULL,pair_hash=NULL,pair_expires_at=NULL WHERE id=$1::text::uuid",
                    &[&id],
                )
                .await
                .map_err(unavailable)?;
                if row.get::<_, String>("mode") == "mounted" {
                    record_activity(&tx, &id, row.get("date"), "deleted", None).await?;
                }
            }
            tx.commit().await.map_err(unavailable)?;
            Ok((json!({"ended":true}), None))
        }
        .await,
    )
}

async fn pair(State(state): State<QrState>, req: Request) -> Response {
    station_setup(pair_station(&state, req).await)
}

async fn pair_station(state: &QrState, req: Request) -> Reply {
    validate_post(state, &req)?;
    let existing_cookie = station(req.headers()).ok();
    let source = req
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| info.0.ip().to_string());
    let Pair { code } = json_body(req).await?;
    let mut db = state.pool.get().await.map_err(unavailable)?;
    let limit_sql = "INSERT INTO qr_pair_limits AS q (bucket,window_start,attempts) VALUES ($1,clock_timestamp(),1) ON CONFLICT(bucket) DO UPDATE SET window_start=CASE WHEN q.window_start <= clock_timestamp()-interval '1 minute' THEN clock_timestamp() ELSE q.window_start END, attempts=CASE WHEN q.window_start <= clock_timestamp()-interval '1 minute' THEN 1 ELSE LEAST(q.attempts+1,121) END RETURNING attempts";
    let global: i32 = db
        .query_one(limit_sql, &[&"global"])
        .await
        .map_err(unavailable)?
        .get(0);
    if global > 120 {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    if let Some(source) = source {
        let count: i32 = db
            .query_one(limit_sql, &[&source])
            .await
            .map_err(unavailable)?
            .get(0);
        if count > 10 {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
    }
    db.execute("DELETE FROM qr_pair_limits WHERE bucket IN (SELECT bucket FROM qr_pair_limits WHERE window_start < clock_timestamp()-interval '1 day' LIMIT 50)", &[]).await.map_err(unavailable)?;
    let trimmed = code.trim();
    let magic = long_code(trimmed);
    let legacy = trimmed.to_ascii_uppercase();
    if !magic && (legacy.len() != 10 || !legacy.bytes().all(|c| PAIR_ALPHABET.contains(&c))) {
        return Err(StatusCode::GONE);
    }
    let hash = oauth::hash(if magic { trimmed } else { &legacy }.as_bytes());
    let cookie_value = URL_SAFE_NO_PAD.encode(bytes::<32>()?);
    let cookie_digest = oauth::hash(cookie_value.as_bytes());
    let tx = db.transaction().await.map_err(unavailable)?;
    let selector = if magic {
        "q.link_hash=$1 AND q.mode='mounted'"
    } else {
        "q.pair_hash=$1 AND q.pair_expires_at>clock_timestamp() AND q.mode='mounted'"
    };
    let candidate = session(&tx, selector, &hash, false).await?;
    grant(&tx, candidate.get("owner_id"), true).await?;
    let row = session(&tx, selector, &hash, true).await?;
    if row.get::<_, bool>("ended")
        || !row.get::<_, bool>("course_open")
        || (!magic && !enabled(&row))
    {
        return Err(StatusCode::GONE);
    }
    let id: String = row.get("session_id");
    if magic {
        let nonce: Option<String> = row.get("link_nonce");
        let valid = nonce
            .is_some_and(|nonce| oauth::hash(magic_code(state, &id, &nonce).as_bytes()) == hash);
        if !valid {
            return Err(StatusCode::GONE);
        }
        if let Some(digest) = existing_cookie.as_deref() {
            if row.get::<_, Option<&str>>("cookie_hash") == Some(digest) {
                let value = status(&row, Some(digest));
                tx.commit().await.map_err(unavailable)?;
                return Ok((value, None));
            }
        }
    }
    tx.execute("UPDATE qr_scan_sessions SET cookie_hash=$2,pair_hash=NULL,pair_expires_at=NULL WHERE id=$1::text::uuid", &[&id,&cookie_digest]).await.map_err(unavailable)?;
    record_activity(&tx, &id, row.get("date"), "connected", None).await?;
    let mut value = status(&row, Some(&cookie_digest));
    value["paired"] = json!(true);
    tx.commit().await.map_err(unavailable)?;
    let secure = if state.origin.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    let max_age = if magic {
        30 * 24 * 60 * 60
    } else {
        4 * 60 * 60
    };
    let cookie = format!(
        "{COOKIE}={cookie_value}; Path=/attendance-station; Max-Age={max_age}; HttpOnly; SameSite=Strict{secure}"
    );
    Ok((value, Some(cookie)))
}

async fn staff_scan(
    State(state): State<QrState>,
    Path(id): Path<String>,
    req: Request,
) -> Response {
    respond(
        async {
            let key = Credential::staff(&state, id, &req)?;
            run_scan(&state, key, req).await
        }
        .await,
    )
}

async fn station_scan(State(state): State<QrState>, req: Request) -> Response {
    respond(
        async {
            let key = Credential::station(&req)?;
            run_scan(&state, key, req).await
        }
        .await,
    )
}

async fn run_scan(state: &QrState, key: Credential, req: Request) -> Reply {
    validate_post(state, &req)?;
    let input: Scan = json_body(req).await?;
    if !(1..i32::MAX).contains(&input.sequence)
        || input.qr.len() > 256
        || input
            .date
            .as_deref()
            .is_some_and(|date| !ledger::date(date))
    {
        return Err(StatusCode::BAD_REQUEST);
    }
    let hash = oauth::hash(input.qr.as_bytes());
    let mut db = state.pool.get().await.map_err(unavailable)?;
    let tx = db.transaction().await.map_err(unavailable)?;
    let (row, grant, _) = authorize(&tx, &key, Access::Scan).await?;
    if let Some(expected) = input.pairing_id {
        match &key {
            Credential::Station { digest } if expected == pairing_id(digest) => {}
            Credential::Station { .. } => return Err(StatusCode::CONFLICT),
            Credential::Staff { .. } => return Err(StatusCode::BAD_REQUEST),
        }
    }
    if !enabled(&row) {
        return Err(StatusCode::LOCKED);
    }
    let last: i32 = row.get("last_sequence");
    let course: String = row.get("course");
    let date: String = row.get("date");
    if input.date.is_some_and(|expected| expected != date) {
        return Err(StatusCode::CONFLICT);
    }
    let (outcome, name, mark) = if input.sequence == last
        && row.get::<_, Option<String>>("last_digest").as_deref() == Some(hash.as_str())
    {
        let current = qr_scan::scan(
            &tx,
            &grant,
            &course,
            &date,
            &input.qr,
            qr_scan::ScanMode::Revalidate,
        )
        .await
        .map_err(error)?;
        if current.student_id.is_none()
            || current.student_id != row.get::<_, Option<String>>("last_student")
        {
            ("unavailable".to_owned(), None, None)
        } else {
            (
                row.get::<_, Option<String>>("last_outcome")
                    .ok_or(StatusCode::CONFLICT)?,
                current.student_name,
                row.get("last_status"),
            )
        }
    } else if input.sequence == last + 1 {
        let mode = if key.mounted() && !row.get::<_, bool>("auto_approve") {
            qr_scan::ScanMode::Submit
        } else {
            qr_scan::ScanMode::Record
        };
        let result = qr_scan::scan(&tx, &grant, &course, &date, &input.qr, mode)
            .await
            .map_err(error)?;
        let id: String = row.get("session_id");
        tx.execute("UPDATE qr_scan_sessions SET last_sequence=$2,last_digest=$3,last_outcome=$4,last_status=$5,last_student_id=$6::text::uuid WHERE id=$1::text::uuid", &[&id,&input.sequence,&hash,&result.outcome,&result.status,&result.student_id]).await.map_err(unavailable)?;
        if result.outcome == "submitted" {
            review::submit(
                &tx,
                &id,
                &date,
                result
                    .student_id
                    .as_deref()
                    .ok_or(StatusCode::SERVICE_UNAVAILABLE)?,
            )
            .await?;
        } else if key.mounted() {
            let kind = match result.outcome {
                "saved" => "auto_approved",
                outcome => outcome,
            };
            record_activity(&tx, &id, &date, kind, result.student_id.as_deref()).await?;
        }
        (
            result.outcome.to_owned(),
            result.student_name,
            result.status,
        )
    } else {
        return Err(StatusCode::CONFLICT);
    };
    tx.commit().await.map_err(unavailable)?;
    let mounted = key.mounted();
    let visible = match (mounted, outcome.as_str()) {
        (_, "unavailable") | (true, "already_marked") => "ask_staff",
        _ => &outcome,
    };
    let mut value = json!({"outcome":visible});
    if !mounted {
        if let Some(name) = name {
            value["studentName"] = json!(name);
        }
        if let Some(mark) = mark {
            value["status"] = json!(mark);
        }
    }
    Ok((value, None))
}
