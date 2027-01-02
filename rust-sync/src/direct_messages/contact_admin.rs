//! Contact is a human conversation. Only a session-bound staff decision can
//! append an inbound reply. Drafting has no tools or access to the decision route.
use super::*;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::digest::{SHA256, digest};

mod drafts;
mod records;
#[cfg(test)]
mod tests;

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/messages/contact-admin/history", post(history))
        .route("/api/messages/contact-admin/send", post(send))
        .route("/api/messages/contact-admin/queue", post(queue))
        .route("/api/messages/contact-admin/review", post(review))
        .route("/api/messages/contact-admin/decide", post(decide))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Family {
    student_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SendMessage {
    student_id: Option<String>,
    id: String,
    body: String,
}

fn body(text: &str) -> Result<&str, Problem> {
    let value = text.trim();
    if value.is_empty() || value.contains('\0') || value.chars().count() > 2000 {
        return Err(Problem::Invalid);
    }
    Ok(value)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    id: String,
    body: String,
    mine: bool,
    created_at: String,
}

#[derive(Serialize)]
struct History {
    messages: Vec<Message>,
}

async fn family(
    tx: &Transaction<'_>,
    auth: &Auth,
    student: Option<String>,
) -> Result<(String, Option<String>), Problem> {
    auth.check_session(tx).await?;
    let child = student.map(uuid).transpose()?;
    let row = tx
        .query_opt(
            "SELECT student_id::text,guardian_revision::text FROM contact_families
        WHERE requester=$1::text::uuid AND
        (student_id=$2::text::uuid OR ($2 IS NULL AND guardian_revision IS NULL))",
            &[&auth.subject, &child],
        )
        .await?
        .ok_or(Problem::Forbidden)?;
    Ok((row.get(0), row.get(1)))
}

async fn messages(
    tx: &Transaction<'_>,
    thread: &str,
    staff: bool,
) -> Result<Vec<Message>, Problem> {
    // Approved replies tied to a course disappear when its family visibility
    // or enrollment is withdrawn. No author, draft, action or event identifiers.
    let rows=tx.query(r#"SELECT m.id::text, m.body, (m.reply_to IS NOT NULL)=$2,
            to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
        FROM contact_messages m JOIN contact_threads t ON t.id=m.thread_id
        WHERE m.thread_id=$1::text::uuid AND (m.course_id IS NULL OR (NOT $2 AND m.reply_to IS NULL) OR EXISTS(
           SELECT FROM course_enrollments e JOIN courses c ON c.id=e.course_id
           WHERE e.course_id=m.course_id AND e.student_id=t.student_id AND e.active AND c.visible_to_parents AND (NOT $2 OR c.open)))
        ORDER BY m.sequence"#,&[&thread,&staff]).await?;
    Ok(rows
        .iter()
        .map(|r| Message {
            id: r.get(0),
            body: r.get(1),
            mine: r.get(2),
            created_at: r.get(3),
        })
        .collect())
}

async fn history(State(app): State<AppState>, request: Request) -> Result<Json<History>, Problem> {
    let auth = Auth::from_headers(&app, request.headers(), true)?;
    let input: Family = json_body(request).await?;
    let mut db = app.pool.get().await?;
    let tx = snapshot(&mut db).await?;
    let (student, grant) = family(&tx, &auth, input.student_id).await?;
    let thread = tx
        .query_opt(
            "SELECT id::text FROM contact_threads WHERE requester=$1::text::uuid
      AND student_id=$2::text::uuid AND guardian_revision IS NOT DISTINCT FROM $3::text::uuid",
            &[&auth.subject, &student, &grant],
        )
        .await?;
    let messages = match thread {
        Some(row) => messages(&tx, row.get(0), false).await?,
        None => vec![],
    };
    tx.commit().await?;
    Ok(Json(History { messages }))
}

pub(super) async fn notify(
    tx: &Transaction<'_>,
    thread: &str,
    message: &str,
    reply: bool,
) -> Result<(), Problem> {
    // One waiting alert per subscribed browser, independent from direct DMs.
    tx.execute(
        r#"UPDATE direct_message_push_subscriptions p
        SET pending_contact_id=$2::text::uuid,contact_attempt_at=statement_timestamp()
        FROM neon_auth.session s WHERE p.session_id=s.id AND s."expiresAt">statement_timestamp()
          AND s."userId" IN (
             SELECT reviewer FROM contact_reviewers WHERE id=$1::text::uuid AND NOT $3
             UNION SELECT requester FROM contact_scope WHERE id=$1::text::uuid AND $3)"#,
        &[&thread, &message, &reply],
    )
    .await?;
    Ok(())
}

async fn lock_grants(
    tx: &Transaction<'_>,
    student: &str,
    requester: &str,
    actor: &str,
) -> Result<(), Problem> {
    tx.query_one(
        "SELECT pg_advisory_xact_lock_shared(hashtextextended('auth-mutations',0))",
        &[],
    )
    .await?;
    tx.query(
        "SELECT id FROM students WHERE id=$1::text::uuid FOR UPDATE",
        &[&student],
    )
    .await?;
    tx.query(
        "SELECT user_id FROM guardian_access WHERE user_id=$1::text::uuid FOR SHARE",
        &[&requester],
    )
    .await?;
    tx.query("SELECT auth_user_id FROM app_accounts WHERE student_id=$1::text::uuid OR auth_user_id IN ($2,$3)
        ORDER BY auth_user_id FOR SHARE",&[&student,&requester,&actor]).await?;
    tx.query(
        "SELECT t.id FROM teachers t JOIN app_accounts a ON t.id=a.teacher_id
        WHERE a.auth_user_id=$1 FOR SHARE OF t",
        &[&actor],
    )
    .await?;
    tx.query(
        "SELECT e.id FROM course_enrollments e JOIN courses c ON c.id=e.course_id
        WHERE e.student_id=$1::text::uuid ORDER BY e.id FOR SHARE OF e,c",
        &[&student],
    )
    .await?;
    tx.query(
        "SELECT id FROM groups WHERE id IN (SELECT group_id FROM students WHERE id=$1::text::uuid
        UNION SELECT group_id FROM course_enrollments WHERE student_id=$1::text::uuid)
        ORDER BY id FOR SHARE",
        &[&student],
    )
    .await?;
    Ok(())
}

async fn send(State(app): State<AppState>, request: Request) -> Result<Json<History>, Problem> {
    let auth = Auth::from_headers(&app, request.headers(), true)?;
    let input: SendMessage = json_body(request).await?;
    let id = uuid(input.id)?;
    let text = body(&input.body)?;
    let mut db = app.pool.get().await?;
    let tx = db.transaction().await?;
    let (student, grant) = family(&tx, &auth, input.student_id).await?;
    let thread:String=tx.query_one("INSERT INTO contact_threads(requester,student_id,guardian_revision)
        VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid)
        ON CONFLICT(requester,student_id,guardian_revision) DO UPDATE SET requester=excluded.requester
        RETURNING id::text",&[&auth.subject,&student,&grant]).await?.get(0);
    lock_grants(&tx, &student, &auth.subject, &auth.subject).await?;
    auth.check_session(&tx).await?;
    let scope = tx
        .query_opt(
            "SELECT course_id::text FROM contact_scope WHERE id=$1::text::uuid",
            &[&thread],
        )
        .await?
        .ok_or(Problem::Forbidden)?;
    let course: Option<String> = scope.get(0);
    let saved = tx
        .execute(
            "INSERT INTO contact_messages(id,thread_id,author,body,course_id)
       VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,$4,$5::text::uuid)
       ON CONFLICT(id) DO NOTHING",
            &[&id, &thread, &auth.subject, &text, &course],
        )
        .await?;
    if saved == 1 {
        notify(&tx, &thread, &id, false).await?;
    } else {
        tx.query_opt(
            "SELECT FROM contact_messages WHERE id=$1::text::uuid AND thread_id=$2::text::uuid
            AND author=$3::text::uuid AND body=$4 AND reply_to IS NULL",
            &[&id, &thread, &auth.subject, &text],
        )
        .await?
        .ok_or(Problem::Conflict)?;
    }
    let messages = messages(&tx, &thread, false).await?;
    tx.commit().await?;
    Ok(Json(History { messages }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

async fn staff(tx: &Transaction<'_>, auth: &Auth) -> Result<(), Problem> {
    if auth.authorize(tx).await?.is_student {
        return Err(Problem::Forbidden);
    }
    Ok(())
}

async fn queue(State(app): State<AppState>, request: Request) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, request.headers(), true)?;
    let _: Empty = json_body(request).await?;
    let mut db = app.pool.get().await?;
    let tx = snapshot(&mut db).await?;
    staff(&tx, &auth).await?;
    let rows = tx.query(r#"
        WITH inbox AS (
            SELECT r.id::text, r.student_name, r.guardian_revision IS NOT NULL AS guardian,
                r.course_name, r.group_name, r.teacher_name, m.body, m.sequence,
                to_char(m.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS updated,
                m.decision->>'by' AS replied_by
            FROM contact_reviewers r JOIN LATERAL (
                SELECT * FROM contact_current_messages WHERE thread_id=r.id ORDER BY sequence DESC LIMIT 1
            ) m ON true WHERE r.reviewer=$1::text::uuid
        )
        SELECT * FROM (
            SELECT * FROM inbox WHERE replied_by IS NULL
            UNION ALL
            (SELECT * FROM inbox WHERE replied_by IS NOT NULL ORDER BY sequence DESC LIMIT 30)
        ) items ORDER BY replied_by IS NOT NULL,
            CASE WHEN replied_by IS NULL THEN sequence ELSE -sequence END"#, &[&auth.subject]).await?;
    let reviews: Vec<Value> = rows.iter().map(|r| json!({
        "id":r.get::<_,&str>("id"),"studentName":r.get::<_,&str>("student_name"),
        "guardian":r.get::<_,bool>("guardian"),"courseName":r.get::<_,Option<&str>>("course_name"),
        "groupName":r.get::<_,Option<&str>>("group_name"),"teacherName":r.get::<_,Option<&str>>("teacher_name"),
        "updatedAt":r.get::<_,&str>("updated"),"latestMessage":r.get::<_,&str>("body"),
        "repliedBy":r.get::<_,Option<&str>>("replied_by")
    })).collect();
    tx.commit().await?;
    Ok(Json(json!({"reviews":reviews})))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Review {
    id: String,
    page: Option<i32>,
    date: Option<String>,
}
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    page: i32,
    date: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Action {
    page: i32,
    date: String,
    points: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Decision {
    id: String,
    operation_id: String,
    revision: String,
    body: String,
    preview: Option<Edit>,
    action: Option<Action>,
}

struct Context<'a> {
    student: &'a str,
    course: Option<&'a str>,
    reviewer: &'a str,
    guardian: bool,
    message_day: &'a str,
}

async fn assigned(tx: &Transaction<'_>, thread: &str, auth: &Auth) -> Result<Row, Problem> {
    staff(tx, auth).await?;
    tx.query_opt(
        "SELECT student_id::text,course_id::text,guardian_revision IS NOT NULL,
        student_name,course_name,assigned_teacher::text,reviewer_role,requester::text,group_name,teacher_name,reviewer_name
        FROM contact_reviewers WHERE id=$1::text::uuid AND reviewer=$2::text::uuid",
        &[&thread, &auth.subject],
    )
    .await?
    .ok_or(Problem::Forbidden)
}

struct Pending {
    last: String,
    day: String,
    incoming: Vec<String>,
    same_course: bool,
}

impl Pending {
    fn context<'a>(&'a self, row: &'a Row, auth: &'a Auth) -> Context<'a> {
        Context {
            student: row.get(0),
            course: if self.same_course { row.get(1) } else { None },
            guardian: row.get(2),
            reviewer: &auth.subject,
            message_day: &self.day,
        }
    }
}

async fn pending(tx: &Transaction<'_>, thread: &str, scope: &Row) -> Result<Pending, Problem> {
    let rows=tx.query("SELECT id::text,(created_at AT TIME ZONE 'Asia/Damascus')::date::text,body,course_id::text
        FROM contact_current_messages WHERE thread_id=$1::text::uuid AND sequence>coalesce((
            SELECT max(sequence) FROM contact_current_messages WHERE thread_id=$1::text::uuid AND reply_to IS NOT NULL
        ),0) ORDER BY sequence",&[&thread]).await?;
    let last = rows.last().ok_or(Problem::Conflict)?;
    Ok(Pending {
        last: last.get(0),
        day: last.get(1),
        incoming: rows.iter().map(|r| r.get(2)).collect(),
        same_course: rows
            .iter()
            .all(|r| r.get::<_, Option<&str>>(3) == scope.get::<_, Option<&str>>(1)),
    })
}

async fn suggestion(
    tx: &Transaction<'_>,
    ctx: &Context<'_>,
    scope: &Row,
    open: &Pending,
    edit: Option<&Edit>,
) -> Result<Value, Problem> {
    let mut preview = records::preview(
        tx,
        ctx,
        &open.incoming,
        edit.map(|e| (e.page, e.date.as_str())),
    )
    .await?;
    let material = json!([
        ctx.reviewer,
        ctx.student,
        scope.get::<_, Option<&str>>(1),
        scope.get::<_, &str>(3),
        scope.get::<_, Option<&str>>(4),
        scope.get::<_, Option<&str>>(5),
        scope.get::<_, &str>(6),
        scope.get::<_, Option<&str>>(8),
        scope.get::<_, Option<&str>>(9),
        open.last,
        open.incoming,
        edit,
        preview["action"],
        preview["canRecord"],
        preview["evidence"],
        preview["stamp"]
    ]);
    let revision = URL_SAFE_NO_PAD.encode(digest(&SHA256, material.to_string().as_bytes()));
    preview
        .as_object_mut()
        .ok_or(Problem::Unavailable)?
        .remove("stamp");
    preview["revision"] = json!(revision);
    Ok(preview)
}

async fn review(State(app): State<AppState>, request: Request) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, request.headers(), true)?;
    let input: Review = json_body(request).await?;
    let thread = uuid(input.id)?;
    let edit = match (input.page, input.date) {
        (None, None) => None,
        (Some(page), Some(date)) => Some(Edit { page, date }),
        _ => return Err(Problem::Invalid),
    };
    let mut db = app.pool.get().await?;
    let tx = snapshot(&mut db).await?;
    let scope = assigned(&tx, &thread, &auth).await?;
    let last = tx
        .query_opt(
            "SELECT decision FROM contact_current_messages
        WHERE thread_id=$1::text::uuid ORDER BY sequence DESC LIMIT 1",
            &[&thread],
        )
        .await?
        .ok_or(Problem::Forbidden)?;
    let mut result = if let Some(decision) = last.get::<_, Option<Value>>(0) {
        json!({"revision":"resolved","repliedBy":decision["by"],"action":decision["approved"]["action"],
            "draft":"","replyOnlyDraft":"","aiDraft":false,"canRecord":false,"evidence":[]})
    } else {
        let open = pending(&tx, &thread, &scope).await?;
        let ctx = open.context(&scope, &auth);
        let mut preview = suggestion(&tx, &ctx, &scope, &open, edit.as_ref()).await?;
        preview["repliedBy"] = Value::Null;
        preview
    };
    result["groupName"] = json!(scope.get::<_, Option<&str>>(8));
    result["teacherName"] = json!(scope.get::<_, Option<&str>>(9));
    result["studentName"] = json!(scope.get::<_, &str>(3));
    result["courseName"] = json!(scope.get::<_, Option<&str>>(4));
    result["guardian"] = json!(scope.get::<_, bool>(2));
    result["messages"] = json!(messages(&tx, &thread, true).await?);
    tx.commit().await?;
    Ok(Json(result))
}

async fn decide(State(app): State<AppState>, request: Request) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, request.headers(), true)?;
    let input: Decision = json_body(request).await?;
    let thread = uuid(input.id)?;
    let operation = uuid(input.operation_id)?;
    let text = body(&input.body)?;
    let mut db = app.pool.get().await?;
    let tx = db.transaction().await?;
    let initial = assigned(&tx, &thread, &auth).await?;
    tx.query_one(
        "SELECT FROM contact_threads WHERE id=$1::text::uuid FOR UPDATE",
        &[&thread],
    )
    .await?;
    lock_grants(&tx, initial.get(0), initial.get(7), &auth.subject).await?;
    let scope = assigned(&tx, &thread, &auth).await?;
    let receipt = json!({"revision":input.revision,"action":input.action,"preview":input.preview});
    if let Some(row)=tx.query_opt("SELECT thread_id=$2::text::uuid AND author=$3::text::uuid
             AND body=$4 AND decision->'approved'=$5 FROM contact_messages WHERE operation_id=$1::text::uuid",
            &[&operation,&thread,&auth.subject,&text,&receipt]).await? {
        return if row.get(0){Ok(Json(json!({"sent":true})))}else{Err(Problem::Conflict)};
    }
    let open = pending(&tx, &thread, &scope).await?;
    let ctx = open.context(&scope, &auth);
    let preview = suggestion(&tx, &ctx, &scope, &open, input.preview.as_ref()).await?;
    if preview["revision"] != input.revision {
        return Err(Problem::Conflict);
    }
    if input.action.is_none()
        && let (Some(page), Some(date)) = (
            preview["action"]["page"].as_i64(),
            preview["action"]["date"].as_str(),
        )
        && drafts::Kind::recorded_claim(text, page as i32, date)
    {
        return Err(Problem::Conflict);
    }
    if let Some(action) = input.action {
        let proposal = &preview["action"];
        if preview["canRecord"] != true
            || proposal["page"] != action.page
            || proposal["date"] != action.date
            || proposal["points"].as_f64() != Some(action.points)
        {
            return Err(Problem::Conflict);
        }
        records::record(&tx, &ctx, action.page, &action.date, &operation).await?;
    }
    let audit = json!({"approved":receipt,"proposal":preview,"by":scope.get::<_,&str>(10)});
    let id:String=tx.query_opt("INSERT INTO contact_messages(id,thread_id,author,body,course_id,reply_to,operation_id,decision)
        VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,$3,$4::text::uuid,$5::text::uuid,$6::text::uuid,$7)
        ON CONFLICT DO NOTHING RETURNING id::text",
        &[&thread,&auth.subject,&text,&scope.get::<_,Option<&str>>(1),&open.last,&operation,&audit]).await?.ok_or(Problem::Conflict)?.get(0);
    notify(&tx, &thread, &id, true).await?;
    tx.commit().await?;
    Ok(Json(json!({"sent":true})))
}
