use axum::{
    extract::{Request, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde_json::Value;

use crate::{ledger, oauth, oauth_client, oauth_grant};

#[cfg(test)]
mod tests;

pub(crate) async fn route(State(app): State<oauth::App>, request: Request) -> Response {
    match read(&app, request).await {
        Ok(roster) => oauth::json_response(StatusCode::OK, roster),
        Err(status) => ([(header::CACHE_CONTROL, "no-store")], status).into_response(),
    }
}

async fn read(app: &oauth::App, request: Request) -> Result<Value, StatusCode> {
    let token_hash = oauth::attendance_token_hash(request.headers())?;
    let params: Vec<_> =
        url::form_urlencoded::parse(request.uri().query().unwrap_or_default().as_bytes()).collect();
    let [(key, course_id)] = params.as_slice() else {
        return Err(StatusCode::BAD_REQUEST);
    };
    if key != "courseId" || !ledger::valid_uuid(course_id) {
        return Err(StatusCode::BAD_REQUEST);
    }
    let unavailable = StatusCode::SERVICE_UNAVAILABLE;
    let mut db = app.pool.get().await.map_err(|_| unavailable)?;
    let tx = db.transaction().await.map_err(|_| unavailable)?;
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

    // Match the desktop course picker, including automatic courses and retained enrollment history.
    let row = tx
        .query_opt(
            r#"SELECT jsonb_build_object('courseId', c.id, 'students', COALESCE((
                 SELECT jsonb_agg(jsonb_build_object(
                   'id', s.id, 'name', s.name, 'firstName', s.first_name, 'lastName', s.last_name,
                   'nameQualifier', public.ashbal_student_name_qualifier(
                     s.id, s.name, s.first_name, s.last_name, s.father_name, s.birth_year),
                   'enrolled', COALESCE(ce.active, false)
                 ) ORDER BY s.name, s.id)
                 FROM students s
                 LEFT JOIN course_enrollments ce ON ce.course_id=c.id AND ce.student_id=s.id
                 WHERE s.active AND ($1 OR s.teacher_id=$2::text::uuid)
               ), '[]'::jsonb))
               FROM courses c
               WHERE c.id=$3::text::uuid AND c.open AND ($1 OR EXISTS (
                 SELECT 1 FROM students s WHERE s.teacher_id=$2::text::uuid AND s.active AND
                   (NOT c.requires_enrollment OR EXISTS (
                     SELECT 1 FROM course_enrollments ce WHERE ce.course_id=c.id AND ce.student_id=s.id
                   ))
               ))"#,
            &[&grant.is_admin(), &grant.id(), &course_id.as_ref()],
        )
        .await
        .map_err(|_| unavailable)?
        .ok_or(StatusCode::NOT_FOUND)?;
    tx.commit().await.map_err(|_| unavailable)?;
    Ok(row.get(0))
}
