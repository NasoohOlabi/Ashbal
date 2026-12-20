//! Opt-in delivery of an edit already committed to a prepared browser.
//! Authorization and the existing domain writers still run in the same transaction.
use crate::{access::Grant, auth_profile, ledger, writes::Error};
use axum::http::HeaderMap;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

pub(super) const SCOPE: &str = "x-workspace-scope";

#[cfg(test)]
mod tests;

pub(super) fn creates_record(headers: &HeaderMap) -> bool {
    headers
        .get(SCOPE)
        .and_then(|value| serde_json::from_slice::<Value>(value.as_bytes()).ok())
        .is_some_and(|scope| scope["create"] == true)
}

fn supported(path: &str) -> bool {
    matches!(
        path,
        "/api/admin/courses"
            | "/api/admin/courses/status"
            | "/api/admin/enrollments/membership"
            | "/api/admin/enrollments/assignment"
            | "/api/admin/enrollments/materials"
            | "/api/admin/students"
            | "/api/admin/students/attendance"
            | "/api/admin/students/enroll"
            | "/api/admin/teachers/save"
            | "/api/groups/save"
            | "/api/groups/enrollments"
            | "/api/me/profile"
            | "/api/events/correct"
            | "/api/memorization/record"
    )
}

// A retry must be recognized before checking the revision that the original
// write advanced. Any validation or write failure rolls back the receipt too.
pub(super) async fn replay(
    tx: &Transaction<'_>,
    headers: &HeaderMap,
    subject: &str,
    grant: &Grant,
    path: &str,
    input: &Value,
) -> Result<Option<Value>, Error> {
    let Some(value) = headers.get(SCOPE) else {
        return if path == "/api/me/profile" {
            Err(Error::Invalid)
        } else {
            Ok(None)
        };
    };
    if !supported(path) {
        return Err(Error::Invalid);
    }
    let scope: Value = serde_json::from_slice(value.as_bytes()).map_err(|_| Error::Invalid)?;
    let access = grant.view();
    if grant.is_student()
        || !grant.can_read()
        || !grant.can_write()
        || (!grant.is_admin() && !matches!(path, "/api/me/profile" | "/api/memorization/record"))
        || ["role", "id", "expiresAt"]
            .iter()
            .any(|key| scope.get(key) != access.get(key))
    {
        return Err(Error::Forbidden);
    }
    let header = |key| headers.get(key).and_then(|v| v.to_str().ok());
    // The common handler validates X-Edit-Id and X-Edit-Time together.
    let id = header("x-edit-id").ok_or(Error::Invalid)?;
    let time = header("x-edit-time").ok_or(Error::Invalid)?;
    let base = header("x-edit-base");
    // The existing sync receipt table holds only an operation ID and a
    // fingerprint. Separate the namespaces even for identical JSON values.
    let fingerprint = json!([
        "ashbal.workspace.v1",
        subject,
        scope,
        path,
        input,
        base,
        time
    ])
    .to_string();
    let inserted = tx
        .execute(
            "INSERT INTO grade_sync_receipts(request_id,fingerprint)
         VALUES ($1::text::uuid,encode(sha256(convert_to($2,'UTF8')),'hex'))
         ON CONFLICT (request_id) DO NOTHING",
            &[&id, &fingerprint],
        )
        .await
        // A concurrent retry may have committed between the repeatable-read
        // snapshot and this insert. Let the client try the same ID again.
        .map_err(|error| Error::Other(error.into()))?;
    if inserted == 0 {
        // The receipt and the application rows commit in one transaction.
        // Return its original revision even if the first response was lost.
        let row = tx
            .query_opt(
                "SELECT xmin::text FROM grade_sync_receipts WHERE request_id=$1::text::uuid
           AND fingerprint=encode(sha256(convert_to($2,'UTF8')),'hex')",
                &[&id, &fingerprint],
            )
            .await?
            .ok_or(Error::Conflict)?;
        let revision: String = row.get(0);
        return Ok(Some(if path == "/api/events/correct" {
            json!({"saved":input["events"].as_array().ok_or(Error::Invalid)?.len(),"replayed":true})
        } else {
            json!({"saved":true,"ok":true,"replayed":true,"revision":revision})
        }));
    }
    if scope["create"] == true {
        let (table, key) = match path {
            "/api/admin/courses" => ("courses", &input["id"]),
            "/api/admin/teachers/save" => ("teachers", &input["id"]),
            "/api/groups/save" => ("groups", &input["id"]),
            "/api/admin/students" => ("students", &input["studentId"]),
            "/api/admin/students/attendance" | "/api/admin/students/enroll" => {
                ("students", &input["student"]["studentId"])
            }
            "/api/admin/enrollments/membership" => ("course_enrollments", &input["id"]),
            _ => return Err(Error::Invalid),
        };
        let row = key
            .as_str()
            .filter(|s| ledger::valid_uuid(s))
            .ok_or(Error::Invalid)?;
        if tx
            .query_opt(
                &format!("SELECT 1 FROM {table} WHERE id=$1::text::uuid"),
                &[&row],
            )
            .await?
            .is_some()
        {
            return Err(Error::Conflict);
        }
    }
    if path == "/api/admin/enrollments/materials" && input["received"] == true {
        let day = scope["receivedOn"]
            .as_str()
            .filter(|s| ledger::date(s))
            .ok_or(Error::Invalid)?;
        tx.query_one("SELECT set_config('ashbal.received_on',$1,true)", &[&day])
            .await?;
    }
    if path == "/api/groups/enrollments"
        && let Some(base) = base
    {
        let ids = input["studentIds"]
            .as_array()
            .ok_or(Error::Invalid)?
            .iter()
            .map(|v| {
                v.as_str()
                    .filter(|s| ledger::valid_uuid(s))
                    .ok_or(Error::Invalid)
            })
            .collect::<Result<Vec<_>, _>>()?;
        let course = input["courseId"]
            .as_str()
            .filter(|s| ledger::valid_uuid(s))
            .ok_or(Error::Invalid)?;
        let revisions = base.split(',').collect::<Vec<_>>();
        if revisions.len() != ids.len() || revisions.iter().any(|v| v.parse::<u64>().is_err()) {
            return Err(Error::Invalid);
        }
        let stale: bool = tx
            .query_one(
                "SELECT EXISTS(
                    SELECT FROM unnest($1::text[], $2::text[]) AS expected(id, revision)
                    LEFT JOIN course_enrollments e
                      ON e.course_id = $3::text::uuid AND e.student_id = expected.id::uuid
                    WHERE e.id IS NULL OR COALESCE(e.edit_xid, 0)::text <> expected.revision
                 )",
                &[&ids, &revisions, &course],
            )
            .await?
            .get(0);
        if stale {
            return Err(Error::Conflict);
        }
    }
    if path == "/api/groups/save"
        && let Some(base) = base
    {
        crate::writes::check_revisions(tx, path, input, base).await?;
    }
    Ok(None)
}

// A profile edit can change the signed-in user's own display name. It cannot
// change enrollment, credentials, the roster identity or another user's account.
pub(super) async fn rename(
    tx: &Transaction<'_>,
    subject: &str,
    input: &Value,
) -> Result<Value, Error> {
    let previous = input["previousName"].as_str().ok_or(Error::Invalid)?;
    let name = input["name"].as_str().ok_or(Error::Invalid)?;
    if input.as_object().is_none_or(|v| v.len() != 2)
        || !auth_profile::profile_valid(&json!({"name":name}))
    {
        return Err(Error::Invalid);
    }
    let changed = tx
        .execute(
            r#"UPDATE neon_auth."user"
               SET name = $1, "updatedAt" = date_trunc('milliseconds', statement_timestamp())
               WHERE id::text = $2 AND (name = $3 OR name = $1)"#,
            &[&name, &subject, &previous],
        )
        .await?;
    if changed != 1 {
        return Err(Error::Conflict);
    }
    Ok(json!({"saved":true}))
}
