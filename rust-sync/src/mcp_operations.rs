use base64::{Engine, engine::general_purpose::STANDARD};
use deadpool_postgres::Pool;
use ring::digest::{SHA256, digest};
use serde_json::{Value, json};
use tokio_postgres::{IsolationLevel, Transaction};

use crate::{
    access::{self, Grant},
    admin_accounts, auth_invitation_profile, auth_profile, catalog, catalog_legacy, ledger,
    ledger_writes,
    mcp_tools::{Access, Operation, ResponseMapping, Role, map_failure, map_success},
    memorization, oauth, qr_card_download, roster_admin, session_identity, staff_reads,
    student_duplicates, student_flags, student_writes, telegram_teacher,
    writes::Error,
};

#[derive(Clone, Copy)]
pub(crate) enum Identity<'a> {
    Telegram(&'a telegram_teacher::Credential),
    OAuth(&'a oauth::Grant),
    Browser(&'a BrowserSession),
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct BrowserAccess {
    role: Role,
    roster_id: String,
    read: bool,
    write: bool,
    expires_at: Option<String>,
    assignments: Vec<String>,
    internal_courses: Vec<String>,
}

impl BrowserAccess {
    pub(crate) fn role(&self) -> Role {
        self.role
    }

    pub(crate) fn can_manage(&self) -> bool {
        self.role == Role::Administrator && self.read && self.write
    }

    pub(crate) fn chat_fingerprint(&self) -> Vec<u8> {
        let role = match self.role {
            Role::Administrator => "administrator",
            Role::Teacher => "teacher",
            Role::Student => "student",
        };
        // A versioned encoding of permission values only, independent of login and signing key.
        let mut scope = json!([1, role, self.roster_id, self.read, self.write]);
        // A saved answer can contain a course name or attendance totals. Keep existing
        // chats usable for unaffected accounts, and restore them when access returns.
        if !self.internal_courses.is_empty() {
            scope = json!([2, scope, self.internal_courses]);
        }
        digest(&SHA256, scope.to_string().as_bytes())
            .as_ref()
            .to_vec()
    }

    pub(crate) fn teacher_scope(&self) -> &[String] {
        &self.assignments
    }
}

pub(crate) struct BrowserSession {
    token: String,
    pub session_id: String,
    pub user_id: String,
    pub access: BrowserAccess,
}

impl BrowserSession {
    pub(crate) async fn authenticate(
        pool: &Pool,
        token: String,
        expected: &str,
    ) -> Result<Option<Self>, Error> {
        let mut db = pool
            .get()
            .await
            .map_err(|error| Error::Other(error.into()))?;
        if session_identity::user_id(&**db, &token).await?.as_deref() != Some(expected) {
            return Ok(None);
        }
        let tx = db.transaction().await?;
        let Some(grant) = access::load(&tx, expected).await? else {
            return Ok(None);
        };
        let Some(access) = Self::permissions(&tx, &grant).await? else {
            return Ok(None);
        };
        let Some(session_id) = Self::session_id(&tx, &token, expected).await? else {
            return Ok(None);
        };
        tx.commit().await?;
        Ok(Some(Self {
            token,
            session_id,
            user_id: expected.to_owned(),
            access,
        }))
    }

    async fn permissions(
        tx: &Transaction<'_>,
        grant: &Grant,
    ) -> Result<Option<BrowserAccess>, Error> {
        if grant.requires_setup() || !grant.can_read() {
            return Ok(None);
        }
        let role = role(grant);
        // A change in the Teacher's roster invalidates draft and conversation data read
        // with earlier permissions, even when the Teacher's application role is unchanged.
        let assignments = if role == Role::Teacher {
            tx.query_one(
                "SELECT coalesce(array_agg(id::text ORDER BY id), '{}'::text[])
                 FROM students WHERE active AND deleted_at IS NULL AND teacher_id = $1::text::uuid",
                &[&grant.id()],
            )
            .await?
            .get(0)
        } else {
            Vec::new()
        };
        let internal_courses = if role == Role::Student {
            // Former enrollments can also have attendance in earlier conversations.
            tx.query(
                "SELECT c.id::text FROM course_enrollments e JOIN courses c ON c.id=e.course_id
                 WHERE e.student_id=$1::text::uuid AND NOT c.visible_to_parents ORDER BY c.id",
                &[&grant.id()],
            )
            .await?
            .into_iter()
            .map(|row| row.get(0))
            .collect()
        } else {
            Vec::new()
        };
        Ok(Some(BrowserAccess {
            role,
            roster_id: grant.id().to_owned(),
            read: grant.can_read(),
            write: grant.can_write(),
            expires_at: grant.expires_at().map(str::to_owned),
            assignments,
            internal_courses,
        }))
    }

    async fn session_id(
        tx: &Transaction<'_>,
        token: &str,
        subject: &str,
    ) -> Result<Option<String>, Error> {
        Ok(tx.query_opt(
            r#"SELECT s.id::text FROM neon_auth.session s JOIN neon_auth."user" u ON u.id = s."userId"
               WHERE s.token = $1 AND s."userId" = $2::text::uuid AND s."expiresAt" > statement_timestamp()
               FOR SHARE OF s"#,
            &[&token, &subject],
        ).await?.map(|row| row.get(0)))
    }

    pub(crate) async fn authorize(&self, tx: &Transaction<'_>) -> Result<Option<Grant>, Error> {
        let Some(grant) = access::load(tx, &self.user_id).await? else {
            return Ok(None);
        };
        if Self::permissions(tx, &grant).await?.as_ref() != Some(&self.access)
            || Self::session_id(tx, &self.token, &self.user_id)
                .await?
                .as_deref()
                != Some(&self.session_id)
        {
            return Ok(None);
        }
        Ok(Some(grant))
    }
}

impl Identity<'_> {
    fn subject(&self) -> &str {
        match self {
            Self::Telegram(credential) => credential.subject(),
            Self::OAuth(grant) => &grant.user_id,
            Self::Browser(session) => &session.user_id,
        }
    }

    fn telegram(&self) -> bool {
        matches!(self, Self::Telegram(_))
    }

    async fn authorize(&self, tx: &Transaction<'_>, lock: bool) -> Result<Option<Grant>, Error> {
        match self {
            Self::Telegram(credential) => Ok(telegram_teacher::authorize(tx, credential).await?),
            Self::OAuth(credential) => {
                if !credential.still_active(tx).await? {
                    return Ok(None);
                }
                Ok(access::load_with_lock(tx, self.subject(), lock).await?)
            }
            Self::Browser(session) => session.authorize(tx).await,
        }
    }

    fn has_scope(&self, wanted: &str) -> bool {
        match self {
            Self::Telegram(_) => true,
            Self::OAuth(grant) => grant.scopes.iter().any(|scope| scope == wanted),
            Self::Browser(_) => matches!(wanted, "mcp:read" | "mcp:write"),
        }
    }
}

pub(crate) struct Session {
    pub access: Access,
    pub year: i32,
}

fn role(grant: &Grant) -> Role {
    if grant.is_admin() {
        Role::Administrator
    } else if grant.is_student() {
        Role::Student
    } else {
        Role::Teacher
    }
}

pub(crate) async fn open(
    pool: &Pool,
    identity: Identity<'_>,
    teacher_workflow: bool,
) -> Result<Option<Session>, Error> {
    let mut db = pool
        .get()
        .await
        .map_err(|error| Error::Other(error.into()))?;
    let tx = db.transaction().await?;
    let Some(grant) = identity.authorize(&tx, true).await? else {
        return Ok(None);
    };
    let year = tx
        .query_one("SELECT extract(year from now())::int", &[])
        .await?
        .get(0);
    tx.commit().await?;
    Ok(Some(Session {
        access: Access {
            role: role(&grant),
            read_scope: identity.has_scope("mcp:read"),
            write_scope: identity.has_scope("mcp:write"),
            can_read: grant.can_read(),
            can_write: grant.can_write(),
            ready: identity.telegram() || !grant.requires_setup(),
            teacher_workflow,
            invitation: !identity.telegram()
                && grant.me()["account"].get("invitationProfile").is_some(),
            user_id: identity.subject().to_owned(),
            name: grant.name().to_owned(),
        },
        year,
    }))
}

pub(crate) fn text(message: &str, is_error: bool) -> Value {
    let mut result = json!({"content":[{"type":"text","text":message}]});
    if is_error {
        result["isError"] = json!(true);
    }
    result
}

pub(crate) async fn call(
    pool: &Pool,
    origin: &str,
    secret: Option<&str>,
    identity: Identity<'_>,
    operation: Operation,
) -> Value {
    let result = execute(pool, origin, secret, identity, &operation).await;
    match result {
        Ok(value) => {
            let result = match &operation.response {
                ResponseMapping::Invitation => return invitation_result(value, origin),
                ResponseMapping::Handoff => return text(value.as_str().unwrap_or_default(), false),
                ResponseMapping::CourseExport(filter) => crate::mcp_courses::export(&value, filter),
                ResponseMapping::QrCardPdf { ar } => {
                    return qr_card_pdf_result(&value, *ar, origin, identity).await;
                }
                mapping => map_success(mapping, value, origin).map(|value| {
                    let mut response = text(&value.to_string(), false);
                    if value.get("duplicateCandidates").is_some() {
                        response["structuredContent"] = value;
                    }
                    response
                }),
            };
            result.unwrap_or_else(|message| text(message, true))
        }
        Err(Error::Conflict)
            if operation.path == "/api/admin/students/merge"
                && matches!(identity, Identity::Browser(_)) =>
        {
            text(r#"{"merged":false}"#, false)
        }
        Err(Error::Conflict | Error::Forbidden | Error::Invalid | Error::NotFound)
            if operation.path == memorization::AWQAF =>
        {
            text(r#"{"saved":0}"#, false)
        }
        Err(Error::Conflict) if operation.path == memorization::RECORD => {
            text(r#"{"kind":"conflict"}"#, false)
        }
        Err(Error::Forbidden | Error::Invalid | Error::NotFound)
            if operation.path == memorization::RECORD =>
        {
            text(r#"{"kind":"unavailable"}"#, false)
        }
        Err(problem) => {
            let message = match problem {
                Error::Invalid if operation.path == "/api/mcp/profile" => "Invalid account data",
                Error::Invalid => "Invalid request",
                Error::Forbidden => "Forbidden",
                Error::Conflict if operation.path == "/api/admin/qr-cards/export" => {
                    "QR cards require active student records"
                }
                Error::Conflict => "Conflict",
                Error::NotFound if operation.path == "/api/admin/qr-cards/export" => {
                    "One or more studentIds were not found"
                }
                Error::NotFound if operation.path == "/api/admin/qr-cards/status" => {
                    "Course not found"
                }
                Error::NotFound if operation.path == "/api/admin/qr-cards/lookup" => {
                    "No student found for this QR payload"
                }
                Error::TooLarge => "Request too large",
                Error::StudentName(problem) => return text(problem.message(), true),
                Error::StudentDuplicate(problem, candidates) => {
                    let warning = crate::writes::duplicate_warning(problem, candidates);
                    let mut response = text(&warning.to_string(), true);
                    response["structuredContent"] = warning;
                    return response;
                }
                Error::Other(problem) if problem.is::<ledger::InvalidData>() => "Invalid request",
                Error::NotFound | Error::Other(_) => "Server error",
            };
            text(
                &map_failure(&operation.response, &json!({"error":message}).to_string()),
                true,
            )
        }
    }
}

async fn qr_card_pdf_result(
    value: &Value,
    ar: bool,
    origin: &str,
    identity: Identity<'_>,
) -> Value {
    let Some(cards) = value["cards"].as_array() else {
        return text("QR card export returned invalid data", true);
    };
    let Ok(pdf) = crate::qr_card_pdf::render(&value["cards"], ar).await else {
        return text("Unable to render the QR card PDF", true);
    };
    let included: Vec<_> = cards.iter().map(|card| {
        json!({"studentId":card["studentId"],"displayName":card["name"],"qrPayload":card["qr"]})
    }).collect();
    let pdf = axum::body::Bytes::from(pdf);
    let filename = qr_card_download::FILENAME;
    let mut metadata = json!({"filename":filename,"cards":included});
    let download = match identity {
        Identity::OAuth(grant) => qr_card_download::keep(origin, grant, pdf.clone()),
        Identity::Telegram(_) | Identity::Browser(_) => None,
    };
    if let Some(url) = &download {
        metadata["downloadUrl"] = json!(url);
    }
    let mut content = vec![
        json!({"type":"text","text":metadata.to_string()}),
        json!({"type":"resource","resource":{
            "uri":"ashbal://exports/qr-cards.pdf",
            "mimeType":"application/pdf",
            "blob":STANDARD.encode(pdf)
        }}),
    ];
    if let Some(url) = download {
        content.push(json!({
            "type":"text", "text":format!("[Download QR card PDF]({url})")
        }));
        content.push(json!({
            "type":"resource_link", "uri":url, "name":filename,
            "title":"Download QR card PDF", "mimeType":"application/pdf"
        }));
    }
    json!({
        "structuredContent":metadata,
        "content":content
    })
}

fn link(origin: &str, options: &[(&str, &str)]) -> Result<String, Error> {
    let mut url = url::Url::parse(origin).map_err(|error| Error::Other(error.into()))?;
    url.query_pairs_mut()
        .append_pair("page", "app")
        .extend_pairs(options.iter().copied());
    Ok(url.into())
}

fn invitation_result(value: Value, origin: &str) -> Value {
    let Some(request_id) = value["requestId"]
        .as_str()
        .filter(|id| ledger::valid_uuid(id))
    else {
        return text("Invitation response invalid", true);
    };
    let Ok(url) = link(
        origin,
        &[
            ("view", "invitation-message"),
            ("inviteMessage", request_id),
        ],
    ) else {
        return text("Invitation link unavailable", true);
    };
    let mut result = text(&format!("Open the private invitation: {url}"), false);
    if let Some(candidates) = value.get("duplicateCandidates") {
        result["content"]
            .as_array_mut()
            .expect("MCP text content")
            .push(
                json!({"type":"text","text":json!({"duplicateCandidates":candidates}).to_string()}),
            );
    }
    result["structuredContent"] = json!({"requestId":request_id,"url":url});
    result
}

async fn execute(
    pool: &Pool,
    origin: &str,
    secret: Option<&str>,
    identity: Identity<'_>,
    operation: &Operation,
) -> Result<Value, Error> {
    let mut db = pool
        .get()
        .await
        .map_err(|error| Error::Other(error.into()))?;
    // A repeatable snapshot keeps each assistant read consistent. Locking each course
    // as well can abort the read if an unrelated course changes during the scan.
    // Browser tools revalidate the session and assignments again after dispatch.
    let browser_read = matches!(identity, Identity::Browser(_)) && operation.method == "GET";
    let subject = identity.subject();
    let path = operation.path;
    let snapshot_read = path == student_duplicates::PATH && !identity.telegram();
    let tx = if snapshot_read
        || browser_read
        || operation.edit.as_ref().is_some_and(|e| e.base.is_some())
    {
        db.build_transaction()
            .isolation_level(IsolationLevel::RepeatableRead)
            .read_only(snapshot_read && matches!(identity, Identity::OAuth(_)))
            .start()
            .await?
    } else {
        db.transaction().await?
    };
    if path == "/api/me/invitation-profile" {
        tx.execute(
            "SELECT pg_advisory_xact_lock(hashtextextended('auth-mutations', 0))",
            &[],
        )
        .await?;
    }
    if admin_accounts::PATHS.contains(&path) {
        admin_accounts::lock_auth(&tx, path).await?;
    }
    let grant = identity
        .authorize(&tx, !snapshot_read)
        .await?
        .ok_or(Error::Forbidden)?;
    let profile_pending = grant.requires_setup() && !identity.telegram();
    let staff = !grant.is_student() && !profile_pending;
    let classroom =
        staff && !grant.is_admin() && grant.can_read() && identity.has_scope("mcp:read");
    let admin = staff && grant.is_admin() && grant.can_read() && grant.can_write();
    let flags_read = admin && identity.has_scope("mcp:read");
    let flags_write = flags_read && identity.has_scope("mcp:write");
    let body = &operation.body;
    let input = || body.as_ref().ok_or(Error::Invalid);
    if let Some(edit) = &operation.edit {
        if let Some(base) = &edit.base {
            if !admin {
                return Err(Error::Forbidden);
            }
            crate::writes::check_revisions(&tx, path, input()?, base).await?;
        }
        tx.query_one("SELECT set_config('wartaq.edit_id', $1, true)", &[&edit.id])
            .await?;
    }
    let result = match (operation.method, path) {
        ("GET", "/api/me") if identity.telegram() => {
            json!({"account":grant.view(), "teacher":grant.view()})
        }
        ("GET", "/api/me") => grant.me(),
        ("GET" | "POST", "/api/mcp/profile") => profile(&tx, subject, body.as_ref()).await?,
        ("POST", "/api/me/invitation-profile") if !profile_pending && !identity.telegram() => {
            auth_invitation_profile::save_with_access(&tx, subject, None, input().cloned()).await?
        }
        ("GET", "/mcp/handoff/setup") if profile_pending => {
            json!(format!(
                "Open this link and sign in as the account being set up: {}",
                link(origin, &[])?
            ))
        }
        ("GET", "/mcp/handoff/profile")
            if !profile_pending
                && !identity.telegram()
                && grant.me()["account"].get("invitationProfile").is_some() =>
        {
            json!(format!(
                "Open your profile and sign in as the intended account: {}",
                link(origin, &[("view", "profile")])?
            ))
        }
        ("GET", "/mcp/handoff/reset") if admin => {
            let mut options = vec![("view", "settings")];
            if let Some(id) = input()?["authUserId"].as_str() {
                options.push(("account", id));
            }
            json!(format!(
                "Open Accounts as the intended administrator, then select Reset password. {}",
                link(origin, &options)?
            ))
        }
        ("GET", "/api/notebook") if staff && grant.can_read() => {
            let mut snapshot = staff_reads::snapshot_with_locks(&tx, &grant, true, !browser_read)
                .await
                .map_err(Error::Other)?;
            if !grant.all_students()
                && matches!(
                    operation.response,
                    ResponseMapping::Courses(Some(_)) | ResponseMapping::AttendanceView(_)
                )
            {
                let dates =
                    crate::notebook_student::outside_roster_course_dates(&tx, &grant).await?;
                snapshot["peerCourseDates"] = json!(dates);
            }
            snapshot
        }
        ("GET", memorization::TELEGRAM_STATUS) if classroom => {
            memorization::telegram_status(&tx, &grant, input()?).await?
        }
        ("POST", memorization::AWQAF)
            if staff
                && grant.can_read()
                && grant.can_write()
                && identity.has_scope("mcp:read")
                && identity.has_scope("mcp:write") =>
        {
            memorization::record_awqaf(&tx, subject, &grant, input()?).await?
        }
        ("POST", memorization::RECORD)
            if classroom && grant.can_write() && identity.has_scope("mcp:write") =>
        {
            memorization::record_telegram(&tx, subject, &grant, input()?).await?;
            json!({"kind":"saved"})
        }
        ("GET", "/api/student/attendance") if !profile_pending && grant.is_student() => {
            let (name, group) = grant.student_name_and_group().ok_or(Error::Forbidden)?;
            ledger::student_attendance(&tx, grant.id(), name, group)
                .await
                .map_err(Error::Other)?
        }
        ("GET", "/api/admin") if admin => staff_reads::admin_board(&tx, false)
            .await
            .map_err(Error::Other)?,
        ("GET", student_duplicates::PATH)
            if !identity.telegram()
                && staff
                && grant.is_admin()
                && grant.can_read()
                && identity.has_scope("mcp:read") =>
        {
            let ResponseMapping::StudentDuplicates(page) = &operation.response else {
                return Err(Error::Invalid);
            };
            student_duplicates::find(&tx, page).await?
        }
        ("GET", "/mcp/course-workflow" | "/mcp/course-report") if admin => {
            let snapshot = staff_reads::snapshot_with_locks(&tx, &grant, true, !browser_read)
                .await
                .map_err(Error::Other)?;
            let board = staff_reads::admin_board(&tx, false)
                .await
                .map_err(Error::Other)?;
            json!({"notebook":snapshot,"admin":board})
        }
        ("POST", "/api/student/update") if staff && grant.can_write() => {
            student_writes::apply(
                &tx,
                path,
                &grant,
                grant.can_read() && identity.has_scope("mcp:read"),
                input()?.clone(),
            )
            .await?
        }
        ("POST", "/api/student/sync") if staff && grant.can_read() && grant.can_write() => {
            sync_student(&tx, subject, &grant, input()?).await?
        }
        ("POST", "/api/attendance/sync") if staff && grant.can_read() && grant.can_write() => {
            ledger_writes::apply(&tx, path, subject, &grant, input()?.clone()).await?
        }
        ("POST", "/api/events") if staff && grant.can_write() => {
            ledger_writes::apply(&tx, path, subject, &grant, input()?.clone()).await?
        }
        ("POST", path) if admin && admin_accounts::PATHS.contains(&path) => {
            let secret = secret.ok_or(Error::Forbidden)?;
            admin_accounts::apply(
                &tx,
                path,
                subject,
                input()?.clone(),
                admin_accounts::InvitationDelivery::Mcp(secret),
            )
            .await?
        }
        ("POST", "/api/admin/students/merge") if flags_write => {
            crate::student_trash::merge(&tx, input()?.clone()).await?
        }
        ("POST", "/api/admin/students" | "/api/admin/students/enroll") if admin => {
            roster_admin::apply(&tx, &grant, path, input()?.clone(), false).await?
        }
        ("POST", "/api/admin/enrollments/decision" | "/api/admin/courses/status") if admin => {
            catalog_legacy::apply(&tx, path, subject, input()?.clone()).await?
        }
        ("POST", "/api/admin/qr-cards/status" | "/api/admin/qr-cards/lookup") => {
            if !flags_read {
                return Err(Error::Forbidden);
            }
            crate::qr_cards::apply(&tx, path, input()?.clone()).await?
        }
        ("POST", "/api/admin/qr-cards/export") => {
            if !flags_write {
                return Err(Error::Forbidden);
            }
            crate::qr_cards::apply(&tx, path, input()?.clone()).await?
        }
        ("POST", path) if admin && path.starts_with("/api/admin/") => {
            catalog::apply(&tx, path, subject, input()?.clone()).await?
        }
        ("POST", path) if path == student_flags::LIST && flags_read => {
            student_flags::list(&tx, input()?).await?
        }
        ("POST", path)
            if (path == student_flags::SET || path == student_flags::CLEAR) && flags_write =>
        {
            student_flags::apply(&tx, path, input()?).await?
        }
        _ => return Err(Error::Forbidden),
    };
    tx.commit().await?;
    Ok(result)
}

async fn profile(
    tx: &Transaction<'_>,
    subject: &str,
    input: Option<&Value>,
) -> Result<Value, Error> {
    let row = if let Some(input) = input {
        if !auth_profile::profile_valid(input) {
            return Err(Error::Invalid);
        }
        let name = input["name"]
            .as_str()
            .map(ledger::js_trim)
            .ok_or(Error::Invalid)?;
        let image = input["image"].as_str();
        tx.query_one("UPDATE neon_auth.\"user\" SET name = $2, image = CASE WHEN $3 THEN $4::text ELSE image END, \"updatedAt\" = now() WHERE id = $1::text::uuid RETURNING name, image", &[&subject, &name, &input.get("image").is_some(), &image]).await?
    } else {
        tx.query_one(
            "SELECT name, image FROM neon_auth.\"user\" WHERE id = $1::text::uuid",
            &[&subject],
        )
        .await?
    };
    Ok(json!({"name":row.get::<_, String>(0), "image":row.get::<_, Option<String>>(1)}))
}

async fn sync_student(
    tx: &Transaction<'_>,
    subject: &str,
    grant: &Grant,
    input: &Value,
) -> Result<Value, Error> {
    match input["operation"]["kind"].as_str() {
        Some("note") => student_writes::sync_note(tx, subject, grant, input).await?,
        Some("profile-v1") => student_writes::sync_profile(tx, subject, grant, input).await?,
        _ => None,
    }
    .ok_or(Error::Invalid)
}
