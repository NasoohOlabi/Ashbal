use std::collections::{HashMap, HashSet};

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::{Row, Transaction};

use crate::{ledger, student_names::qualified_student_name, writes::Error};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExportRequest {
    student_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PrintedCard {
    student_id: String,
    revision: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PrintedRequest {
    cards: Vec<PrintedCard>,
}

async fn mark_printed(tx: &Transaction<'_>, input: Value) -> Result<Value, Error> {
    let PrintedRequest { cards } = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
    let mut ids = Vec::new();
    let mut revisions = Vec::new();
    for card in cards {
        let revision = card.revision.parse::<i64>().map_err(|_| Error::Invalid)?;
        if !ledger::valid_uuid(&card.student_id) || revision < 1 {
            return Err(Error::Invalid);
        }
        ids.push(card.student_id.to_ascii_lowercase());
        revisions.push(revision);
    }
    if ids.is_empty() || ids.iter().collect::<HashSet<_>>().len() != ids.len() {
        return Err(Error::Invalid);
    }
    // Serialize with flag edits. A rotated code or removed student invalidates the whole proof.
    crate::student_flags::lock_flag(tx, "card-printed").await?;
    let rows = tx
        .query(
            "SELECT s.id FROM students s
         JOIN unnest($1::text[], $2::bigint[]) AS batch(id, revision)
           ON s.id = batch.id::uuid AND s.qr_revision = batch.revision
         WHERE s.active AND s.qr_token IS NOT NULL ORDER BY s.id FOR SHARE OF s",
            &[&ids, &revisions],
        )
        .await?;
    if rows.len() != ids.len() {
        return Err(Error::Conflict);
    }
    let changed = tx
        .execute(
            "INSERT INTO student_flags (student_id, flag)
         SELECT id::uuid, 'card-printed' FROM unnest($1::text[]) AS id
         ON CONFLICT (flag, student_id) DO NOTHING",
            &[&ids],
        )
        .await?;
    Ok(json!({"changed": changed}))
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Language {
    En,
    Ar,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct StatusRequest {
    course_id: Option<String>,
    active_only: bool,
    missing_card_only: bool,
    min_present_days: u32,
    #[serde(rename = "language")]
    _language: Option<Language>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LookupRequest {
    qr_payload: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RotateRequest {
    student_id: String,
    revision: String,
    operation_id: String,
}

fn token() -> Result<String, Error> {
    let mut bytes = [0_u8; 16];
    SystemRandom::new().fill(&mut bytes).map_err(|_| {
        Error::Other(std::io::Error::other("Secure random generator unavailable").into())
    })?;
    Ok(format!("ABQ1.{}", URL_SAFE_NO_PAD.encode(bytes)))
}

const STATUS_FIELDS: &str = "
    s.id::text, s.name, s.first_name, s.last_name, s.active, s.qr_token IS NOT NULL AS has_qr_token,
    public.ashbal_student_name_qualifier(s.id, s.name, s.first_name, s.last_name, s.father_name, s.birth_year) AS qualifier,
    EXISTS (SELECT 1 FROM student_flags f WHERE f.student_id = s.id AND f.flag = 'card-printed') AS card_printed,
    s.active AND EXISTS (
        SELECT 1 FROM student_flags f JOIN students other ON other.id = f.student_id
        WHERE f.flag = 'card-printed' AND NOT other.active
          AND replace(public.ashbal_normalize_student_name(other.name), ' ', '') =
              replace(public.ashbal_normalize_student_name(s.name), ' ', '')
    ) AS inactive_twin_has_card
";

fn student_status(row: &Row) -> Value {
    json!({
        "studentId": row.get::<_, String>("id"),
        "displayName": qualified_student_name(row, row.get("name")),
        "active": row.get::<_, bool>("active"),
        "cardPrinted": row.get::<_, bool>("card_printed"),
        "hasQrToken": row.get::<_, bool>("has_qr_token"),
        "inactiveTwinHasCard": row.get::<_, bool>("inactive_twin_has_card")
    })
}

async fn status(tx: &Transaction<'_>, input: Value) -> Result<Value, Error> {
    let request: StatusRequest = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
    if let Some(course_id) = &request.course_id {
        if !ledger::valid_uuid(course_id) {
            return Err(Error::Invalid);
        }
        if tx
            .query_opt(
                "SELECT id FROM courses WHERE id = $1::text::uuid",
                &[course_id],
            )
            .await?
            .is_none()
        {
            return Err(Error::NotFound);
        }
    }
    // Use the effective scoped mark, including clears, and order by ledger sequence.
    let query = format!(
        r#"WITH roster AS MATERIALIZED (
            SELECT s.id FROM students s
            WHERE (NOT $2 OR s.active)
              AND (NOT $3 OR NOT EXISTS (
                SELECT 1 FROM student_flags f WHERE f.student_id = s.id AND f.flag = 'card-printed'
              ))
              AND ($1::text IS NULL OR EXISTS (
                SELECT 1 FROM course_enrollments ce WHERE ce.student_id = s.id AND ce.course_id = $1::text::uuid
              ))
        ), latest AS (
            SELECT DISTINCT ON (e.enrollment_id, e.payload->>'date')
                e.student_id, e.payload->>'status' AS status
            FROM roster
            JOIN course_enrollments ce ON ce.student_id = roster.id
            JOIN events e ON e.enrollment_id = ce.id AND e.student_id = roster.id
            WHERE ($1::text IS NULL OR ce.course_id = $1::text::uuid)
              AND e.payload->>'kind' = 'attendance'
              AND NOT EXISTS (
                SELECT 1 FROM events r WHERE r.student_id = e.student_id
                  AND r.payload->>'kind' = 'reversal'
                  AND r.payload->>'targetId' = e.id::text AND r.sequence > e.sequence
              )
            ORDER BY e.enrollment_id, e.payload->>'date', e.sequence DESC
        ), totals AS (
            SELECT student_id, count(*) AS present_days FROM latest
            WHERE status IN ('present', 'early', 'late') GROUP BY student_id
        )
        SELECT {STATUS_FIELDS}, COALESCE(t.present_days, 0) AS present_days
        FROM roster JOIN students s ON s.id = roster.id
        LEFT JOIN totals t ON t.student_id = s.id
        WHERE COALESCE(t.present_days, 0) >= $4
        ORDER BY s.name, s.id"#
    );
    let minimum = i64::from(request.min_present_days);
    let rows = tx
        .query(
            &query,
            &[
                &request.course_id,
                &request.active_only,
                &request.missing_card_only,
                &minimum,
            ],
        )
        .await?;
    let students: Vec<_> = rows
        .iter()
        .map(|row| {
            let mut student = student_status(row);
            student["presentDays"] = json!(row.get::<_, i64>("present_days"));
            student
        })
        .collect();
    Ok(json!({"students": students}))
}

async fn lookup(tx: &Transaction<'_>, input: Value) -> Result<Value, Error> {
    let request: LookupRequest = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
    let suffix = request
        .qr_payload
        .strip_prefix("ABQ1.")
        .ok_or(Error::Invalid)?;
    if suffix.len() != 22
        || !suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Err(Error::Invalid);
    }
    let row = tx
        .query_opt(
            &format!("SELECT {STATUS_FIELDS} FROM students s WHERE s.qr_token = $1"),
            &[&request.qr_payload],
        )
        .await?
        .ok_or(Error::NotFound)?;
    Ok(student_status(&row))
}

pub(crate) async fn apply(tx: &Transaction<'_>, path: &str, input: Value) -> Result<Value, Error> {
    match path {
        "/api/admin/qr-cards/status" => return status(tx, input).await,
        "/api/admin/qr-cards/printed" => return mark_printed(tx, input).await,
        "/api/admin/qr-cards/lookup" => return lookup(tx, input).await,
        _ => {}
    }
    if path.ends_with("/export") {
        let mut request: ExportRequest =
            serde_json::from_value(input).map_err(|_| Error::Invalid)?;
        for id in &mut request.student_ids {
            id.make_ascii_lowercase();
        }
        if request.student_ids.is_empty()
            || request.student_ids.len() > 250
            || request.student_ids.iter().any(|id| !ledger::valid_uuid(id))
            || request.student_ids.iter().collect::<HashSet<_>>().len() != request.student_ids.len()
        {
            return Err(Error::Invalid);
        }
        // Lock all selected rows in deterministic order before checking or issuing any code.
        let rows = tx
            .query(
                "SELECT id::text, name, first_name, last_name, active, qr_token, qr_revision,
                        public.ashbal_student_name_qualifier(id, name, first_name, last_name, father_name, birth_year) AS qualifier
                 FROM students WHERE id::text = ANY($1) ORDER BY id FOR UPDATE",
                &[&request.student_ids],
            )
            .await?;
        if rows.len() != request.student_ids.len() {
            return Err(Error::NotFound);
        }
        if rows.iter().any(|row| !row.get::<_, bool>("active")) {
            return Err(Error::Conflict);
        }
        let mut cards = HashMap::with_capacity(rows.len());
        for row in rows {
            let id: String = row.get("id");
            let existing: Option<String> = row.get("qr_token");
            let revision: i64 = row.get("qr_revision");
            let (qr, revision) = if let Some(qr) = existing {
                (qr, revision)
            } else {
                let qr = token()?;
                let revision = revision.checked_add(1).ok_or(Error::Conflict)?;
                tx.execute(
                    "UPDATE students SET qr_token=$2, qr_revision=$3 WHERE id=$1::text::uuid",
                    &[&id, &qr, &revision],
                )
                .await?;
                (qr, revision)
            };
            let name = qualified_student_name(&row, row.get("name"));
            let card = json!({"studentId":id,"name":name,"qr":qr,"revision":revision.to_string()});
            cards.insert(id, card);
        }
        let cards = request
            .student_ids
            .iter()
            .map(|id| &cards[id])
            .collect::<Vec<_>>();
        Ok(json!({"cards":cards}))
    } else {
        let request: RotateRequest = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
        let revision = request
            .revision
            .parse::<i64>()
            .map_err(|_| Error::Invalid)?;
        if !ledger::valid_uuid(&request.student_id)
            || !ledger::valid_uuid(&request.operation_id)
            || revision < 1
            || revision.to_string() != request.revision
        {
            return Err(Error::Invalid);
        }
        let row = tx.query_opt("SELECT name, active, qr_token, qr_revision, qr_rotation_id::text, qr_rotation_previous FROM students WHERE id=$1::text::uuid FOR UPDATE", &[&request.student_id]).await?.ok_or(Error::Conflict)?;
        if !row.get::<_, bool>("active") {
            return Err(Error::Conflict);
        }
        let current: i64 = row.get("qr_revision");
        let previous: Option<i64> = row.get("qr_rotation_previous");
        let operation: Option<String> = row.get("qr_rotation_id");
        let qr: Option<String> = row.get("qr_token");
        let (qr, new_revision) = if operation.as_deref() == Some(&request.operation_id) {
            if previous != Some(revision) {
                return Err(Error::Conflict);
            }
            (qr.ok_or(Error::Conflict)?, current)
        } else {
            if current != revision || qr.is_none() {
                return Err(Error::Conflict);
            }
            let qr = token()?;
            let next = current.checked_add(1).ok_or(Error::Conflict)?;
            tx.execute("UPDATE students SET qr_token=$2, qr_revision=$3, qr_rotation_id=$4::text::uuid, qr_rotation_previous=$5 WHERE id=$1::text::uuid", &[&request.student_id, &qr, &next, &request.operation_id, &revision]).await?;
            (qr, next)
        };
        Ok(
            json!({"studentId":request.student_id,"name":row.get::<_, String>("name"),"qr":qr,"revision":new_revision.to_string()}),
        )
    }
}
