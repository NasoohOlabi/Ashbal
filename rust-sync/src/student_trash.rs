use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::{Transaction, error::SqlState};

use crate::{ledger::valid_uuid, roster_admin::lock_student_id, writes::Error};

#[cfg(test)]
mod tests;

pub(crate) const PATH: &str = "/api/admin/students/trash";

const DELETED_AT: &str =
    "to_char(s.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')";
const CAN_PURGE: &str = "NOT EXISTS (SELECT 1 FROM events e WHERE e.student_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM events e WHERE NOT e.payload_packed
        AND lower(e.payload ->> 'studentId') <> e.student_id::text
        AND lower(e.payload ->> 'studentId') = s.id::text)
    AND NOT EXISTS (SELECT 1 FROM course_enrollments e WHERE e.student_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM app_accounts a WHERE a.student_id = s.id
        AND NOT ashbal_unused_roster_student(a))
    AND NOT EXISTS (SELECT 1 FROM qr_station_activity q WHERE q.student_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM student_flags f WHERE f.student_id = s.id)";

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Change {
    Delete {
        student_id: String,
        name: String,
    },
    Restore {
        student_id: String,
        deleted_at: String,
    },
    Purge {
        student_id: String,
        deleted_at: String,
        name: String,
    },
}

async fn fingerprint_check(tx: &Transaction<'_>) -> Result<&'static str, Error> {
    let exists: bool = tx
        .query_one(
            "SELECT to_regclass('public.fingerprint_templates') IS NOT NULL",
            &[],
        )
        .await?
        .get(0);
    Ok(if exists {
        "AND NOT EXISTS (SELECT 1 FROM public.fingerprint_templates f WHERE f.student_id = s.id)"
    } else {
        ""
    })
}

pub(crate) async fn list(tx: &Transaction<'_>) -> Result<Value, Error> {
    let fingerprint = fingerprint_check(tx).await?;
    let rows = tx
        .query(
            &format!(
                "SELECT s.id::text, s.name, {DELETED_AT}, {CAN_PURGE} {fingerprint}
                FROM students s WHERE s.deleted_at IS NOT NULL ORDER BY s.deleted_at DESC, s.id"
            ),
            &[],
        )
        .await?;
    let students = rows
        .into_iter()
        .map(|row| {
            json!({
                "studentId": row.get::<_, String>(0), "name": row.get::<_, String>(1),
                "deletedAt": row.get::<_, String>(2), "canPurge": row.get::<_, bool>(3),
            })
        })
        .collect::<Vec<_>>();
    Ok(json!({"students": students}))
}

pub(crate) async fn apply(tx: &Transaction<'_>, body: &[u8]) -> Result<Value, Error> {
    let change: Change = serde_json::from_slice(body).map_err(|_| Error::Invalid)?;
    let id = match &change {
        Change::Delete { student_id, .. }
        | Change::Restore { student_id, .. }
        | Change::Purge { student_id, .. } => student_id,
    };
    if !valid_uuid(id) {
        return Err(Error::Invalid);
    }
    if matches!(change, Change::Purge { .. }) {
        let account = tx
            .query_opt(
                "SELECT ashbal_unused_roster_student(a) FROM app_accounts a
                 WHERE a.student_id = $1::text::uuid FOR UPDATE",
                &[id],
            )
            .await?;
        if account.is_some_and(|row| !row.get::<_, bool>(0)) {
            return Err(Error::Conflict);
        }
    }
    lock_student_id(tx, id).await?;
    let row = tx
        .query_opt(
            &format!(
                "SELECT s.name, {DELETED_AT} FROM students s WHERE s.id = $1::text::uuid FOR UPDATE"
            ),
            &[id],
        )
        .await?
        .ok_or(Error::Conflict)?;
    let current_name = row.get::<_, &str>(0);
    let current_deleted_at = row.get::<_, Option<&str>>(1);
    match &change {
        Change::Delete { name, .. } if current_deleted_at.is_none() && name == current_name => {
            tx.execute("UPDATE students SET active = false, deleted_at = clock_timestamp() WHERE id = $1::text::uuid", &[id]).await?;
        }
        Change::Restore { deleted_at, .. } if current_deleted_at == Some(deleted_at) => {
            tx.execute(
                "UPDATE students SET active = false, deleted_at = NULL WHERE id = $1::text::uuid",
                &[id],
            )
            .await?;
        }
        Change::Purge {
            name, deleted_at, ..
        } if name == current_name && current_deleted_at == Some(deleted_at) => {
            // FK references wait for this row lock. QR scans hold a conflicting share lock
            // until the first activity is saved, and review requires an existing activity.
            let fingerprint = fingerprint_check(tx).await?;
            let released: bool = tx
                .query_one(
                    "SELECT ashbal_release_unused_roster_student($1::text::uuid, '')",
                    &[id],
                )
                .await?
                .get(0);
            if !released {
                return Err(Error::Conflict);
            }
            let deleted = tx.execute(
                &format!("DELETE FROM students s WHERE s.id = $1::text::uuid AND {CAN_PURGE} {fingerprint}"),
                &[id],
            )
            .await
            .map_err(|error| match error.code() {
                Some(&SqlState::FOREIGN_KEY_VIOLATION) => Error::Conflict,
                _ => error.into(),
            })?;
            if deleted != 1 {
                return Err(Error::Conflict);
            }
        }
        _ => return Err(Error::Conflict),
    }
    Ok(json!({"ok": true}))
}
