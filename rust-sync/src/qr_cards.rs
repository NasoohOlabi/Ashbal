use std::collections::HashSet;

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

use crate::{ledger, staff_reads::student_display_name, writes::Error};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExportRequest {
    student_ids: Vec<String>,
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

pub(crate) async fn apply(tx: &Transaction<'_>, path: &str, input: Value) -> Result<Value, Error> {
    if path.ends_with("/export") {
        let request: ExportRequest = serde_json::from_value(input).map_err(|_| Error::Invalid)?;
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
                "SELECT id::text, name, active, qr_token, qr_revision,
                        public.ashbal_student_name_qualifier(id, name, first_name, last_name, father_name, birth_year) AS name_qualifier
                 FROM students WHERE id::text = ANY($1) ORDER BY id FOR UPDATE",
                &[&request.student_ids],
            )
            .await?;
        if rows.len() != request.student_ids.len()
            || rows.iter().any(|row| !row.get::<_, bool>("active"))
        {
            return Err(Error::Conflict);
        }
        let mut cards = Vec::with_capacity(rows.len());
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
            let name = student_display_name(row.get("name"), row.get("name_qualifier"));
            cards.push(json!({"studentId":id,"name":name,"qr":qr,"revision":revision.to_string()}));
        }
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
