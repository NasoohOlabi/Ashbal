use crate::{
    ledger::{js_trim, valid_uuid},
    writes::Error,
};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

const IMPORT_AUTHOR: &str = "f496b5a5-6fd8-4c21-8c1b-7301e27b6f79";

fn field<'a>(input: &'a Value, key: &str, max: usize) -> Result<Option<&'a str>, Error> {
    match input.get(key) {
        Some(Value::Null) => Ok(None),
        Some(Value::String(value)) if value.encode_utf16().count() <= max => {
            let value = js_trim(value);
            Ok((!value.is_empty()).then_some(value))
        }
        _ => Err(Error::Invalid),
    }
}

pub(crate) async fn write(tx: &Transaction<'_>, path: &str, input: &Value) -> Result<Value, Error> {
    let keys: &[&str] = match path {
        "/api/admin/teachers/save" => &["id", "name", "phone", "email", "notes"],
        "/api/admin/teachers/remove" => &["id"],
        _ => return Err(Error::Invalid),
    };
    let object = input.as_object().ok_or(Error::Invalid)?;
    if object.len() != keys.len() || object.keys().any(|key| !keys.contains(&key.as_str())) {
        return Err(Error::Invalid);
    }
    let id = input
        .get("id")
        .and_then(Value::as_str)
        .filter(|id| valid_uuid(id))
        .ok_or(Error::Invalid)?;
    if id.eq_ignore_ascii_case(IMPORT_AUTHOR) {
        return Err(Error::Forbidden);
    }
    let fields = if path.ends_with("/save") {
        let name = input
            .get("name")
            .and_then(Value::as_str)
            .map(js_trim)
            .filter(|name| !name.is_empty() && name.encode_utf16().count() <= 100)
            .ok_or(Error::Invalid)?;
        let phone = field(input, "phone", 40)?;
        let email = field(input, "email", 320)?;
        if phone.is_some_and(|value| {
            !value.chars().any(char::is_numeric)
                || !value
                    .chars()
                    .all(|c| c.is_numeric() || " +()-. ".contains(c))
        }) || email.is_some_and(|value| {
            !value.split_once('@').is_some_and(|(local, host)| {
                !local.is_empty()
                    && !host.is_empty()
                    && !host.contains('@')
                    && !value.contains(char::is_whitespace)
            })
        }) {
            return Err(Error::Invalid);
        }
        Some((name, phone, email, field(input, "notes", 2000)?))
    } else {
        None
    };
    // Shared with group writes so reassignment cannot race teacher removal.
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended('ashbal:teacher-group', 0))",
        &[],
    )
    .await?;
    tx.query_opt(
        "SELECT auth_user_id FROM app_accounts WHERE teacher_id = $1::text::uuid FOR UPDATE",
        &[&id],
    )
    .await?;
    let row = tx.query_opt("SELECT t.archived_at IS NOT NULL, EXISTS (SELECT 1 FROM app_accounts a WHERE a.teacher_id=t.id AND a.role='administrator') FROM teachers t WHERE t.id=$1::text::uuid FOR UPDATE", &[&id]).await?;
    if let Some(row) = &row {
        if fields.is_none() && row.get::<_, bool>(1) {
            return Err(Error::Forbidden);
        }
        if row.get::<_, bool>(0) {
            return if fields.is_none() {
                Ok(json!({"ok":true}))
            } else {
                Err(Error::Conflict)
            };
        }
    }
    if let Some((name, phone, email, notes)) = fields {
        if row.is_some() {
            tx.execute(
                "UPDATE teachers SET name=$2, phone=$3, email=$4, notes=$5 WHERE id=$1::text::uuid",
                &[&id, &name, &phone, &email, &notes],
            )
            .await?;
        } else {
            let auth_id = format!("ashbal:roster-teacher:{}", id.to_ascii_lowercase());
            tx.execute("INSERT INTO teachers(id,auth_user_id,name,access_mode,phone,email,notes) VALUES ($1::text::uuid,$2,$3,'read_write',$4,$5,$6)", &[&id, &auth_id, &name, &phone, &email, &notes]).await?;
            tx.query_one(
                "SELECT ashbal_provision_roster_teacher($1::text::uuid)",
                &[&id],
            )
            .await?;
        }
    } else if row.is_some() {
        tx.execute(
            "UPDATE teachers SET archived_at=now(), active=false WHERE id=$1::text::uuid",
            &[&id],
        )
        .await?;
        tx.execute("UPDATE app_accounts SET active=false WHERE teacher_id=$1::text::uuid AND role='teacher'", &[&id]).await?;
        tx.execute(
            "UPDATE groups SET teacher_id=NULL WHERE teacher_id=$1::text::uuid",
            &[&id],
        )
        .await?;
        tx.execute(
            "UPDATE students SET teacher_id=NULL WHERE teacher_id=$1::text::uuid",
            &[&id],
        )
        .await?;
    }
    Ok(json!({"ok":true}))
}
