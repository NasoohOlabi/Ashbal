use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::{Transaction, error::SqlState};

use crate::{ledger::valid_uuid, roster_admin::lock_student_id, writes::Error};

#[cfg(test)]
mod tests;

pub(crate) const PATH: &str = "/api/admin/students/trash";

const DELETED_AT: &str =
    "to_char(s.deleted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"')";
const NO_HISTORY: &str = "NOT EXISTS (SELECT 1 FROM events e WHERE e.student_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM events e WHERE NOT e.payload_packed
        AND lower(e.payload ->> 'studentId') <> e.student_id::text
        AND lower(e.payload ->> 'studentId') = s.id::text)
    AND NOT EXISTS (SELECT 1 FROM course_enrollments e WHERE e.student_id = s.id)
    AND NOT EXISTS (SELECT 1 FROM app_accounts a WHERE a.student_id = s.id
        AND NOT ashbal_unused_roster_student(a))
    AND NOT EXISTS (SELECT 1 FROM qr_station_activity q WHERE q.student_id = s.id)";
const NO_FLAGS: &str = "NOT EXISTS (SELECT 1 FROM student_flags f WHERE f.student_id = s.id)";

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
                "SELECT s.id::text, s.name, {DELETED_AT}, {NO_HISTORY} AND {NO_FLAGS} {fingerprint}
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

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Merge {
    keep_id: String,
    duplicate_id: String,
    name: String,
}

pub(crate) async fn merge(tx: &Transaction<'_>, body: Value) -> Result<Value, Error> {
    let Merge {
        keep_id,
        duplicate_id,
        name,
    } = serde_json::from_value(body).map_err(|_| Error::Invalid)?;
    if !valid_uuid(&keep_id)
        || !valid_uuid(&duplicate_id)
        || keep_id.eq_ignore_ascii_case(&duplicate_id)
    {
        return Err(Error::Invalid);
    }
    let mut ids = [
        keep_id.to_ascii_lowercase(),
        duplicate_id.to_ascii_lowercase(),
    ];
    ids.sort();
    for id in &ids {
        lock_student_id(tx, id).await?;
        tx.query_opt("SELECT id FROM students WHERE id=$1::text::uuid AND deleted_at IS NULL AND name=$2 FOR UPDATE", &[id,&name]).await?.ok_or(Error::Conflict)?;
    }
    let fingerprint = fingerprint_check(tx).await?;
    // Lock both sets before comparing fields. The student locks prevent new links.
    let params: &[&(dyn tokio_postgres::types::ToSql + Sync)] = &[&keep_id, &duplicate_id];
    tx.query(
        "SELECT id FROM course_enrollments WHERE student_id IN ($1::text::uuid,$2::text::uuid)
         ORDER BY id FOR UPDATE",
        params,
    )
    .await?;
    // Never redirect historical events. Check before moving their enrollment IDs.
    if tx
        .query_opt(
            "SELECT 1 FROM events WHERE student_id=$1::text::uuid LIMIT 1",
            &[&duplicate_id],
        )
        .await?
        .is_some()
    {
        return Err(Error::Conflict);
    }
    if crate::homework::installed(tx).await? && tx.query_opt(
        "SELECT 1 FROM homework_occurrences o JOIN course_enrollments e ON e.id=o.enrollment_id
          WHERE e.student_id=$1::text::uuid LIMIT 1", &[&duplicate_id],
    ).await?.is_some() {
        return Err(Error::Conflict);
    }
    tx.execute(include_str!("student_trash/combine.sql"), params)
        .await?;
    tx.execute(
        "UPDATE course_enrollments d SET student_id=$1::text::uuid
         WHERE d.student_id=$2::text::uuid AND NOT EXISTS (
            SELECT FROM course_enrollments k WHERE k.student_id=$1::text::uuid AND k.course_id=d.course_id)",
        params,
    ).await?;
    // Any unresolved overlap fails NO_HISTORY and rolls the entire transaction back.
    let changed = tx.execute(&format!("UPDATE students k SET
        location=coalesce(k.location,s.location), birth_year=coalesce(k.birth_year,s.birth_year),
        father_name=coalesce(k.father_name,s.father_name)
        FROM students s WHERE k.id=$1::text::uuid AND s.id=$2::text::uuid AND k.active AND NOT s.active
        AND (k.birth_year IS NULL OR s.birth_year IS NULL OR k.birth_year=s.birth_year)
        AND (k.father_name IS NULL OR s.father_name IS NULL OR k.father_name=s.father_name)
        AND {NO_HISTORY} {fingerprint}"), &[&keep_id,&duplicate_id]).await?;
    if changed != 1 {
        return Err(Error::Conflict);
    }
    tx.execute("INSERT INTO student_flags(student_id,flag) SELECT $1::text::uuid,flag FROM student_flags WHERE student_id=$2::text::uuid AND flag <> 'card-printed' ON CONFLICT DO NOTHING", &[&keep_id,&duplicate_id]).await?;
    tx.execute(
        "UPDATE students SET deleted_at=clock_timestamp() WHERE id=$1::text::uuid",
        &[&duplicate_id],
    )
    .await?;
    Ok(json!({"merged":true,"studentId":keep_id}))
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
                &format!("DELETE FROM students s WHERE s.id = $1::text::uuid AND {NO_HISTORY} AND {NO_FLAGS} {fingerprint}"),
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
