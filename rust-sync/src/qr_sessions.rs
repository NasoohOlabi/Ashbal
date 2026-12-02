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
use ring::rand::{SecureRandom, SystemRandom};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use tokio_postgres::{Row, Transaction};

use crate::{
    access::{self, Grant},
    ledger, oauth, qr_scan, session_identity,
    writes::Error,
};

#[derive(Clone)]
struct QrState {
    pool: Pool,
    origin: String,
    secret: Arc<str>,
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
#[serde(deny_unknown_fields)]
struct Scan {
    sequence: i32,
    qr: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StationList {
    course_id: String,
    date: String,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum StationAction {
    Rename { name: String },
    SetEnabled { enabled: bool },
    NewCode,
}

const COOKIE: &str = "ashbal_attendance_station";
const PAIR_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const STATION_PROJECTION: &str = "q.id::text AS session_id, q.station_name, q.enabled, q.cookie_hash IS NOT NULL AS paired, to_char(q.expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS expiry";
const SESSION_PROJECTION: &str = "q.mode, q.owner_id, q.auth_session_id, q.course_id::text AS course, q.session_date::text AS date, q.last_student_id::text AS last_student, q.last_sequence, q.last_digest, q.last_outcome, q.last_status, c.name AS course_name, c.open AS course_open, (q.ended OR q.expires_at <= clock_timestamp()) AS expired, to_char(q.pair_expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"') AS pair_expiry";
const STATION_LIMIT: i64 = 24;

pub(crate) fn router(pool: Pool, origin: String, secret: Arc<str>) -> Router {
    Router::new()
        .route("/api/attendance/qr/sessions", get(stations).post(create))
        .route("/api/attendance/qr/sessions/{id}", get(staff_status))
        .route("/api/attendance/qr/sessions/{id}/end", post(end))
        .route("/api/attendance/qr/sessions/{id}/scan", post(staff_scan))
        .route(
            "/api/attendance/qr/sessions/{id}/station",
            post(update_station),
        )
        .route("/attendance-station/pair", post(pair))
        .route("/attendance-station/status", get(station_status))
        .route("/attendance-station/scan", post(station_scan))
        .with_state(QrState {
            pool,
            origin,
            secret,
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
    let content_type = request
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    if content_type.split(';').next() != Some("application/json") {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    let bytes = to_bytes(request.into_body(), 1024)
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
        .filter(|v| {
            v.len() == 43
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        })
        .ok_or(StatusCode::UNAUTHORIZED)?;
    Ok(oauth::hash(value.as_bytes()))
}

async fn grant(tx: &Transaction<'_>, owner: &str) -> Result<Grant, StatusCode> {
    let mut grant = access::load(tx, owner)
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

fn station_summary(row: &Row) -> Value {
    json!({
        "sessionId": row.get::<_, String>("session_id"),
        "name": row.get::<_, String>("station_name"),
        "enabled": row.get::<_, bool>("enabled"),
        "paired": row.get::<_, bool>("paired"),
        "expiresAt": row.get::<_, String>("expiry"),
    })
}

fn add_pairing_details(value: &mut Value, row: &Row, code: String) {
    value["pairingCode"] = json!(code);
    value["pairingExpiresAt"] = json!(row.get::<_, String>("pair_expiry"));
}

fn status(row: &Row, mounted: bool) -> Value {
    let mut value = json!({"courseName":row.get::<_, String>("course_name"),"date":row.get::<_, String>("date"),"expiresAt":row.get::<_, String>("expiry"),"nextSequence":row.get::<_, i32>("last_sequence") + 1,"paired":row.get::<_, bool>("paired")});
    if !mounted {
        value["sessionId"] = json!(row.get::<_, String>("session_id"));
        value["courseId"] = json!(row.get::<_, String>("course"));
    }
    if row.get::<_, String>("mode") == "mounted" {
        value["name"] = json!(row.get::<_, String>("station_name"));
        value["enabled"] = json!(row.get::<_, bool>("enabled"));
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
        "SELECT {STATION_PROJECTION}, {SESSION_PROJECTION} FROM qr_scan_sessions q JOIN courses c ON c.id=q.course_id WHERE {selector}{}",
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
    grant(&tx, &owner).await?;
    let sql = format!(
        "SELECT {STATION_PROJECTION} FROM qr_scan_sessions q JOIN courses c ON c.id=q.course_id
         WHERE q.owner_id=$1 AND q.auth_session_id=$2 AND q.course_id=$3::text::uuid
           AND q.session_date=$4::text::date AND q.mode='mounted' AND NOT q.ended
           AND q.expires_at>clock_timestamp() AND c.open
         ORDER BY q.expires_at, q.id"
    );
    let rows = tx
        .query(&sql, &[&owner, &auth_id, &input.course_id, &input.date])
        .await
        .map_err(unavailable)?;
    let stations: Vec<Value> = rows.iter().map(station_summary).collect();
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
    let grant = grant(&tx, &owner).await?;
    if mounted {
        let count: i64 = tx
            .query_one(
                "SELECT count(*) FROM qr_scan_sessions WHERE owner_id=$1 AND auth_session_id=$2 AND mode='mounted' AND NOT ended AND expires_at>clock_timestamp()",
                &[&owner, &auth_id],
            )
            .await
            .map_err(unavailable)?
            .get(0);
        if count >= STATION_LIMIT {
            return Err(StatusCode::CONFLICT);
        }
    }
    tx.execute("DELETE FROM qr_scan_sessions WHERE id IN (SELECT id FROM qr_scan_sessions WHERE expires_at < clock_timestamp() - interval '1 day' LIMIT 100)", &[]).await.map_err(unavailable)?;
    let row = tx.query_opt("INSERT INTO qr_scan_sessions (owner_id,auth_session_id,course_id,session_date,mode,expires_at,pair_hash,pair_expires_at,station_name) SELECT $1,$2,c.id,$4::text::date,$5,LEAST(clock_timestamp()+interval '4 hours',s.\"expiresAt\",$7::text::timestamptz,CASE WHEN $5='mounted' THEN (date_trunc('day',clock_timestamp() AT TIME ZONE 'Asia/Damascus')+interval '1 day') AT TIME ZONE 'Asia/Damascus' END),$6,CASE WHEN $5='mounted' THEN clock_timestamp()+interval '3 minutes' END,COALESCE($8::text,'Station') FROM courses c JOIN neon_auth.session s ON s.id::text=$2 WHERE c.id=$3::text::uuid AND c.open AND ($5<>'mounted' OR $4::text::date=(clock_timestamp() AT TIME ZONE 'Asia/Damascus')::date) RETURNING id::text", &[&owner,&auth_id,&input.course_id,&input.date,&mode,&pair_hash,&grant.expires_at(),&name]).await.map_err(unavailable)?.ok_or(StatusCode::FORBIDDEN)?;
    let id: String = row.get(0);
    let row = session(&tx, "q.id=$1::text::uuid", &id, false).await?;
    let mut value = status(&row, false);
    if let Some(code) = code {
        add_pairing_details(&mut value, &row, code);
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
    Scan,
    Update,
    End,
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

async fn parent_grant(
    tx: &Transaction<'_>,
    row: &Row,
    browser_token: Option<&str>,
) -> Result<Grant, StatusCode> {
    let owner: String = row.get("owner_id");
    let id: String = row.get("auth_session_id");
    let alive = tx.query_opt("SELECT 1 FROM neon_auth.session WHERE id::text=$1 AND \"userId\"::text=$2 AND \"expiresAt\">clock_timestamp() AND ($3::text IS NULL OR token=$3)", &[&id,&owner,&browser_token]).await.map_err(unavailable)?.is_some();
    if !alive {
        return Err(StatusCode::GONE);
    }
    grant(tx, &owner).await
}

async fn authorize(
    tx: &Transaction<'_>,
    key: &Credential,
    access: Access,
) -> Result<(Row, Grant), StatusCode> {
    let candidate = key.lookup(tx, false).await?;
    let staff_token = if let Credential::Staff { owner, token, .. } = key {
        if candidate.get::<_, String>("owner_id") != *owner {
            return Err(StatusCode::FORBIDDEN);
        }
        if access == Access::Scan && candidate.get::<_, String>("mode") != "handheld" {
            return Err(StatusCode::FORBIDDEN);
        }
        Some(token.as_str())
    } else {
        None
    };
    let grant = parent_grant(tx, &candidate, staff_token).await?;
    let row = key.lookup(tx, access != Access::Read).await?;
    if access != Access::End
        && (row.get::<_, bool>("expired") || !row.get::<_, bool>("course_open"))
    {
        return Err(StatusCode::GONE);
    }
    if access == Access::Scan && !row.get::<_, bool>("enabled") {
        return Err(StatusCode::LOCKED);
    }
    Ok((row, grant))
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

async fn station_status(State(state): State<QrState>, req: Request) -> Response {
    respond(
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
    let (row, _) = authorize(&tx, &key, Access::Read).await?;
    let value = status(&row, key.mounted());
    tx.commit().await.map_err(unavailable)?;
    Ok((value, None))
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
    let (row, _) = authorize(&tx, &key, Access::Update).await?;
    if row.get::<_, String>("mode") != "mounted" {
        return Err(StatusCode::FORBIDDEN);
    }
    let mut code = None;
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
        StationAction::SetEnabled { enabled } => {
            tx.execute(
                "UPDATE qr_scan_sessions SET enabled=$2 WHERE id=$1::text::uuid",
                &[&id, &enabled],
            )
            .await
            .map_err(unavailable)?;
        }
        StationAction::NewCode => {
            if row.get::<_, bool>("paired") || !row.get::<_, bool>("enabled") {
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
    }
    let row = key.lookup(&tx, false).await?;
    let mut value = station_summary(&row);
    if let Some(code) = code {
        add_pairing_details(&mut value, &row, code);
    }
    tx.commit().await.map_err(unavailable)?;
    Ok((value, None))
}

async fn end(State(state): State<QrState>, Path(id): Path<String>, req: Request) -> Response {
    respond(
        async move {
            validate_post(&state, &req)?;
            let key = Credential::staff(&state, id.clone(), &req)?;
            let mut db = state.pool.get().await.map_err(unavailable)?;
            let tx = db.transaction().await.map_err(unavailable)?;
            authorize(&tx, &key, Access::End).await?;
            tx.execute(
                "UPDATE qr_scan_sessions SET ended=true WHERE id=$1::text::uuid",
                &[&id],
            )
            .await
            .map_err(unavailable)?;
            tx.commit().await.map_err(unavailable)?;
            Ok((json!({"ended":true}), None))
        }
        .await,
    )
}

async fn pair(State(state): State<QrState>, req: Request) -> Response {
    respond(pair_station(&state, req).await)
}

async fn pair_station(state: &QrState, req: Request) -> Reply {
    validate_post(state, &req)?;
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
    let code = code.trim().to_ascii_uppercase();
    if code.len() != 10 || !code.bytes().all(|c| PAIR_ALPHABET.contains(&c)) {
        return Err(StatusCode::GONE);
    }
    let hash = oauth::hash(code.as_bytes());
    let cookie_value = URL_SAFE_NO_PAD.encode(bytes::<32>()?);
    let cookie_digest = oauth::hash(cookie_value.as_bytes());
    let tx = db.transaction().await.map_err(unavailable)?;
    let selector =
        "q.pair_hash=$1 AND q.pair_expires_at>clock_timestamp() AND q.mode='mounted' AND q.enabled";
    let candidate = session(&tx, selector, &hash, false).await?;
    parent_grant(&tx, &candidate, None).await?;
    let row = session(&tx, selector, &hash, true).await?;
    if row.get::<_, bool>("expired") || !row.get::<_, bool>("course_open") {
        return Err(StatusCode::GONE);
    }
    let id: String = row.get("session_id");
    tx.execute("UPDATE qr_scan_sessions SET cookie_hash=$2,pair_hash=NULL,pair_expires_at=NULL WHERE id=$1::text::uuid", &[&id,&cookie_digest]).await.map_err(unavailable)?;
    let mut value = status(&row, true);
    value["paired"] = json!(true);
    tx.commit().await.map_err(unavailable)?;
    let secure = if state.origin.starts_with("https://") {
        "; Secure"
    } else {
        ""
    };
    let cookie = format!(
        "{COOKIE}={cookie_value}; Path=/attendance-station; Max-Age=14400; HttpOnly; SameSite=Strict{secure}"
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
    if !(1..i32::MAX).contains(&input.sequence) || input.qr.len() > 256 {
        return Err(StatusCode::BAD_REQUEST);
    }
    let hash = oauth::hash(input.qr.as_bytes());
    let mut db = state.pool.get().await.map_err(unavailable)?;
    let tx = db.transaction().await.map_err(unavailable)?;
    let (row, grant) = authorize(&tx, &key, Access::Scan).await?;
    let last: i32 = row.get("last_sequence");
    let course: String = row.get("course");
    let date: String = row.get("date");
    let (outcome, name, mark) = if input.sequence == last
        && row.get::<_, Option<String>>("last_digest").as_deref() == Some(hash.as_str())
    {
        let current = qr_scan::revalidate(&tx, &grant, &course, &date, &input.qr)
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
        let result = qr_scan::scan(&tx, &grant, &course, &date, &input.qr)
            .await
            .map_err(error)?;
        let id: String = row.get("session_id");
        tx.execute("UPDATE qr_scan_sessions SET last_sequence=$2,last_digest=$3,last_outcome=$4,last_status=$5,last_student_id=$6::text::uuid WHERE id=$1::text::uuid", &[&id,&input.sequence,&hash,&result.outcome,&result.status,&result.student_id]).await.map_err(unavailable)?;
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
