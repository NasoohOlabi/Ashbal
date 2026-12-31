use std::sync::Arc;

use axum::{
    Json, Router,
    body::{Body, Bytes},
    extract::{Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header, request::Parts},
    response::{IntoResponse, Response},
    routing::{any, get, post},
};
use deadpool_postgres::Pool;
use sanad_core::{
    database::{PoolSettings, pool_no_tls},
    http::{BodyReadError, bounded_body as read_bounded_body, encoding_quality},
    security::require_origin,
};
use serde_json::{Value, json};

pub(crate) mod notebook_delta;
mod notebook_reads;
#[cfg(test)]
mod outage_tests;
#[path = "points_records.rs"]
pub(crate) mod points_records;
#[path = "teacher_profiles.rs"]
mod teacher_profiles;
mod workspace_edits;

use crate::{
    access, admin_accounts, auth_browser, auth_get_session, auth_invitation_profile, auth_profile,
    auth_telegram, catalog, catalog_legacy, grade_sync, ledger, ledger_writes, memorization,
    notebook_focus, notebook_history, notebook_student, notebook_summary, qr_cards, roster_admin,
    roster_photos, session_identity, staff_reads, student_flags, student_search, student_trash,
    student_writes, telegram_conversations, telegram_student, writes::Error,
};

const WRITE_PATHS: &[&str] = &[
    "/api/me/profile",
    "/api/points/manual",
    "/api/points/cst",
    "/api/groups/save",
    "/api/groups/transfer",
    "/api/groups/enrollments",
    "/api/groups/remove",
    "/api/admin/qr-cards/export",
    "/api/admin/qr-cards/printed",
    "/api/admin/qr-cards/status",
    "/api/admin/whatsapp",
    "/api/admin/google-contact",
    "/api/admin/qr-cards/lookup",
    "/api/admin/qr-cards/rotate",
    "/api/admin/teachers/save",
    "/api/admin/teachers/remove",
    "/api/memorization/direction",
    "/api/memorization/record",
    "/api/memorization/correct",
    "/api/events",
    "/api/events/correct",
    "/api/attendance/sync",
    "/api/admin/attendance/enroll-present",
    "/api/student/update",
    "/api/student/name-suggestions",
    "/api/student/sync",
    "/api/admin/courses",
    "/api/admin/courses/default",
    "/api/admin/courses/settings",
    "/api/admin/courses/status",
    "/api/admin/students",
    "/api/admin/students/enroll",
    "/api/admin/students/attendance",
    "/api/admin/enrollments",
    "/api/admin/enrollments/decision",
    "/api/admin/enrollments/handbook",
    "/api/admin/enrollments/materials",
    "/api/admin/enrollments/grades",
    "/api/admin/enrollments/membership",
    "/api/admin/enrollments/save",
    "/api/admin/enrollments/assignment",
];
const REPLAY_PATH: &str = "/api/diagnostics/replay";
const RETIRED_DIAGNOSTICS_PATH: &str = "/api/diagnostics";
const JOURNEYS_PATH: &str = "/api/diagnostics/journeys";
const DIAGNOSTIC_EVENTS_PATH: &str = "/api/diagnostics/events";
const TELEGRAM_INGEST_PATH: &str = "/api/telegram/conversations";
const TELEGRAM_CONVERSATIONS_PATH: &str = "/api/diagnostics/telegram/conversations";
const TELEGRAM_TURNS_PATH: &str = "/api/diagnostics/telegram/turns";

#[derive(Clone)]
pub(crate) struct Api {
    pool: Pool,
    origin: HeaderValue,
    secret: Arc<str>,
    secure: bool,
    telegram_worker_secret: Option<Arc<str>>,
    telegram_bot: Option<auth_telegram::Bot>,
    public_attendance: Arc<crate::public_attendance::Cache>,
    notebook_reads: Arc<notebook_reads::NotebookReads>,
}

pub(crate) fn create(
    database_url: &str,
    origin: &str,
    secret: Arc<str>,
    telegram_worker_secret: Option<String>,
) -> Result<Api, Box<dyn std::error::Error>> {
    if secret.encode_utf16().count() < 32 {
        return Err("BETTER_AUTH_SECRET must contain at least 32 characters".into());
    }
    let db: tokio_postgres::Config = database_url.parse()?;
    let settings = PoolSettings {
        application_name: "ashbal-rust-api".into(),
        keepalives: db.get_keepalives(),
        ..PoolSettings::default()
    };
    let pool = pool_no_tls(db, &settings)?;
    Ok(Api {
        pool,
        origin: origin.parse()?,
        secret,
        secure: origin.starts_with("https://"),
        telegram_bot: auth_telegram::Bot::configured(telegram_worker_secret.as_deref()),
        telegram_worker_secret: telegram_worker_secret.map(Into::into),
        public_attendance: Arc::default(),
        notebook_reads: Arc::default(),
    })
}

impl Api {
    pub(crate) fn pool(&self) -> &Pool {
        &self.pool
    }

    #[cfg(test)]
    pub(crate) fn with_telegram_bot(mut self, bot: auth_telegram::Bot) -> Self {
        self.telegram_bot = Some(bot);
        self
    }

    pub(crate) fn router(&self) -> Router {
        let mut router = Router::new()
            .route("/api/me", any(handle))
            .route("/api/groups", any(handle))
            .route("/api/points/options", any(handle))
            .route("/api/points/usage", any(handle))
            .route("/api/points/records", any(handle))
            .route("/api/admin/courses/points", any(handle))
            .route("/api/memorization", any(handle))
            .route("/api/notebook", any(handle))
            .route("/api/dawn-attendance", any(handle))
            .route("/api/dawn-report", any(handle))
            .route("/api/admin/dawn-attendance-journey", any(handle))
            .route("/api/admin/student-flags", any(handle))
            .route("/api/student/achievements", any(handle))
            .route("/api/student/attendance", any(handle))
            .route("/api/student-search", any(handle))
            .route(roster_photos::READ_PATH, any(handle))
            .route(roster_photos::WRITE_PATH, any(handle))
            .route("/api/public/dawn-attendance", get(public_dawn_attendance))
            .route(
                "/api/public/dawn-attendance-trend",
                get(public_dawn_attendance_trend),
            )
            .route(
                "/api/public/dawn-attendance-journey",
                get(public_dawn_attendance_journey),
            )
            .route("/api/public/dawn-milestones", get(public_dawn_milestones))
            .route("/api/admin", any(handle))
            .route(student_trash::PATH, any(handle))
            .route(REPLAY_PATH, any(handle))
            .route(RETIRED_DIAGNOSTICS_PATH, any(handle))
            .route(JOURNEYS_PATH, any(handle))
            .route(DIAGNOSTIC_EVENTS_PATH, any(handle))
            .route(TELEGRAM_CONVERSATIONS_PATH, any(handle))
            .route(TELEGRAM_TURNS_PATH, any(handle))
            .route("/api/telegram/student", any(telegram_student_request))
            .route(
                "/api/telegram/assistant-settings",
                any(telegram_assistant_settings),
            )
            .route(
                "/api/telegram/web-sign-in",
                post(telegram_web_sign_in).fallback(|| async {
                    error(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed")
                }),
            )
            .route(TELEGRAM_INGEST_PATH, any(telegram_ingest))
            .route("/api/auth/get-session", get(current_session));
        for path in WRITE_PATHS.iter().chain(admin_accounts::PATHS) {
            router = router.route(path, any(handle));
        }
        for path in crate::homework::READ_PATHS
            .iter()
            .chain(crate::homework::WRITE_PATHS)
        {
            router = router.route(path, any(handle));
        }
        router
            .with_state(self.clone())
            .merge(auth_browser::router(
                self.pool.clone(),
                self.origin.clone(),
                self.secret.clone(),
                self.secure,
                self.telegram_bot,
            ))
            .merge(auth_profile::router(
                self.pool.clone(),
                self.origin.clone(),
                self.secret.clone(),
                self.secure,
            ))
            .merge(auth_invitation_profile::router(
                self.pool.clone(),
                self.origin.clone(),
                self.secret.clone(),
                self.secure,
            ))
    }

    pub(crate) async fn authorize_socket(&self, headers: &HeaderMap, expected: &str) -> bool {
        let Some(token) = session_identity::token(headers, &self.secret, self.secure) else {
            return false;
        };
        let Ok(mut client) = self.pool.get().await else {
            return false;
        };
        if !matches!(matches_subject(&**client, &token, expected).await, Ok(true)) {
            return false;
        }
        let Ok(tx) = client.transaction().await else {
            return false;
        };
        let allowed = match access::load(&tx, expected).await {
            Ok(Some(grant)) => !grant.requires_setup(),
            Ok(None) => crate::guardian::active(&tx, expected)
                .await
                .unwrap_or(false),
            Err(_) => false,
        };
        allowed && tx.commit().await.is_ok()
    }
}

async fn public_dawn_attendance(State(state): State<Api>) -> Response {
    crate::public_attendance::response(&state.pool, &state.public_attendance).await
}

async fn public_dawn_attendance_trend(State(state): State<Api>) -> Response {
    crate::public_attendance::trend(&state.pool, &state.public_attendance).await
}

async fn public_dawn_attendance_journey(State(state): State<Api>) -> Response {
    crate::public_attendance::journey(&state.pool, &state.public_attendance).await
}

async fn public_dawn_milestones(State(state): State<Api>, request: Request) -> Response {
    let periods = request.uri().query() == Some("periods=1");
    crate::public_attendance::milestones(&state.pool, &state.public_attendance, periods).await
}

async fn current_session(State(state): State<Api>, request: Request) -> Response {
    let Some(token) = session_identity::token(request.headers(), &state.secret, state.secure)
    else {
        return auth_get_session::anonymous_session();
    };
    let disable_refresh =
        url::form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes())
            .any(|(key, value)| key == "disableRefresh" && !value.is_empty());
    match state.pool.get().await {
        Ok(client) => {
            auth_get_session::get_session(
                &client,
                request.headers(),
                &state.secret,
                state.secure,
                disable_refresh,
                &token,
            )
            .await
        }
        Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "Failed to get session"),
    }
}

async fn matches_subject(
    db: &impl tokio_postgres::GenericClient,
    token: &str,
    expected: &str,
) -> Result<bool, tokio_postgres::Error> {
    Ok(!expected.is_empty()
        && session_identity::user_id(db, token).await?.as_deref() == Some(expected))
}

#[derive(Clone, Copy)]
enum Route {
    Me,
    Memorization,
    PointsOptions,
    PageUsage,
    PointsRecords,
    Homework,
    CoursePoints,
    Groups,
    Notebook,
    DawnAttendance,
    DawnReport,
    AdminDawnJourney,
    AdminStudentFlags,
    StudentAchievements,
    StudentAttendance,
    StudentSearch,
    RosterPhotos,
    AdminRosterPhotos,
    Admin,
    StudentTrash,
    Write,
    Diagnostics,
}

async fn handle(State(state): State<Api>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    let path = parts.uri.path();
    let headers = &parts.headers;
    let method = &parts.method;
    let from = headers
        .get(header::ORIGIN)
        .filter(|value| !value.is_empty());
    if *method != Method::GET
        && *method != Method::HEAD
        && !state
            .origin
            .to_str()
            .is_ok_and(|origin| require_origin(headers, origin))
    {
        return error(StatusCode::FORBIDDEN, "Forbidden");
    }
    if from.is_some_and(|value| value != state.origin) {
        return error(StatusCode::FORBIDDEN, "Forbidden");
    }
    if matches!(path, RETIRED_DIAGNOSTICS_PATH | REPLAY_PATH) {
        let status = if *method == Method::POST {
            StatusCode::BAD_REQUEST
        } else {
            StatusCode::NOT_FOUND
        };
        let message = if path == REPLAY_PATH {
            "Session replay retired"
        } else {
            "Website diagnostics retired"
        };
        return error(status, message);
    }
    if matches!(path, JOURNEYS_PATH | DIAGNOSTIC_EVENTS_PATH) {
        return error(StatusCode::NOT_FOUND, "Not found");
    }
    if matches!(path, TELEGRAM_CONVERSATIONS_PATH | TELEGRAM_TURNS_PATH) {
        return match authorized(&state, &parts, Route::Diagnostics, body).await {
            Ok(response) => response,
            Err(Error::Forbidden) => write_error(Error::Forbidden),
            Err(Error::Invalid | Error::TooLarge) => write_error(Error::Invalid),
            Err(_) => error(StatusCode::SERVICE_UNAVAILABLE, "Diagnostics unavailable"),
        };
    }
    let mut response = if *method == Method::OPTIONS {
        (
            StatusCode::NO_CONTENT,
            [
                (header::ACCESS_CONTROL_ALLOW_METHODS, "GET, POST, OPTIONS"),
                (
                    header::ACCESS_CONTROL_ALLOW_HEADERS,
                    "Authorization, Content-Type",
                ),
                (header::CACHE_CONTROL, "no-store"),
            ],
        )
            .into_response()
    } else {
        let route = match path {
            "/api/me" => Route::Me,
            "/api/groups" => Route::Groups,
            "/api/memorization" => Route::Memorization,
            "/api/points/usage" => Route::PageUsage,
            "/api/points/options" => Route::PointsOptions,
            "/api/points/records" => Route::PointsRecords,
            "/api/admin/courses/points" => Route::CoursePoints,
            "/api/notebook" => Route::Notebook,
            "/api/dawn-attendance" => Route::DawnAttendance,
            "/api/dawn-report" => Route::DawnReport,
            "/api/admin/dawn-attendance-journey" => Route::AdminDawnJourney,
            "/api/admin/student-flags" => Route::AdminStudentFlags,
            "/api/student/achievements" => Route::StudentAchievements,
            "/api/student/attendance" => Route::StudentAttendance,
            "/api/student-search" => Route::StudentSearch,
            roster_photos::READ_PATH => Route::RosterPhotos,
            roster_photos::WRITE_PATH => Route::AdminRosterPhotos,
            "/api/admin" => Route::Admin,
            student_trash::PATH => Route::StudentTrash,
            path if path.starts_with("/api/homework/") => Route::Homework,
            path if WRITE_PATHS.contains(&path) || admin_accounts::PATHS.contains(&path) => {
                Route::Write
            }
            _ => return error(StatusCode::NOT_FOUND, "Not found"),
        };
        let allowed_method = match route {
            Route::Write | Route::AdminRosterPhotos | Route::PageUsage => *method == Method::POST,
            Route::StudentSearch | Route::StudentTrash => {
                matches!(*method, Method::GET | Method::POST)
            }
            Route::Homework => {
                (crate::homework::READ_PATHS.contains(&path) && *method == Method::GET)
                    || (crate::homework::WRITE_PATHS.contains(&path) && *method == Method::POST)
            }
            _ => *method == Method::GET,
        };
        if !allowed_method {
            error(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed")
        } else {
            match authorized(&state, &parts, route, body).await {
                Ok(response) => response,
                Err(problem) => write_error(problem),
            }
        }
    };
    if crate::qr_sessions::peers_enabled()
        && path == "/api/me"
        && *method == Method::GET
        && (response.status().is_success() || response.status() == StatusCode::NOT_MODIFIED)
    {
        response
            .headers_mut()
            .insert("x-ashbal-peers", HeaderValue::from_static("1"));
    }
    if from.is_some() {
        response
            .headers_mut()
            .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, state.origin);
        response
            .headers_mut()
            .append(header::VARY, HeaderValue::from_static("Origin"));
    }
    response
}

async fn telegram_ingest(State(state): State<Api>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    if let Err(status) = telegram_conversations::check_ingest(
        &parts.method,
        &parts.headers,
        state.telegram_worker_secret.as_deref(),
    ) {
        let message = match status {
            StatusCode::UNAUTHORIZED => "Unauthorized",
            StatusCode::METHOD_NOT_ALLOWED => "Method not allowed",
            _ => "Invalid request",
        };
        return error(status, message);
    }
    let Ok(bytes) = bounded_body(body, 65_536).await else {
        return error(StatusCode::BAD_REQUEST, "Invalid request");
    };
    if let Ok(client) = state.pool.get().await
        && let Ok(response) = telegram_conversations::ingest(&**client, &bytes).await
    {
        return response;
    }
    error(StatusCode::SERVICE_UNAVAILABLE, "Unavailable")
}

async fn telegram_assistant_settings(State(state): State<Api>, request: Request) -> Response {
    crate::assistant::telegram_settings(
        &state.pool,
        state.telegram_worker_secret.as_deref(),
        request,
    )
    .await
}

async fn telegram_student_request(State(state): State<Api>, request: Request) -> Response {
    telegram_student::handle(
        &state.pool,
        request,
        state.telegram_worker_secret.as_deref(),
    )
    .await
}

async fn telegram_web_sign_in(State(state): State<Api>, request: Request) -> Response {
    let (parts, body) = request.into_parts();
    if let Err(status) = telegram_conversations::check_ingest(
        &parts.method,
        &parts.headers,
        state.telegram_worker_secret.as_deref(),
    ) {
        let message = if status == StatusCode::UNAUTHORIZED {
            "Unauthorized"
        } else {
            "Invalid request"
        };
        return error(status, message);
    }
    let Ok(bytes) = bounded_body(body, 4096).await else {
        return error(StatusCode::BAD_REQUEST, "Invalid request");
    };
    let Ok(contact) = serde_json::from_slice::<auth_telegram::Contact>(&bytes) else {
        return error(StatusCode::BAD_REQUEST, "Invalid request");
    };
    let accepted = if let Some(bot) = state.telegram_bot {
        let Ok(db) = state.pool.get().await else {
            return error(StatusCode::SERVICE_UNAVAILABLE, "Unavailable");
        };
        let Ok(accepted) = auth_telegram::approve(&db, bot, contact).await else {
            return error(StatusCode::SERVICE_UNAVAILABLE, "Unavailable");
        };
        accepted
    } else {
        false
    };
    json_reply(StatusCode::OK, json!({"accepted": accepted}))
}

fn error(status: StatusCode, message: &str) -> Response {
    json_reply(status, json!({ "error": message }))
}

fn json_reply(status: StatusCode, value: Value) -> Response {
    (
        status,
        [
            (header::CONTENT_TYPE, "application/json;charset=utf-8"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Json(value),
    )
        .into_response()
}

pub(crate) fn write_error(problem: Error) -> Response {
    let (status, message) = match problem {
        Error::Invalid => (StatusCode::BAD_REQUEST, "Invalid request"),
        Error::Forbidden => (StatusCode::FORBIDDEN, "Forbidden"),
        Error::Conflict => (StatusCode::CONFLICT, "Conflict"),
        Error::NotFound => (StatusCode::NOT_FOUND, "Server error"),
        Error::TooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "Request too large"),
        Error::StudentDuplicate(problem, candidates) => {
            return (
                StatusCode::CONFLICT,
                Json(crate::writes::duplicate_warning(problem, candidates)),
            )
                .into_response();
        }
        Error::StudentName(problem) => (
            match problem {
                crate::writes::StudentNameError::LastNameRequired => StatusCode::BAD_REQUEST,
                _ => StatusCode::CONFLICT,
            },
            problem.code(),
        ),
        Error::Other(problem) if problem.is::<ledger::InvalidData>() => {
            (StatusCode::BAD_REQUEST, "Invalid request")
        }
        Error::Other(_) => (StatusCode::INTERNAL_SERVER_ERROR, "Server error"),
    };
    error(status, message)
}

async fn bounded_body(body: Body, limit: usize) -> Result<Vec<u8>, Error> {
    read_bounded_body(body, limit)
        .await
        .map_err(|error| match error {
            BodyReadError::TooLarge => Error::TooLarge,
            BodyReadError::Read(error) => Error::Other(error.into()),
        })
}

async fn read_body(body: Body) -> Result<Value, Error> {
    let bytes = bounded_body(body, 2 * 1024 * 1024).await?;
    serde_json::from_str(&String::from_utf8_lossy(&bytes)).map_err(|_| Error::Invalid)
}

fn accepts_gzip(headers: &HeaderMap) -> bool {
    encoding_quality(headers, "gzip") > 0.0
}

async fn notebook_slice(
    tx: &tokio_postgres::Transaction<'_>,
    grant: &access::Grant,
    query: &str,
) -> Result<Option<staff_reads::NotebookSlice>, Error> {
    use staff_reads::NotebookFocus;
    let mut view = None;
    let mut date = None;
    let mut course = None;
    let mut student = None;
    let mut before = None;
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match name.as_ref() {
            "focusView" if view.is_none() => view = Some(value),
            "focusDate" if date.is_none() && ledger::date(&value) => date = Some(value),
            "focusCourse" if course.is_none() && ledger::valid_uuid(&value) => course = Some(value),
            "focusStudent" if student.is_none() && ledger::valid_uuid(&value) => {
                student = Some(value)
            }
            "focusBefore" if before.is_none() => {
                before = Some(
                    value
                        .parse::<i64>()
                        .ok()
                        .filter(|cursor| *cursor > 0)
                        .ok_or(Error::Invalid)?,
                )
            }
            "focusView" | "focusDate" | "focusCourse" | "focusStudent" | "focusBefore" => {
                return Err(Error::Invalid);
            }
            _ => {}
        }
    }
    let Some(view) = view else {
        return if date.is_none() && course.is_none() && student.is_none() && before.is_none() {
            Ok(None)
        } else {
            Err(Error::Invalid)
        };
    };
    enum Scope<'a> {
        Session(&'a str, Option<&'a str>),
        Summary(Option<&'a str>, bool),
        Student(&'a str),
        Catalog,
        History(Option<&'a str>, Option<&'a str>, Option<i64>),
    }
    let scope = match (
        view.as_ref(),
        date.as_deref(),
        course.as_deref(),
        student.as_deref(),
        before,
    ) {
        ("session", Some(date), course, None, None) => Scope::Session(date, course),
        ("summary", None, course, None, None) => Scope::Summary(course, false),
        ("register", None, None, None, None) => Scope::Summary(None, true),
        ("student", None, None, Some(student), None) => Scope::Student(student),
        ("catalog", None, None, None, None) => Scope::Catalog,
        ("history", None, course, student, before) => Scope::History(course, student, before),
        _ => return Err(Error::Invalid),
    };
    if matches!(scope, Scope::History(..)) && !grant.is_admin() {
        return Err(Error::Forbidden);
    }
    if !grant.all_students()
        || !tx
            .query_one(
                "SELECT EXISTS (SELECT 1 FROM events OFFSET 8000 LIMIT 1)",
                &[],
            )
            .await?
            .get::<_, bool>(0)
    {
        return Ok(None);
    }
    let (events, focus) = match scope {
        Scope::Session(date, course) => {
            let focused = notebook_focus::events(tx, grant, date, course)
                .await
                .map_err(Error::Other)?;
            (
                focused.events,
                NotebookFocus::Session {
                    recorded_enrollment_ids: focused.recorded_enrollment_ids,
                    present_counts_by_student_id: focused.present_counts_by_student_id,
                },
            )
        }
        Scope::Summary(course, all_courses) => {
            let summary = notebook_summary::summary(tx, grant, course, all_courses)
                .await
                .map_err(Error::Other)?;
            let focus = if all_courses {
                NotebookFocus::Register { summary }
            } else {
                NotebookFocus::Summary { summary }
            };
            (Vec::new(), focus)
        }
        Scope::Student(student) => {
            let events = notebook_student::events(tx, grant, student)
                .await
                .map_err(Error::Other)?;
            let session_dates = notebook_student::peer_session_dates(tx, student).await?;
            (events, NotebookFocus::Student { session_dates })
        }
        Scope::Catalog => (Vec::new(), NotebookFocus::Catalog),
        Scope::History(course, student, before) => {
            let page = notebook_history::history(tx, grant, course, student, before)
                .await
                .map_err(Error::Other)?;
            (
                page.events,
                NotebookFocus::History {
                    reversed_ids: page.reversed_ids,
                    next_before: page.next_before,
                },
            )
        }
    };
    Ok(Some(staff_reads::NotebookSlice { events, focus }))
}

pub(crate) async fn project_attendance(
    tx: &tokio_postgres::Transaction<'_>,
    student: &str,
    name: &str,
    group: &str,
) -> Result<Value, Error> {
    let group_name = async {
        tx.query_one(
                    "SELECT COALESCE((SELECT g.name FROM groups g WHERE g.id=s.group_id),'') FROM students s WHERE s.id=$1::text::uuid",
                    &[&student],
                ).await.map_err(Error::from)
    };
    let (mut attendance, row, session_dates) = tokio::try_join!(
        async {
            ledger::student_attendance(tx, student, name, group)
                .await
                .map_err(Error::Other)
        },
        group_name,
        async {
            notebook_student::peer_session_dates(tx, student)
                .await
                .map_err(Error::from)
        },
    )?;
    attendance["student"]["groupName"] = json!(row.get::<_, String>(0));
    ledger::attach_student_courses(tx, student, &mut attendance, session_dates)
        .await
        .map_err(Error::Other)?;
    Ok(attendance)
}

async fn authorized(
    state: &Api,
    parts: &Parts,
    route: Route,
    body: Body,
) -> Result<Response, Error> {
    let headers = &parts.headers;
    let path = parts.uri.path();
    let Some(subject) = headers
        .get("x-user-id")
        .and_then(|value| value.to_str().ok())
    else {
        return Ok(error(StatusCode::UNAUTHORIZED, "Unauthorized"));
    };
    let unauthorized = || {
        let message = if matches!(route, Route::Diagnostics) {
            "Forbidden"
        } else {
            "Unauthorized"
        };
        error(StatusCode::UNAUTHORIZED, message)
    };
    let Some(token) = session_identity::token(headers, &state.secret, state.secure) else {
        return Ok(unauthorized());
    };
    // The browser clears its prepared grant on 401 or 403.
    let unavailable = || error(StatusCode::SERVICE_UNAVAILABLE, "Service unavailable");
    let Ok(mut client) = state.pool.get().await else {
        return Ok(unavailable());
    };
    match matches_subject(&**client, &token, subject).await {
        Ok(true) => (),
        Ok(false) => return Ok(unauthorized()),
        Err(_) => return Ok(unavailable()),
    }
    let workspace_write = headers.contains_key(workspace_edits::SCOPE);
    if workspace_write && !matches!(route, Route::Write) {
        return Err(Error::Invalid);
    }
    let snapshot_read = matches!(
        route,
        Route::Me
            | Route::Notebook
            | Route::DawnAttendance
            | Route::DawnReport
            | Route::AdminDawnJourney
            | Route::AdminStudentFlags
            | Route::Admin
            | Route::StudentAchievements
            | Route::StudentAttendance
            | Route::Groups
            | Route::RosterPhotos
    ) || (matches!(route, Route::StudentSearch | Route::StudentTrash)
        && parts.method == Method::GET);
    let base = headers
        .get("x-edit-base")
        .map(|v| v.to_str().map_err(|_| Error::Invalid))
        .transpose()?;
    let read_only =
        snapshot_read || matches!(route, Route::Homework) && parts.method == Method::GET;
    let mut tx = if read_only {
        client
            .build_transaction()
            .isolation_level(tokio_postgres::IsolationLevel::RepeatableRead)
            .read_only(true)
            .start()
            .await?
    } else if (base.is_some() && (path.starts_with("/api/admin/") || workspace_write))
        || (workspace_write && workspace_edits::creates_record(headers))
    {
        client
            .build_transaction()
            .isolation_level(tokio_postgres::IsolationLevel::RepeatableRead)
            .start()
            .await?
    } else {
        client.transaction().await?
    };
    if admin_accounts::PATHS.contains(&path) || path == "/api/me/profile" {
        admin_accounts::lock_auth(&tx, path).await?;
        match matches_subject(&*tx, &token, subject).await {
            Ok(true) => (),
            Ok(false) => return Ok(error(StatusCode::UNAUTHORIZED, "Unauthorized")),
            Err(_) => return Ok(unavailable()),
        }
    }
    if headers.contains_key("x-edit-time") || headers.contains_key("x-edit-id") {
        let field = |name| {
            headers
                .get(name)
                .and_then(|h| h.to_str().ok())
                .ok_or(Error::Invalid)
        };
        let time = field("x-edit-time")?;
        let id = field("x-edit-id")?;
        if !ledger::iso_datetime(time) || !ledger::valid_uuid(id) {
            return Err(Error::Invalid);
        }
        tx.query_one("SELECT set_config('wartaq.edit_id', $1, true)", &[&id])
            .await?;
    }
    let Some(mut grant) = access::load_with_lock(&tx, subject, !read_only).await? else {
        if matches!(route, Route::Me | Route::StudentAttendance) {
            let result = crate::guardian::read(&tx, subject, matches!(route, Route::Me)).await?;
            tx.commit().await?;
            return Ok(json_reply(StatusCode::OK, result));
        }
        return Ok(error(StatusCode::FORBIDDEN, "Forbidden"));
    };
    grant.enable_browser_scope();
    let allowed = !grant.requires_setup()
        && match route {
            Route::Notebook | Route::DawnReport => !grant.is_student() && grant.can_read(),
            Route::Admin => grant.is_admin() && grant.can_read() && grant.can_write(),
            Route::StudentAttendance => grant.student_name_and_group().is_some(),
            _ => false,
        };
    let validator = if snapshot_read && allowed {
        // Admin's teacher-active projection also changes when a grant expires without a write.
        let target = parts
            .uri
            .path_and_query()
            .map_or(path, |target| target.as_str());
        // The database-wide snapshot also covers changes to classmates' marks.
        let row = tx.query_one("SELECT md5((CASE WHEN $3 = '/api/notebook' THEN 'ashbal-private-read-v9:' ELSE 'ashbal-private-read-v6:' END) || $1 || ':' || $2 || ':' || pg_postmaster_start_time()::text || ':' || pg_current_snapshot()::text || ':' || CASE WHEN $3 = '/api/admin' THEN COALESCE((SELECT string_agg(t.id::text || ':' || COALESCE((t.active AND a.role='teacher' AND a.active AND (t.expires_at IS NULL OR t.expires_at>now()) AND (a.expires_at IS NULL OR a.expires_at>now())),false)::text, ',' ORDER BY t.id) FROM teachers t LEFT JOIN app_accounts a ON a.teacher_id=t.id), '') ELSE '' END)", &[&subject, &target, &path]).await?;
        let tag = format!("W/\"{}\"", row.get::<_, String>(0));
        if headers
            .get(header::IF_NONE_MATCH)
            .and_then(|v| v.to_str().ok())
            == Some(tag.as_str())
        {
            let vary = if matches!(route, Route::Notebook) {
                "accept-encoding, x-notebook-base"
            } else {
                "accept-encoding"
            };
            tx.commit().await?;
            return Ok((
                StatusCode::NOT_MODIFIED,
                [
                    (header::CACHE_CONTROL, "private, no-store"),
                    (header::ETAG, tag.as_str()),
                    (header::VARY, vary),
                ],
            )
                .into_response());
        }
        Some(tag)
    } else {
        None
    };
    let mut response: Value = match route {
        Route::Me => grant.me(),
        _ if grant.requires_setup() => return Err(Error::Forbidden),
        Route::Homework => {
            let bytes = bounded_body(body, 96 * 1024).await?;
            let result = crate::homework::request(
                &mut tx,
                &grant,
                subject,
                path,
                parts.uri.query().unwrap_or(""),
                &bytes,
            )
            .await?;
            tx.commit().await?;
            let mut response = json_reply(StatusCode::OK, result);
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            );
            return Ok(response);
        }
        Route::Groups if !grant.is_student() && grant.can_read() => {
            let mut params =
                url::form_urlencoded::parse(parts.uri.query().unwrap_or_default().as_bytes());
            let course = match params.next() {
                None if grant.is_admin() && grant.can_write() => None,
                None => return Err(Error::Forbidden),
                Some((key, id))
                    if key == "courseId" && ledger::valid_uuid(&id) && params.next().is_none() =>
                {
                    Some(id)
                }
                _ => return Err(Error::Invalid),
            };
            memorization::groups(&tx, &grant, course.as_deref()).await?
        }
        Route::PageUsage if !grant.is_student() && grant.can_read() && grant.can_write() => {
            let bytes = bounded_body(body, 512).await?;
            let counters: std::collections::BTreeMap<String, u16> =
                serde_json::from_slice(&bytes).map_err(|_| Error::Invalid)?;
            let fields = [
                "student", "teacher", "from", "to", "save", "other", "repeats", "deletes",
                "errors", "seconds", "selected", "saved",
            ];
            if counters.len() != fields.len()
                || fields.iter().any(|key| !counters.contains_key(*key))
                || counters["saved"] > 1
                || counters["selected"] > 1
            {
                return Err(Error::Invalid);
            }
            #[expect(clippy::print_stdout, reason = "Emit the structured usage log")]
            {
                println!("{}", json!({"event":"page_usage_v1","counts":counters}));
            }
            json!({"ok":true})
        }
        Route::PointsOptions if !grant.is_student() && grant.can_read() => {
            memorization::points_options(&tx, &grant).await?
        }
        Route::PointsRecords if grant.can_read() => {
            points_records::read(&tx, &grant, parts.uri.query().unwrap_or("")).await?
        }
        Route::CoursePoints if grant.is_admin() && grant.can_read() => {
            let query = parts.uri.query().unwrap_or("");
            let mut params = url::form_urlencoded::parse(query.as_bytes());
            let (key, id) = params.next().ok_or(Error::Invalid)?;
            if key != "courseId" || !ledger::valid_uuid(&id) || params.next().is_some() {
                return Err(Error::Invalid);
            }
            points_records::course_tally(&tx, &id).await?
        }
        Route::AdminStudentFlags if grant.is_admin() && grant.can_read() => {
            let query = parts.uri.query().unwrap_or_default();
            let mut params = url::form_urlencoded::parse(query.as_bytes());
            let (key, id) = params.next().ok_or(Error::Invalid)?;
            if key != "studentId" || !ledger::valid_uuid(&id) || params.next().is_some() {
                return Err(Error::Invalid);
            }
            let Some(flags) = student_flags::for_student(&tx, &id).await? else {
                return Ok(error(StatusCode::NOT_FOUND, "Not found"));
            };
            json!({"flags": flags})
        }
        Route::Memorization if !grant.is_student() && grant.can_read() => {
            memorization::read(&tx, &grant, parts.uri.query().unwrap_or("")).await?
        }
        Route::Diagnostics => {
            if !grant.is_admin() {
                return Err(Error::Forbidden);
            }
            tx.commit().await?;
            return Ok(telegram_conversations::read(&**client, &parts.method, &parts.uri).await?);
        }
        Route::DawnAttendance if !grant.is_student() && grant.can_read() => {
            crate::public_attendance::private(&tx, &grant).await?
        }
        Route::DawnReport if !grant.is_student() && grant.can_read() => {
            crate::public_attendance::report(&tx, &grant).await?
        }
        Route::StudentSearch if !grant.is_student() && grant.can_read() => {
            if !student_search::installed(&tx).await? {
                return Ok(error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "Search feedback unavailable",
                ));
            }
            if parts.method == Method::GET {
                student_search::read(&tx, &grant).await?
            } else {
                let bytes = bounded_body(body, 16_384).await?;
                student_search::write(&tx, &grant, subject, &bytes).await?
            }
        }
        Route::RosterPhotos if grant.all_students() && grant.can_read() => {
            roster_photos::read(&tx, &parts.uri, grant.is_admin()).await?
        }
        Route::AdminRosterPhotos if grant.is_admin() && grant.can_read() && grant.can_write() => {
            let bytes = bounded_body(body, roster_photos::MAX_BODY_LENGTH).await?;
            roster_photos::write(&tx, &bytes).await?
        }
        Route::AdminDawnJourney if grant.is_admin() && grant.can_read() => {
            use crate::public_attendance::AdminJourney;
            let query = match parts.uri.query() {
                None => AdminJourney::Snapshot,
                Some(query) => {
                    let (key, value) = url::form_urlencoded::parse(query.as_bytes())
                        .next()
                        .ok_or(Error::Invalid)?;
                    if query.contains('&') {
                        return Err(Error::Invalid);
                    }
                    match key.as_ref() {
                        "milestones" if value == "1" => AdminJourney::Milestones,
                        "studentId" if ledger::valid_uuid(&value) => {
                            AdminJourney::Student(value.into_owned())
                        }
                        "missedDate" if ledger::date(&value) => {
                            AdminJourney::Missed(value.into_owned())
                        }
                        "exportDays" if value.bytes().all(|byte| byte.is_ascii_digit()) => {
                            let days = value
                                .parse::<i64>()
                                .ok()
                                .filter(|days| (1..=30).contains(days))
                                .ok_or(Error::Invalid)?;
                            AdminJourney::Export(days)
                        }
                        _ => return Err(Error::Invalid),
                    }
                }
            };
            crate::public_attendance::admin_journey(&tx, query).await?
        }
        Route::Notebook if !grant.is_student() && grant.can_read() => {
            let gzip = accepts_gzip(headers);
            let query = parts.uri.query();
            let requested_base = headers
                .get(notebook_delta::BASE_HEADER)
                .and_then(|value| value.to_str().ok())
                .and_then(notebook_delta::NotebookBase::parse);
            let slice = notebook_slice(&tx, &grant, query.unwrap_or("")).await?;
            let encode = || async {
                let encoded = staff_reads::notebook_with_base(
                    &tx,
                    subject,
                    &grant,
                    gzip,
                    slice,
                    requested_base.as_ref(),
                )
                .await
                .map_err(Error::Other)?;
                Ok::<_, Error>(notebook_delta::EncodedNotebook {
                    body: Bytes::from(encoded.bytes),
                    base: encoded.base,
                    delta: encoded.delta,
                    gzip: encoded.gzip,
                })
            };
            let encoded = if let (None, Some(tag)) = (query, validator.as_deref()) {
                // Every caller has checked its own grant and read-only snapshot.
                let flight_base = requested_base
                    .as_ref()
                    .map(notebook_delta::NotebookBase::format);
                let active =
                    state
                        .notebook_reads
                        .active(subject, tag, gzip, flight_base.as_deref());
                active.get_or_try_init(encode).await?.clone()
            } else {
                encode().await?
            };
            tx.commit().await?;
            let mut response = Response::new(Body::from(encoded.body));
            let headers = response.headers_mut();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json;charset=utf-8"),
            );
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-store"),
            );
            headers.insert(
                header::VARY,
                HeaderValue::from_static("accept-encoding, x-notebook-base"),
            );
            headers.insert(
                notebook_delta::BASE_HEADER,
                HeaderValue::from_str(&encoded.base).map_err(|error| Error::Other(error.into()))?,
            );
            if encoded.delta {
                headers.insert(notebook_delta::DELTA_HEADER, HeaderValue::from_static("1"));
            }
            if encoded.gzip {
                headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
            }
            if let Some(tag) = validator {
                headers.insert(
                    header::ETAG,
                    HeaderValue::from_str(&tag).map_err(|error| Error::Other(error.into()))?,
                );
            }
            return Ok(response);
        }
        Route::Admin if grant.is_admin() && grant.can_read() && grant.can_write() => {
            staff_reads::admin_board(&tx, true)
                .await
                .map_err(Error::Other)?
        }
        Route::StudentTrash if grant.is_admin() && grant.can_read() && grant.can_write() => {
            if parts.method == Method::GET {
                student_trash::list(&tx).await?
            } else {
                student_trash::apply(&tx, &bounded_body(body, 2 * 1024 * 1024).await?).await?
            }
        }
        Route::StudentAchievements if grant.is_student() => {
            memorization::achievements(&tx, grant.id()).await?
        }
        Route::StudentAttendance => {
            let Some((name, group)) = grant.student_name_and_group() else {
                return Err(Error::Forbidden);
            };
            let student = grant.id();
            project_attendance(&tx, student, name, group).await?
        }
        Route::Write if path.starts_with("/api/admin/") => {
            if !grant.is_admin() || !grant.can_read() || !grant.can_write() {
                return Err(Error::Forbidden);
            }
            let input = read_body(body).await?;
            if path == "/api/admin/google-contact" {
                let (contact, name) = crate::google_contacts::prepare(&tx, input).await?;
                tx.commit().await?;
                let result = crate::google_contacts::create(contact, name)
                    .await
                    .unwrap_or_else(|| json!({"saved":false}));
                return Ok(json_reply(StatusCode::OK, result));
            }
            if path == "/api/admin/whatsapp" {
                let result = crate::whatsapp::apply(&tx, subject, input).await?;
                tx.commit().await?;
                return Ok(json_reply(StatusCode::OK, result));
            }
            if let Some(replay) =
                workspace_edits::replay(&tx, headers, subject, &grant, path, &input).await?
            {
                return Ok(json_reply(StatusCode::OK, replay));
            }
            if let Some(base) = base {
                crate::writes::check_revisions(&tx, path, &input, base).await?;
            }
            if path.starts_with("/api/admin/qr-cards/") {
                qr_cards::apply(&tx, path, input).await?
            } else if admin_accounts::PATHS.contains(&path) {
                admin_accounts::apply(
                    &tx,
                    path,
                    subject,
                    input,
                    admin_accounts::InvitationDelivery::Browser(&state.secret),
                )
                .await?
            } else if matches!(
                path,
                "/api/admin/teachers/save" | "/api/admin/teachers/remove"
            ) {
                teacher_profiles::write(&tx, path, &input).await?
            } else if path == "/api/admin/students/attendance" {
                roster_admin::apply_attendance(&tx, &grant, input).await?
            } else if path == "/api/admin/attendance/enroll-present" {
                roster_admin::enroll_present(&tx, &grant, input).await?
            } else if matches!(path, "/api/admin/students" | "/api/admin/students/enroll") {
                let mut input = input;
                let update_only = if path == "/api/admin/students" {
                    match input
                        .as_object_mut()
                        .and_then(|student| student.remove("updateOnly"))
                    {
                        None => false,
                        Some(Value::Bool(true)) => true,
                        _ => return Err(Error::Invalid),
                    }
                } else {
                    false
                };
                roster_admin::apply(&tx, &grant, path, input, update_only).await?
            } else if matches!(
                path,
                "/api/admin/enrollments"
                    | "/api/admin/enrollments/decision"
                    | "/api/admin/courses/status"
            ) {
                catalog_legacy::apply(&tx, path, subject, input).await?
            } else if path == "/api/admin/enrollments/grades" {
                if let Some(response) = grade_sync::apply(&tx, subject, &grant, &input).await? {
                    response
                } else {
                    catalog::apply(&tx, path, subject, input).await?
                }
            } else if base.is_some()
                && matches!(
                    path,
                    "/api/admin/enrollments/assignment" | "/api/admin/enrollments/materials"
                )
            {
                let id = input["id"]
                    .as_str()
                    .or_else(|| input["ids"][0].as_str())
                    .ok_or(Error::Invalid)?
                    .to_owned();
                let mut result = catalog::apply(&tx, path, subject, input).await?;
                // Bulk assignments update every requested row in the same transaction.
                let saved = tx.query_one("SELECT COALESCE(edit_xid,0)::text FROM course_enrollments WHERE id=$1::text::uuid", &[&id]).await?;
                result["revision"] = json!(saved.get::<_, String>(0));
                result
            } else {
                catalog::apply(&tx, path, subject, input).await?
            }
        }
        Route::Write
            if !grant.is_student()
                && grant.can_write()
                && (!matches!(path, "/api/attendance/sync" | "/api/student/sync")
                    || grant.can_read()) =>
        {
            let input = read_body(body).await?;
            if let Some(replay) =
                workspace_edits::replay(&tx, headers, subject, &grant, path, &input).await?
            {
                return Ok(json_reply(StatusCode::OK, replay));
            }
            match path {
                "/api/me/profile" => workspace_edits::rename(&tx, subject, &input).await?,
                "/api/groups/save"
                | "/api/groups/transfer"
                | "/api/groups/enrollments"
                | "/api/groups/remove" => {
                    if !grant.is_admin() || !grant.can_read() {
                        return Err(Error::Forbidden);
                    }
                    memorization::group_write(&tx, path, &input).await?
                }
                "/api/points/manual" | "/api/points/cst" if grant.can_read() => {
                    memorization::points_write(&tx, path, subject, &grant, &input).await?
                }
                "/api/memorization/direction"
                | "/api/memorization/record"
                | "/api/memorization/correct"
                    if grant.can_read() =>
                {
                    memorization::write(&tx, path, subject, &grant, &input).await?
                }
                "/api/events/correct" => ledger_writes::correct(&tx, &grant, input).await?,
                "/api/student/update" => {
                    student_writes::apply(&tx, path, &grant, grant.can_read(), input).await?
                }
                "/api/student/name-suggestions" if grant.can_read() => {
                    roster_admin::name_suggestions(&tx, &grant, &input).await?
                }
                "/api/student/name-suggestions" => return Err(Error::Forbidden),
                "/api/student/sync" => {
                    let result = match input["operation"]["kind"].as_str() {
                        Some("note") => {
                            student_writes::sync_note(&tx, subject, &grant, &input).await?
                        }
                        Some("contact") => {
                            student_writes::sync_contact(&tx, subject, &grant, &input).await?
                        }
                        Some("profile-v1") => {
                            student_writes::sync_profile(&tx, subject, &grant, &input).await?
                        }
                        _ => return Err(Error::Invalid),
                    };
                    result.ok_or(Error::Invalid)?
                }
                _ => ledger_writes::apply(&tx, path, subject, &grant, input).await?,
            }
        }
        _ => return Err(Error::Forbidden),
    };
    if workspace_write {
        response["workspaceSaved"] = json!(true);
    }
    // Send the revision to chain local edits made before this readback.
    if workspace_write
        && response.get("revision").is_none()
        && matches!(
            path,
            "/api/admin/students"
                | "/api/admin/students/enroll"
                | "/api/admin/students/attendance"
                | "/api/admin/courses"
                | "/api/admin/courses/status"
                | "/api/admin/enrollments/membership"
                | "/api/groups/enrollments"
                | "/api/admin/teachers/save"
                | "/api/groups/save"
        )
    {
        let revision: String = tx
            .query_one("SELECT txid_current()::text", &[])
            .await?
            .get(0);
        response["revision"] = json!(revision);
    }
    tx.commit().await?;
    let mut response = json_reply(StatusCode::OK, response);
    if let Some(tag) = validator {
        response.headers_mut().insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-store"),
        );
        response
            .headers_mut()
            .insert(header::VARY, HeaderValue::from_static("accept-encoding"));
        response.headers_mut().insert(
            header::ETAG,
            HeaderValue::from_str(&tag).map_err(|error| Error::Other(error.into()))?,
        );
    }
    Ok(response)
}

#[cfg(test)]
mod snapshot_encoding_tests {
    use super::*;

    #[test]
    fn gzip_negotiation_respects_explicit_refusal_and_wildcard() {
        let mut headers = HeaderMap::new();
        assert!(!accepts_gzip(&headers));
        headers.insert(
            header::ACCEPT_ENCODING,
            HeaderValue::from_static("br, gzip;q=0.5"),
        );
        assert!(accepts_gzip(&headers));
        headers.insert(
            header::ACCEPT_ENCODING,
            HeaderValue::from_static("*;q=1, gzip;q=0"),
        );
        assert!(!accepts_gzip(&headers));
        headers.insert(header::ACCEPT_ENCODING, HeaderValue::from_static("*;q=0.5"));
        assert!(accepts_gzip(&headers));
        headers.append(
            header::ACCEPT_ENCODING,
            HeaderValue::from_static("GZIP;q=0"),
        );
        assert!(!accepts_gzip(&headers));
        headers.insert(
            header::ACCEPT_ENCODING,
            HeaderValue::from_static("gzip;q=1;q=0.5, *;q=1"),
        );
        assert!(!accepts_gzip(&headers));
    }
}
