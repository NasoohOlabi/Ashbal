use crate::access::Grant;
use crate::ledger::{InvalidData, VISIBLE_LEDGER_EVENT, date, decode_event, valid_uuid};
use crate::public_attendance::effective_attendance_ctes;
use futures_util::TryStreamExt;
use serde_json::Value;
use std::collections::BTreeMap;
use tokio_postgres::Transaction;

type Error = Box<dyn std::error::Error + Send + Sync>;

/// Dates established by classmates, keyed only by the student's saved eligible enrollments.
pub(crate) async fn peer_session_dates(
    tx: &Transaction<'_>,
    student_id: &str,
) -> Result<BTreeMap<String, Vec<String>>, tokio_postgres::Error> {
    let ctes = effective_attendance_ctes(
        "SELECT ce.id AS enrollment_id, ce.course_id AS id FROM course_enrollments ce
         JOIN students s ON s.id=ce.student_id
         WHERE ce.student_id=$1::text::uuid AND ce.active AND s.active AND s.deleted_at IS NULL",
        "s.id <> $1::text::uuid",
    );
    let sql = format!(
        "{ctes}
         SELECT DISTINCT own.enrollment_id::text, latest.day
         FROM latest
         JOIN course_enrollments ce ON ce.id=latest.enrollment_id
         JOIN course own ON own.id=ce.course_id
         WHERE latest.status IN ('present','absent','excused','early','late')
         ORDER BY 1, 2"
    );
    let mut dates: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for row in tx.query(&sql, &[&student_id]).await? {
        let day: Option<String> = row.try_get(1)?;
        if let Some(day) = day.filter(|value| date(value)) {
            dates.entry(row.try_get(0)?).or_default().push(day);
        }
    }
    Ok(dates)
}

/// Dates established outside an assigned roster, with no peer identifiers or marks.
pub(crate) async fn outside_roster_course_dates(
    tx: &Transaction<'_>,
    grant: &Grant,
) -> Result<BTreeMap<String, Vec<String>>, tokio_postgres::Error> {
    let ctes = effective_attendance_ctes(
        "SELECT DISTINCT ce.course_id AS id FROM course_enrollments ce
         JOIN students s ON s.id=ce.student_id
         WHERE s.teacher_id=$1::text::uuid AND s.active AND s.deleted_at IS NULL AND ce.active",
        "(s.teacher_id IS DISTINCT FROM $1::text::uuid OR NOT s.active)",
    );
    let sql = format!(
        "{ctes} SELECT DISTINCT ce.course_id::text, latest.day
         FROM latest JOIN course_enrollments ce ON ce.id=latest.enrollment_id
         WHERE latest.status IN ('present','absent','excused','early','late')
         ORDER BY 1, 2"
    );
    let mut dates: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for row in tx.query(&sql, &[&grant.id()]).await? {
        let day: Option<String> = row.try_get(1)?;
        if let Some(day) = day.filter(|value| date(value)) {
            dates.entry(row.try_get(0)?).or_default().push(day);
        }
    }
    Ok(dates)
}

/// Complete visible ledger for one student; roster and assignments come from the snapshot.
pub(crate) async fn events(
    tx: &Transaction<'_>,
    grant: &Grant,
    student_id: &str,
) -> Result<Vec<Value>, Error> {
    if grant.is_student() || !grant.can_read() || !valid_uuid(student_id) {
        return Err(InvalidData.into());
    }
    let scope = if grant.all_students() {
        "true"
    } else {
        "s.active AND s.teacher_id = $2::text::uuid"
    };
    let sql = format!(
        r#"SELECT e.id::text AS id, e.actor::text AS actor,
        to_char(e.client_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS client_time,
        to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at,
        wartaq_event_payload(e.payload, e.payload_packed, e.student_id, e.enrollment_id) AS payload
        FROM events e JOIN students s ON s.id=e.student_id
        WHERE e.student_id=$1::text::uuid AND $2::text IS NOT NULL AND {scope}
          AND {VISIBLE_LEDGER_EVENT}
        ORDER BY e.sequence"#
    );
    let statement = tx.prepare(&sql).await?;
    let teacher_id = grant.id();
    let rows = tx.query_raw(&statement, [student_id, teacher_id]).await?;
    futures_util::pin_mut!(rows);
    let mut events = Vec::new();
    while let Some(row) = rows.try_next().await? {
        events.push(decode_event(&row)?);
    }
    Ok(events)
}
