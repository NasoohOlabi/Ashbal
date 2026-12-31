use crate::{ledger::valid_uuid, writes::Error};
use sanad_core::{
    sync,
    wire::{bounded, encoded_scalar, js_trim},
};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

#[cfg(test)]
mod course_points_tests;

fn id(body: &Value) -> Result<&str, Error> {
    body.get("id")
        .and_then(Value::as_str)
        .filter(|v| valid_uuid(v))
        .ok_or(Error::Invalid)
}
fn strict(body: &Value, keys: &[&str]) -> Result<(), Error> {
    let object = body.as_object().ok_or(Error::Invalid)?;
    if object.keys().any(|key| !keys.contains(&key.as_str())) {
        return Err(Error::Invalid);
    }
    Ok(())
}
fn percentage(body: &Value, key: &str) -> Result<f64, Error> {
    body.get(key)
        .and_then(Value::as_f64)
        .filter(|n| (0.0..=100.0).contains(n))
        .ok_or(Error::Invalid)
}
fn grade(body: &Value, key: &str) -> Result<Option<String>, Error> {
    match body.get(key) {
        Some(Value::Null) => Ok(None),
        Some(value) => {
            percentage(body, key)?;
            encoded_scalar(value).map(Some).ok_or(Error::Invalid)
        }
        None => Err(Error::Invalid),
    }
}

// Preserve the raw key and seed used by existing catalog writers.
pub(crate) async fn lock_catalog_key(tx: &Transaction<'_>, key: &str) -> Result<(), Error> {
    Ok(sync::lock_ordered_keys(tx, &[key.to_owned()], 0).await?)
}

pub(crate) async fn lock_enrollment(
    tx: &Transaction<'_>,
    id: &str,
    student: &str,
    course: &str,
    teacher: Option<&str>,
) -> Result<(), Error> {
    lock_catalog_key(tx, course).await?;
    tx.query_opt(
        "SELECT id FROM students WHERE id = $1::text::uuid FOR UPDATE",
        &[&student],
    )
    .await?
    .ok_or(Error::Invalid)?;
    if tx
        .query_opt(
            "SELECT id FROM courses WHERE id = $1::text::uuid FOR SHARE",
            &[&course],
        )
        .await?
        .is_none()
    {
        return Err(Error::Invalid);
    }
    let rows = tx.query("SELECT id::text, student_id::text, course_id::text FROM course_enrollments WHERE id = $1::text::uuid OR (student_id = $2::text::uuid AND course_id = $3::text::uuid) FOR UPDATE", &[&id, &student, &course]).await?;
    if rows.iter().any(|row| {
        row.get::<_, String>(0) != id
            || row.get::<_, String>(1) != student
            || row.get::<_, String>(2) != course
    }) {
        return Err(Error::Conflict);
    }
    if let Some(teacher) = teacher
        && tx
            .query_opt(
                "SELECT id FROM teachers WHERE id = $1::text::uuid FOR SHARE",
                &[&teacher],
            )
            .await?
            .is_none()
    {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub(crate) async fn apply(
    tx: &Transaction<'_>,
    path: &str,
    _subject: &str,
    body: Value,
) -> Result<Value, Error> {
    if path == "/api/admin/courses/default" {
        return set_global_default(tx, &body).await;
    }
    let id = if path == "/api/admin/enrollments/assignment"
        && body.get("kind").and_then(Value::as_str) == Some("group")
    {
        ""
    } else {
        id(&body)?
    };
    match path {
        "/api/admin/courses" => {
            let name = body
                .get("name")
                .and_then(Value::as_str)
                .map(js_trim)
                .filter(|s| bounded(s, 1, 200))
                .ok_or(Error::Invalid)?;
            let requires_enrollment = match body.get("requiresEnrollment") {
                Some(value) => Some(value.as_bool().ok_or(Error::Invalid)?),
                None => None,
            };
            let points_enabled = match body.get("pointsEnabled") {
                Some(value) => Some(value.as_bool().ok_or(Error::Invalid)?),
                None => None,
            };
            let visible_to_parents = match body.get("visibleToParents") {
                Some(value) => Some(value.as_bool().ok_or(Error::Invalid)?),
                None => None,
            };
            tx.execute(
                "INSERT INTO courses (id, name, requires_enrollment, points_enabled, visible_to_parents)
                 VALUES ($1::text::uuid, $2, COALESCE($3, true), COALESCE($4, true), COALESCE($5, true))
                 ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name,
                     requires_enrollment = COALESCE($3, courses.requires_enrollment),
                     points_enabled = COALESCE($4, courses.points_enabled),
                     visible_to_parents = COALESCE($5, courses.visible_to_parents)",
                &[&id, &name, &requires_enrollment, &points_enabled, &visible_to_parents],
            )
            .await?;
        }
        "/api/admin/courses/settings" => {
            strict(
                &body,
                &[
                    "id",
                    "attendanceMinimum",
                    "practicalMinimum",
                    "theoryMinimum",
                ],
            )?;
            let attendance = percentage(&body, "attendanceMinimum")?;
            let practical = percentage(&body, "practicalMinimum")?;
            let theory = percentage(&body, "theoryMinimum")?;
            if tx.execute("UPDATE courses SET attendance_minimum = $2::float8, practical_minimum = $3::float8, theory_minimum = $4::float8 WHERE id = $1::text::uuid", &[&id, &attendance, &practical, &theory]).await? == 0 { return Err(Error::Invalid) }
        }
        "/api/admin/enrollments/handbook" => {
            strict(&body, &["id", "handbookReceived"])?;
            let received = body
                .get("handbookReceived")
                .and_then(Value::as_bool)
                .ok_or(Error::Invalid)?;
            if tx.execute("UPDATE course_enrollments SET handbook_received = $2 WHERE id = $1::text::uuid", &[&id, &received]).await? == 0 { return Err(Error::Invalid) }
        }
        "/api/admin/enrollments/materials" => {
            strict(&body, &["id", "item", "received", "studentId"])?;
            let received = body
                .get("received")
                .and_then(Value::as_bool)
                .ok_or(Error::Invalid)?;
            let (select, update) = match body.get("item").and_then(Value::as_str) {
                Some("folder") => (
                    "SELECT folder_received_on IS NOT NULL, COALESCE(edit_id::text=current_setting('wartaq.edit_id',true) AND edit_xid<>txid_current(),false) FROM course_enrollments WHERE id = $1::text::uuid FOR UPDATE",
                    "UPDATE course_enrollments SET folder_received_on = CASE WHEN $2 THEN COALESCE(NULLIF(current_setting('ashbal.received_on',true),'')::date,(clock_timestamp() AT TIME ZONE 'Asia/Damascus')::date) ELSE NULL END WHERE id = $1::text::uuid",
                ),
                Some("quranJuz") => (
                    "SELECT quran_juz_received_on IS NOT NULL, COALESCE(edit_id::text=current_setting('wartaq.edit_id',true) AND edit_xid<>txid_current(),false) FROM course_enrollments WHERE id = $1::text::uuid FOR UPDATE",
                    "UPDATE course_enrollments SET quran_juz_received_on = CASE WHEN $2 THEN COALESCE(NULLIF(current_setting('ashbal.received_on',true),'')::date,(clock_timestamp() AT TIME ZONE 'Asia/Damascus')::date) ELSE NULL END WHERE id = $1::text::uuid",
                ),
                _ => return Err(Error::Invalid),
            };
            let mut row = tx.query_opt(select, &[&id]).await?;
            if row.is_none() && received {
                let student = body
                    .get("studentId")
                    .and_then(Value::as_str)
                    .filter(|value| valid_uuid(value))
                    .ok_or(Error::Invalid)?;
                if tx
                    .query_opt(
                        "SELECT id FROM students WHERE id=$1::text::uuid AND active FOR SHARE",
                        &[&student],
                    )
                    .await?
                    .is_none()
                {
                    return Err(Error::Invalid);
                }
                crate::automatic_enrollment::materialize(tx, student, id).await?;
                row = tx.query_opt(select, &[&id]).await?;
            }
            let row = row.ok_or(Error::Invalid)?;
            if row.get::<_, bool>(0) != received {
                if row.get::<_, bool>(1) {
                    return Err(Error::Conflict);
                }
                tx.execute(update, &[&id, &received]).await?;
            }
        }
        "/api/admin/enrollments/grades" => {
            strict(&body, &["id", "practical", "theory", "notes"])?;
            let practical = grade(&body, "practical")?;
            let theory = grade(&body, "theory")?;
            let notes = match body.get("notes") {
                None => None,
                Some(Value::String(s)) => Some(s.as_str()),
                _ => return Err(Error::Invalid),
            };
            if tx.execute("UPDATE course_enrollments SET practical = $2::text::numeric, theory = $3::text::numeric, notes = COALESCE($4, notes) WHERE id = $1::text::uuid", &[&id, &practical, &theory, &notes]).await? == 0 { return Err(Error::Invalid) }
        }
        "/api/admin/enrollments/membership" | "/api/admin/enrollments/save" => {
            strict(
                &body,
                &[
                    "id",
                    "courseId",
                    "studentId",
                    "teacherId",
                    "level",
                    "active",
                ],
            )?;
            let uuid = |key: &str| {
                body.get(key)
                    .and_then(Value::as_str)
                    .filter(|v| valid_uuid(v))
                    .ok_or(Error::Invalid)
            };
            let course = uuid("courseId")?;
            let student = uuid("studentId")?;
            let active = body
                .get("active")
                .and_then(Value::as_bool)
                .ok_or(Error::Invalid)?;
            let teacher = match body.get("teacherId") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) if valid_uuid(value) => Some(value.as_str()),
                _ => return Err(Error::Invalid),
            };
            let explicit_level = body
                .get("level")
                .map(|level| {
                    level
                        .as_str()
                        .map(js_trim)
                        .filter(|level| bounded(level, 0, 200))
                        .ok_or(Error::Invalid)
                })
                .transpose()?;
            let explicit_level = explicit_level.filter(|_| path == "/api/admin/enrollments/save");
            lock_enrollment(tx, id, student, course, teacher).await?;
            let level = explicit_level.unwrap_or_default();
            let teacher_present = body.get("teacherId").is_some();
            tx.execute("INSERT INTO course_enrollments (id, course_id, student_id, level, active, teacher_id) VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, $4, $5, $6::text::uuid) ON CONFLICT (course_id, student_id) DO UPDATE SET active = EXCLUDED.active, teacher_id = CASE WHEN $7 THEN EXCLUDED.teacher_id ELSE course_enrollments.teacher_id END, level = COALESCE($8, course_enrollments.level)", &[&id, &course, &student, &level, &active, &teacher, &teacher_present, &explicit_level]).await?;
        }
        "/api/admin/enrollments/assignment" => {
            let kind = body
                .get("kind")
                .and_then(Value::as_str)
                .ok_or(Error::Invalid)?;
            let bulk = match kind {
                "edit" => {
                    strict(
                        &body,
                        &["kind", "courseId", "id", "teacherId", "level", "active"],
                    )?;
                    false
                }
                "group" => {
                    strict(&body, &["kind", "courseId", "ids", "teacherId", "level"])?;
                    true
                }
                _ => return Err(Error::Invalid),
            };
            let course = body
                .get("courseId")
                .and_then(Value::as_str)
                .filter(|v| valid_uuid(v))
                .ok_or(Error::Invalid)?;
            let ids: Vec<&str> = if bulk {
                let values = body
                    .get("ids")
                    .and_then(Value::as_array)
                    .filter(|a| !a.is_empty())
                    .ok_or(Error::Invalid)?;
                values
                    .iter()
                    .map(|v| v.as_str().filter(|s| valid_uuid(s)).ok_or(Error::Invalid))
                    .collect::<Result<_, _>>()?
            } else {
                vec![id]
            };
            let teacher = match body.get("teacherId") {
                None | Some(Value::Null) => None,
                Some(Value::String(value)) if valid_uuid(value) => Some(value.as_str()),
                _ => return Err(Error::Invalid),
            };
            let active = match body.get("active") {
                None => None,
                Some(Value::Bool(value)) => Some(*value),
                _ => return Err(Error::Invalid),
            };
            if let Some(level) = body.get("level") {
                let level = level.as_str().ok_or(Error::Invalid)?;
                if !bounded(js_trim(level), 0, 200) {
                    return Err(Error::Invalid);
                }
            }
            let teacher_present = body.get("teacherId").is_some();
            if !teacher_present && body.get("level").is_none() && active.is_none() {
                return Err(Error::Invalid);
            }
            lock_catalog_key(tx, course).await?;
            if let Some(teacher) = teacher
                && tx
                    .query_opt(
                        "SELECT id FROM teachers WHERE id = $1::text::uuid FOR SHARE",
                        &[&teacher],
                    )
                    .await?
                    .is_none()
            {
                return Err(Error::Invalid);
            }
            let count = tx.execute("UPDATE course_enrollments SET teacher_id = CASE WHEN $3 THEN $4::text::uuid ELSE teacher_id END, active = COALESCE($5, active) WHERE course_id = $1::text::uuid AND id = ANY(SELECT unnest($2::text[])::uuid) AND (NOT $6::boolean OR active)", &[&course, &ids, &teacher_present, &teacher, &active, &bulk]).await?;
            if count != ids.len() as u64 {
                return Err(Error::Conflict);
            }
        }
        _ => return Err(Error::NotFound),
    }
    Ok(json!({"saved": true}))
}

async fn set_global_default(tx: &Transaction<'_>, body: &Value) -> Result<Value, Error> {
    strict(body, &["courseId"])?;
    let course_id = match body.get("courseId") {
        Some(Value::Null) => None,
        Some(Value::String(value)) if valid_uuid(value) => Some(value.as_str()),
        _ => return Err(Error::Invalid),
    };
    lock_catalog_key(tx, "ashbal-global-default-course").await?;
    let rows = tx
        .query(
            "SELECT open, global_default, id IS NOT DISTINCT FROM $1::text::uuid AS chosen FROM courses WHERE global_default OR id = $1::text::uuid ORDER BY btrim(name) COLLATE \"en-US-x-icu\", id FOR NO KEY UPDATE",
            &[&course_id],
        )
        .await?;
    if course_id.is_some() {
        let target = rows
            .iter()
            .find(|row| row.get::<_, bool>("chosen"))
            .ok_or(Error::Invalid)?;
        if !target.get::<_, bool>("open") {
            return Err(Error::Invalid);
        }
        if target.get::<_, bool>("global_default") {
            return Ok(json!({ "courseId": course_id }));
        }
    }
    if rows.iter().any(|row| row.get::<_, bool>("global_default")) {
        tx.execute(
            "UPDATE courses SET global_default = false WHERE global_default",
            &[],
        )
        .await?;
    }
    if let Some(id) = course_id {
        tx.execute(
            "UPDATE courses SET global_default = true WHERE id = $1::text::uuid",
            &[&id],
        )
        .await?;
    }
    Ok(json!({ "courseId": course_id }))
}
