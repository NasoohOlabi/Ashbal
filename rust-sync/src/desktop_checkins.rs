use axum::{
    body::to_bytes,
    extract::{Request, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::json;
use tokio_postgres::Transaction;

use crate::{
    access::Grant, automatic_enrollment, ledger, ledger_writes, oauth, oauth_client, oauth_grant,
    writes::Error,
};

pub(crate) mod roster;

#[cfg(test)]
mod tests;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Resolve {
    course_id: String,
    name: String,
}

impl Resolve {
    fn parse(body: &[u8]) -> Result<Self, StatusCode> {
        let invalid = StatusCode::BAD_REQUEST;
        let mut input: Self = serde_json::from_slice(body).map_err(|_| invalid)?;
        if !ledger::valid_uuid(&input.course_id)
            || input.name.chars().count() > 256
            || input
                .name
                .chars()
                .any(|c| c.is_control() && !c.is_whitespace())
        {
            return Err(invalid);
        }
        let parts: Vec<_> = input.name.split_whitespace().collect();
        if parts.len() < 2 {
            return Err(invalid);
        }
        input.name = parts.join(" ");
        Ok(input)
    }
}

pub(crate) async fn resolve_route(State(app): State<oauth::App>, request: Request) -> Response {
    match resolve(&app, request).await {
        Ok(student_id) => oauth::json_response(StatusCode::OK, json!({"studentId": student_id})),
        Err(status) => ([(header::CACHE_CONTROL, "no-store")], status).into_response(),
    }
}

async fn resolve(app: &oauth::App, request: Request) -> Result<Option<String>, StatusCode> {
    let token_hash = oauth::attendance_token_hash(request.headers())?;
    if request.uri().query().is_some() {
        return Err(StatusCode::BAD_REQUEST);
    }
    let bytes = to_bytes(request.into_body(), 2048)
        .await
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    let input = Resolve::parse(&bytes)?;
    let unavailable = StatusCode::SERVICE_UNAVAILABLE;
    let mut db = app.pool.get().await.map_err(|_| unavailable)?;
    let tx = db
        .build_transaction()
        .isolation_level(tokio_postgres::IsolationLevel::RepeatableRead)
        .start()
        .await
        .map_err(|_| unavailable)?;
    let (_, grant) = oauth::attendance_grant(
        app,
        &tx,
        &token_hash,
        &[oauth_client::ATTENDANCE_CHECKIN_PROFILE_SCOPES],
    )
    .await?;
    if !oauth_grant::can_sync_attendance(&grant) {
        return Err(StatusCode::FORBIDDEN);
    }
    // Match Rust's Unicode whitespace set, with byte-exact comparison independent of DB collation.
    // Check the whole register for ambiguity before looking at eligibility.
    let matches = tx
        .query(
            r#"SELECT id::text FROM students
               WHERE btrim(regexp_replace(name COLLATE "C",
                   U&'[\0009-\000D\0020\0085\00A0\1680\2000-\200A\2028\2029\202F\205F\3000]+',
                   ' ', 'g')) COLLATE "C" = $1
               LIMIT 2"#,
            &[&input.name],
        )
        .await
        .map_err(|_| unavailable)?;
    let student_id = match matches.as_slice() {
        [row] => {
            let id: String = row.get(0);
            match eligible_enrollment(&tx, &grant, &input.course_id, &id).await {
                Ok(_) => Some(id),
                Err(Error::Forbidden) => None,
                Err(_) => return Err(unavailable),
            }
        }
        _ => None,
    };
    tx.commit().await.map_err(|_| unavailable)?;
    Ok(student_id)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Checkin {
    id: String,
    course_id: String,
    student_id: String,
    date: String,
    at: String,
    undo_of: Option<String>,
}

impl Checkin {
    fn parse(body: &[u8]) -> Result<Self, StatusCode> {
        let invalid = StatusCode::BAD_REQUEST;
        let mut input: Self = serde_json::from_slice(body).map_err(|_| invalid)?;
        input.id.make_ascii_lowercase();
        input.course_id.make_ascii_lowercase();
        input.student_id.make_ascii_lowercase();
        if let Some(target) = &mut input.undo_of {
            target.make_ascii_lowercase();
            if target == &input.id || !ledger::valid_uuid(target) {
                return Err(invalid);
            }
        }
        if ![&input.id, &input.course_id, &input.student_id]
            .into_iter()
            .all(|id| ledger::valid_uuid(id))
            || !ledger::date(&input.date)
            || input.at.len() > 24
            || input.at.starts_with("0000-")
            || !ledger::iso_datetime(&input.at)
        {
            return Err(invalid);
        }
        Ok(input)
    }

    fn fingerprint(&self) -> String {
        oauth::hash(
            json!([
                self.course_id,
                self.student_id,
                self.date,
                self.at,
                self.undo_of
            ])
            .to_string()
            .as_bytes(),
        )
    }
}

pub(crate) async fn route(State(app): State<oauth::App>, request: Request) -> Response {
    match handle(&app, request).await {
        Ok(applied) => oauth::json_response(
            StatusCode::OK,
            json!({"status": if applied { "synced" } else { "unchanged" }}),
        ),
        Err(status) => ([(header::CACHE_CONTROL, "no-store")], status).into_response(),
    }
}

async fn handle(app: &oauth::App, request: Request) -> Result<bool, StatusCode> {
    let token_hash = oauth::attendance_token_hash(request.headers())?;
    let bytes = to_bytes(request.into_body(), 2048)
        .await
        .map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)?;
    let input = Checkin::parse(&bytes)?;
    let unavailable = StatusCode::SERVICE_UNAVAILABLE;
    let mut db = app.pool.get().await.map_err(|_| unavailable)?;
    let tx = db.transaction().await.map_err(|_| unavailable)?;
    let (subject, grant) = oauth::attendance_grant(
        app,
        &tx,
        &token_hash,
        &[
            oauth_client::ATTENDANCE_CHECKIN_SCOPES,
            oauth_client::ATTENDANCE_CHECKIN_PROFILE_SCOPES,
        ],
    )
    .await?;
    if !oauth_grant::can_sync_attendance(&grant) {
        return Err(StatusCode::FORBIDDEN);
    }
    let applied = save(&tx, &subject, &grant, &input)
        .await
        .map_err(|error| match error {
            Error::Invalid => StatusCode::BAD_REQUEST,
            Error::Conflict => StatusCode::CONFLICT,
            Error::Forbidden => StatusCode::UNPROCESSABLE_ENTITY,
            _ => unavailable,
        })?;
    tx.commit().await.map_err(|_| unavailable)?;
    Ok(applied)
}

async fn save(
    tx: &Transaction<'_>,
    subject: &str,
    grant: &Grant,
    input: &Checkin,
) -> Result<bool, Error> {
    if !tx
        .query_one(
            "SELECT to_char($1::text::timestamptz AT TIME ZONE 'Asia/Damascus', 'YYYY-MM-DD') = $2
           AND $1::text::timestamptz <= statement_timestamp() + interval '5 minutes'",
            &[&input.at, &input.date],
        )
        .await?
        .get::<_, bool>(0)
    {
        return Err(Error::Invalid);
    }
    ledger_writes::lock_event_ids(tx, &[&input.id]).await?;
    ledger_writes::lock_students(tx, &[&input.student_id]).await?;

    let fingerprint = input.fingerprint();
    if let Some(receipt) = tx.query_opt(
        "SELECT auth_user_id::text, request_hash, applied FROM desktop_checkin_receipts WHERE id=$1::text::uuid",
        &[&input.id],
    ).await? {
        if receipt.get::<_, &str>(0) != subject || receipt.get::<_, &str>(1) != fingerprint {
            return Err(Error::Conflict);
        }
        return Ok(receipt.get(2));
    }
    if tx
        .query_opt("SELECT 1 FROM events WHERE id=$1::text::uuid", &[&input.id])
        .await?
        .is_some()
    {
        return Err(Error::Conflict);
    }

    let enrollment = eligible_enrollment(tx, grant, &input.course_id, &input.student_id).await?;
    let mark = json!({"kind":"attendance", "studentId":input.student_id, "enrollmentId":enrollment,
        "date":input.date, "status":"present"});
    let current = ledger_writes::sync_version(tx, &mark).await?;
    let payload = if let Some(target) = &input.undo_of {
        let created_here = current["eventId"] == *target && tx.query_opt(
            "SELECT 1 FROM desktop_checkin_receipts WHERE id=$1::text::uuid AND auth_user_id=$2::text::uuid AND applied",
            &[target, &subject],
        ).await?.is_some();
        created_here.then(
            || json!({"kind":"reversal", "targetId":target, "reason":"Desktop attendance undo"}),
        )
    } else if current["status"].is_null() && !newer_attendance(tx, input, &enrollment).await? {
        automatic_enrollment::materialize(tx, &input.student_id, &enrollment).await?;
        Some(mark.clone())
    } else {
        None
    };

    let applied = payload.is_some();
    if let Some(payload) = payload {
        let event = json!({"id":input.id, "clientTime":input.at, "payload":payload});
        ledger_writes::insert(tx, grant, &event, &mark, false, Some(&input.at)).await?;
    }
    // Record no-op decisions too so retries cannot apply a mark after the session changes.
    tx.execute(
        "INSERT INTO desktop_checkin_receipts (id, auth_user_id, request_hash, applied) VALUES ($1::text::uuid,$2::text::uuid,$3,$4)",
        &[&input.id, &subject, &fingerprint, &applied],
    ).await?;
    Ok(applied)
}

async fn eligible_enrollment(
    tx: &Transaction<'_>,
    grant: &Grant,
    course_id: &str,
    student_id: &str,
) -> Result<String, Error> {
    if tx.query_opt(
        "SELECT id FROM students WHERE id=$1::text::uuid AND active AND ($2 OR teacher_id=$3::text::uuid) FOR SHARE",
        &[&student_id, &grant.all_students(), &grant.id()],
    ).await?.is_none() {
        return Err(Error::Forbidden);
    }
    let membership = tx.query_opt(
        "SELECT id::text, active FROM course_enrollments WHERE course_id=$1::text::uuid AND student_id=$2::text::uuid FOR SHARE",
        &[&course_id, &student_id],
    ).await?;
    let course = tx.query_opt(
        "SELECT requires_enrollment, ashbal_provisional_enrollment(id,$2::text::uuid)::text FROM courses WHERE id=$1::text::uuid AND open FOR SHARE",
        &[&course_id, &student_id],
    ).await?.ok_or(Error::Forbidden)?;
    match membership {
        Some(row) if row.get::<_, bool>(1) => Ok(row.get(0)),
        None if !course.get::<_, bool>(0) => Ok(course.get(1)),
        _ => Err(Error::Forbidden),
    }
}

async fn newer_attendance(
    tx: &Transaction<'_>,
    input: &Checkin,
    enrollment: &str,
) -> Result<bool, Error> {
    // Even an unmarked row can have a newer explicit clear or correction.
    Ok(tx.query_one(
        "WITH attendance AS (
           SELECT id, edit_time, received_at FROM events
           WHERE student_id=$1::text::uuid AND enrollment_id=$2::text::uuid
             AND payload->>'kind'='attendance' AND payload->>'date'=$3
         )
         SELECT EXISTS (SELECT 1 FROM attendance WHERE COALESCE(edit_time,received_at) >= $4::text::timestamptz)
             OR EXISTS (SELECT 1 FROM events e JOIN attendance a ON e.payload->>'targetId'=a.id::text
                        WHERE e.student_id=$1::text::uuid AND e.payload->>'kind'='reversal'
                          AND COALESCE(e.edit_time,e.received_at) >= $4::text::timestamptz)",
        &[&input.student_id, &enrollment, &input.date, &input.at],
    ).await?.get(0))
}
