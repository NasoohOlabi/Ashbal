use std::{sync::Arc, time::Duration};

use axum::{
    Json, Router,
    body::to_bytes,
    extract::{Query, Request, State, rejection::QueryRejection},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use deadpool_postgres::Pool;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::{Instant, sleep, timeout};
use tokio_postgres::{IsolationLevel, Row, Transaction};

use crate::{ledger, session_identity};

mod managed;
mod outreach;
mod push;
#[cfg(test)]
mod tests;

const PAGE_SIZE: usize = 50;
const HISTORY_WAIT: Duration = Duration::from_secs(20);
const HISTORY_RECHECK: Duration = Duration::from_secs(2);
const BODY_LIMIT: usize = 32 * 1024;
const MESSAGE_COLUMNS: &str = r#"id::text, sequence, author_subject::text, body,
    to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS created_at"#;
const CURRENT_SENDER_NAME: &str = r#"COALESCE((SELECT NULLIF(u.name, '') FROM neon_auth."user" u
    WHERE u.id = direct_messages.author_subject), sender_name) AS sender_name"#;

#[derive(Clone)]
struct AppState {
    pool: Pool,
    origin: String,
    secret: Arc<str>,
    push: Option<Arc<push::Delivery>>,
}

pub(crate) fn router(pool: Pool, origin: String, secret: Arc<str>) -> Router {
    let push = push::start(&pool, &origin);
    let app = AppState {
        pool,
        origin,
        secret,
        push,
    };
    routes(app)
}

fn routes(app: AppState) -> Router {
    Router::new()
        .merge(managed::routes(app.clone()))
        .route("/api/messages/whatsapp", post(outreach::handle))
        .route("/api/messages/direct/rooms", get(rooms))
        .route("/api/messages/direct/contacts", get(contacts))
        .route("/api/messages/direct/room", get(room))
        .route("/api/messages/direct/history", get(history))
        .route("/api/messages/direct/send", post(send))
        .route(
            "/api/messages/direct/push",
            get(push::config).post(push::subscription),
        )
        .layer(middleware::from_fn(private_response))
        .with_state(app)
}

async fn private_response(request: Request, next: Next) -> Response {
    let mut response = next.run(request).await;
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    response
}

#[derive(Debug)]
enum Problem {
    Invalid,
    Unauthorized,
    Forbidden,
    Conflict,
    TooLarge,
    UnsupportedMedia,
    RequestTimeout,
    Unavailable,
}

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let (status, error) = match self {
            Self::Invalid => (StatusCode::BAD_REQUEST, "Invalid request"),
            Self::Unauthorized => (StatusCode::UNAUTHORIZED, "Unauthorized"),
            Self::Forbidden => (StatusCode::FORBIDDEN, "Forbidden"),
            Self::Conflict => (StatusCode::CONFLICT, "Conflict"),
            Self::TooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "Request too large"),
            Self::UnsupportedMedia => (StatusCode::UNSUPPORTED_MEDIA_TYPE, "Expected JSON"),
            Self::RequestTimeout => (StatusCode::REQUEST_TIMEOUT, "Request timed out"),
            Self::Unavailable => (StatusCode::SERVICE_UNAVAILABLE, "Messaging unavailable"),
        };
        (status, Json(json!({ "error": error }))).into_response()
    }
}

impl From<tokio_postgres::Error> for Problem {
    fn from(_: tokio_postgres::Error) -> Self {
        Self::Unavailable
    }
}

impl From<deadpool_postgres::PoolError> for Problem {
    fn from(_: deadpool_postgres::PoolError) -> Self {
        Self::Unavailable
    }
}

fn single_header(headers: &HeaderMap, name: impl header::AsHeaderName) -> Option<&HeaderValue> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?;
    values.next().is_none().then_some(value)
}

struct Auth {
    subject: String,
    token: String,
}

impl Auth {
    fn from_headers(app: &AppState, headers: &HeaderMap, write: bool) -> Result<Self, Problem> {
        if ((write || headers.contains_key(header::ORIGIN))
            && single_header(headers, header::ORIGIN)
                .is_none_or(|value| value.as_bytes() != app.origin.as_bytes()))
            || (headers.contains_key("sec-fetch-site")
                && single_header(headers, "sec-fetch-site")
                    .is_none_or(|site| site != "same-origin"))
        {
            return Err(Problem::Forbidden);
        }
        let subject = single_header(headers, "x-user-id")
            .and_then(|value| value.to_str().ok())
            .filter(|value| ledger::valid_uuid(value))
            .ok_or(Problem::Unauthorized)?;
        let token =
            session_identity::token(headers, &app.secret, app.origin.starts_with("https://"))
                .ok_or(Problem::Unauthorized)?;
        Ok(Self {
            subject: subject.to_owned(),
            token,
        })
    }

    async fn check_session(&self, tx: &Transaction<'_>) -> Result<(), Problem> {
        if session_identity::user_id(tx, &self.token).await?.as_deref() != Some(&self.subject) {
            return Err(Problem::Unauthorized);
        }
        Ok(())
    }

    async fn authorize(&self, tx: &Transaction<'_>) -> Result<Account, Problem> {
        self.check_session(tx).await?;
        let row = tx
            .query_opt(
                "SELECT role, name FROM public.ashbal_direct_message_accounts()
             WHERE subject = $1::text::uuid AND setup_complete",
                &[&self.subject],
            )
            .await?
            .ok_or(Problem::Forbidden)?;
        Ok(Account {
            is_student: row.get::<_, &str>("role") == "student",
            name: row.get("name"),
        })
    }
}

struct Account {
    is_student: bool,
    name: String,
}

#[derive(Debug, PartialEq, Eq)]
struct RoomKey {
    staff: String,
    peer: String,
    peer_is_student: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Room {
    peer_id: String,
    peer_name: String,
    can_post: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    peer_role: Option<String>,
}

impl Room {
    fn from_row(row: &Row, with_role: bool) -> Self {
        Self {
            peer_id: row.get("peer_id"),
            peer_name: row.get("peer_name"),
            can_post: true,
            peer_role: with_role.then(|| row.get("peer_role")),
        }
    }
}

fn uuid(mut value: String) -> Result<String, Problem> {
    value.make_ascii_lowercase();
    ledger::valid_uuid(&value)
        .then_some(value)
        .ok_or(Problem::Invalid)
}

async fn snapshot(
    client: &mut deadpool_postgres::Client,
) -> Result<deadpool_postgres::Transaction<'_>, Problem> {
    Ok(client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?)
}

async fn rooms(State(app): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let mut client = app.pool.get().await?;
    let tx = snapshot(&mut client).await?;
    auth.authorize(&tx).await?;
    let rows = tx
        .query(
            "SELECT p.peer_id::text, p.peer_name
         FROM public.ashbal_direct_message_peers($1::text::uuid) p
         JOIN LATERAL (
           SELECT m.sequence FROM public.direct_messages m
           WHERE (m.staff_subject, m.peer_subject, m.peer_is_student) =
                 (p.staff_subject, p.peer_subject, p.peer_is_student)
           ORDER BY m.sequence DESC LIMIT 1
         ) latest ON true
         ORDER BY latest.sequence DESC",
            &[&auth.subject],
        )
        .await?;
    tx.commit().await?;
    let rooms = rows
        .iter()
        .map(|row| Room::from_row(row, false))
        .collect::<Vec<_>>();
    Ok(Json(json!({ "rooms": rooms })))
}

async fn contacts(State(app): State<AppState>, headers: HeaderMap) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let mut client = app.pool.get().await?;
    let tx = snapshot(&mut client).await?;
    if auth.authorize(&tx).await?.is_student {
        return Err(Problem::Forbidden);
    }
    let rows = tx
        .query(
            "SELECT p.peer_id::text, p.peer_name, p.peer_role
         FROM public.ashbal_direct_message_peers($1::text::uuid) p
         WHERE p.peer_role IN ('teacher', 'student')
         ORDER BY p.peer_name, p.peer_id",
            &[&auth.subject],
        )
        .await?;
    tx.commit().await?;
    let rooms = rows
        .iter()
        .map(|row| Room::from_row(row, true))
        .collect::<Vec<_>>();
    Ok(Json(json!({ "rooms": rooms })))
}

async fn require_room(
    tx: &Transaction<'_>,
    auth: &Auth,
    peer_id: &str,
    can_start: bool,
) -> Result<Row, Problem> {
    tx.query_opt(
        "SELECT peer_id::text, peer_name, staff_subject::text, peer_subject::text, peer_is_student
         FROM public.ashbal_direct_message_peers($1::text::uuid, $2::text::uuid) p
         WHERE $3 OR EXISTS (
           SELECT 1 FROM public.direct_messages m
           WHERE (m.staff_subject, m.peer_subject, m.peer_is_student) =
                 (p.staff_subject, p.peer_subject, p.peer_is_student)
         )",
        &[&auth.subject, &peer_id, &can_start],
    )
    .await?
    .ok_or(Problem::Forbidden)
}

impl RoomKey {
    fn from_row(row: &Row) -> Self {
        Self {
            staff: row.get("staff_subject"),
            peer: row.get("peer_subject"),
            peer_is_student: row.get("peer_is_student"),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RoomQuery {
    peer_id: String,
}

async fn room(
    State(app): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<RoomQuery>, QueryRejection>,
) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let Query(query) = query.map_err(|_| Problem::Invalid)?;
    let peer = uuid(query.peer_id)?;
    let mut client = app.pool.get().await?;
    let tx = snapshot(&mut client).await?;
    let account = auth.authorize(&tx).await?;
    let row = require_room(&tx, &auth, &peer, !account.is_student).await?;
    tx.commit().await?;
    Ok(Json(json!({ "room": Room::from_row(&row, false) })))
}

#[derive(Clone, Copy)]
enum Cursor {
    Latest,
    Before(i64),
    After(i64),
}

impl Cursor {
    fn query(self) -> (&'static str, &'static str, i64) {
        match self {
            Self::Latest => ("sequence > $4", "DESC", 0),
            Self::Before(sequence) => ("sequence < $4", "DESC", sequence),
            Self::After(sequence) => ("sequence > $4", "ASC", sequence),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HistoryQuery {
    peer_id: String,
    before: Option<i64>,
    after: Option<i64>,
    wait: Option<u8>,
}

impl HistoryQuery {
    fn cursor(&self) -> Result<(Cursor, bool), Problem> {
        match (self.before, self.after, self.wait) {
            (None, None, None) => Ok((Cursor::Latest, false)),
            (Some(sequence), None, None) if sequence > 0 => Ok((Cursor::Before(sequence), false)),
            (None, Some(sequence), wait @ (None | Some(1))) if sequence >= 0 => {
                Ok((Cursor::After(sequence), wait.is_some()))
            }
            _ => Err(Problem::Invalid),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    id: String,
    sequence: i64,
    body: String,
    sender_name: String,
    mine: bool,
    created_at: String,
}

impl Message {
    fn from_row(row: &Row, subject: &str) -> Self {
        Self {
            id: row.get("id"),
            sequence: row.get("sequence"),
            body: row.get("body"),
            sender_name: row.get("sender_name"),
            mine: row.get::<_, &str>("author_subject") == subject,
            created_at: row.get("created_at"),
        }
    }
}

struct Page {
    room: RoomKey,
    messages: Vec<Message>,
    has_more: bool,
}

async fn read_page(
    app: &AppState,
    auth: &Auth,
    peer: &str,
    cursor: Cursor,
) -> Result<Page, Problem> {
    let mut client = app.pool.get().await?;
    let tx = snapshot(&mut client).await?;
    let account = auth.authorize(&tx).await?;
    let row = require_room(&tx, auth, peer, !account.is_student).await?;
    let room = RoomKey::from_row(&row);
    let (boundary, sort, sequence) = cursor.query();
    let sql = format!(
        "SELECT {MESSAGE_COLUMNS}, {CURRENT_SENDER_NAME} FROM public.direct_messages
         WHERE staff_subject = $1::text::uuid AND peer_subject = $2::text::uuid
           AND peer_is_student = $3 AND {boundary} ORDER BY sequence {sort} LIMIT $5"
    );
    let rows = tx
        .query(
            &sql,
            &[
                &room.staff,
                &room.peer,
                &room.peer_is_student,
                &sequence,
                &((PAGE_SIZE + 1) as i64),
            ],
        )
        .await?;
    tx.commit().await?;
    let mut messages: Vec<_> = rows
        .iter()
        .take(PAGE_SIZE)
        .map(|row| Message::from_row(row, &auth.subject))
        .collect();
    if !matches!(cursor, Cursor::After(_)) {
        messages.reverse();
    }
    Ok(Page {
        room,
        messages,
        has_more: rows.len() > PAGE_SIZE,
    })
}

async fn history(
    State(app): State<AppState>,
    headers: HeaderMap,
    query: Result<Query<HistoryQuery>, QueryRejection>,
) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let Query(query) = query.map_err(|_| Problem::Invalid)?;
    let (cursor, wait) = query.cursor()?;
    let peer = uuid(query.peer_id)?;
    let mut page = read_page(&app, &auth, &peer, cursor).await?;
    let deadline = Instant::now() + HISTORY_WAIT;
    // Poll the database across web instances without holding a connection between reads.
    while wait && page.messages.is_empty() && Instant::now() < deadline {
        sleep(HISTORY_RECHECK.min(deadline.saturating_duration_since(Instant::now()))).await;
        let next = read_page(&app, &auth, &peer, cursor).await?;
        if next.room != page.room {
            return Err(Problem::Forbidden);
        }
        page = next;
    }
    Ok(Json(
        json!({ "messages": page.messages, "hasMore": page.has_more }),
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SendMessage {
    peer_id: String,
    id: String,
    body: String,
}

async fn lock_peer_access(tx: &Transaction<'_>, subject: &str, peer: &str) -> Result<(), Problem> {
    // Account mutations and roster edits can arrive through different routes.
    // Hold the participant grants and their current profiles through the insert.
    let pair: &[&(dyn tokio_postgres::types::ToSql + Sync)] = &[&subject, &peer];
    tx.query(
        "SELECT auth_user_id FROM public.app_accounts
         WHERE auth_user_id IN ($1, $2) ORDER BY auth_user_id FOR SHARE",
        pair,
    )
    .await?;
    tx.query(
        "SELECT t.id FROM public.teachers t JOIN public.app_accounts a ON a.teacher_id = t.id
         WHERE a.auth_user_id IN ($1, $2) AND a.role IN ('teacher', 'administrator')
         ORDER BY t.id FOR SHARE OF t",
        pair,
    )
    .await?;
    tx.query(
        "SELECT s.id FROM public.students s JOIN public.app_accounts a ON a.student_id = s.id
         WHERE a.auth_user_id IN ($1, $2) AND a.role = 'student'
         ORDER BY s.id FOR SHARE OF s",
        pair,
    )
    .await?;
    Ok(())
}

async fn json_body<T: serde::de::DeserializeOwned>(request: Request) -> Result<T, Problem> {
    let media = single_header(request.headers(), header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .map(str::trim);
    if media.is_none_or(|value| !value.eq_ignore_ascii_case("application/json")) {
        return Err(Problem::UnsupportedMedia);
    }
    if request.uri().query().is_some() {
        return Err(Problem::Invalid);
    }
    let bytes = timeout(
        Duration::from_secs(5),
        to_bytes(request.into_body(), BODY_LIMIT),
    )
    .await
    .map_err(|_| Problem::RequestTimeout)?
    .map_err(|_| Problem::TooLarge)?;
    serde_json::from_slice(&bytes).map_err(|_| Problem::Invalid)
}

async fn send(State(app): State<AppState>, request: Request) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, request.headers(), true)?;
    let input: SendMessage = json_body(request).await?;
    let peer = uuid(input.peer_id)?;
    let id = uuid(input.id)?;
    let body = ledger::js_trim(&input.body);
    if !(1..=2000).contains(&body.chars().count()) || body.contains('\0') {
        return Err(Problem::Invalid);
    }
    let mut client = app.pool.get().await?;
    let tx = client.transaction().await?;
    let account = auth.authorize(&tx).await?;
    let initial_room = require_room(&tx, &auth, &peer, !account.is_student).await?;
    let mut subjects = [auth.subject.as_str(), peer.as_str()];
    subjects.sort_unstable();
    let key = format!("ashbal:direct-message:{}:{}", subjects[0], subjects[1]);
    // Serialize writes to a pair before allocating a sequence for incremental readers.
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&key],
    )
    .await?;
    tx.query_one(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended('auth-mutations', 0))",
        &[],
    )
    .await?;
    lock_peer_access(&tx, &auth.subject, &peer).await?;
    let account = auth.authorize(&tx).await?;
    let row = require_room(&tx, &auth, &peer, !account.is_student).await?;
    let room = RoomKey::from_row(&row);
    if room != RoomKey::from_row(&initial_room) {
        return Err(Problem::Forbidden);
    }
    let insert = format!(
        r#"INSERT INTO public.direct_messages
            (id, staff_subject, peer_subject, peer_is_student, author_subject, sender_name, body)
         VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, $5::text::uuid,
            COALESCE((SELECT NULLIF(name, '') FROM neon_auth."user" WHERE id = $5::text::uuid), $6), $7)
         ON CONFLICT (id) DO NOTHING RETURNING {MESSAGE_COLUMNS}, sender_name"#
    );
    let saved = tx
        .query_opt(
            &insert,
            &[
                &id,
                &room.staff,
                &room.peer,
                &room.peer_is_student,
                &auth.subject,
                &account.name,
                &body,
            ],
        )
        .await?;
    let saved = match saved {
        Some(row) => row,
        None => {
            let retry = format!(
                "SELECT {MESSAGE_COLUMNS}, {CURRENT_SENDER_NAME} FROM public.direct_messages
                 WHERE id = $1::text::uuid AND staff_subject = $2::text::uuid
                   AND peer_subject = $3::text::uuid AND peer_is_student = $4
                   AND author_subject = $5::text::uuid AND body = $6"
            );
            tx.query_opt(
                &retry,
                &[
                    &id,
                    &room.staff,
                    &room.peer,
                    &room.peer_is_student,
                    &auth.subject,
                    &body,
                ],
            )
            .await?
            .ok_or(Problem::Conflict)?
        }
    };
    tx.commit().await?;
    Ok(Json(
        json!({ "message": Message::from_row(&saved, &auth.subject) }),
    ))
}
