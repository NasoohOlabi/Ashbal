use serde_json::{Map, Value, json};
use tokio_postgres::Transaction;

use crate::{
    ledger::{js_trim, valid_uuid},
    writes::Error,
};

pub(crate) const LIST: &str = "/mcp/student-flags";
pub(crate) const SET: &str = "/mcp/student-flags/set";
pub(crate) const CLEAR: &str = "/mcp/student-flags/clear";

const MAX_FLAG_CHARS: usize = 100;
const MAX_STUDENTS: usize = 1000;
const DEFAULT_LIMIT: i64 = 100;
const MAX_LIMIT: u64 = 250;

struct ListQuery {
    student_id: Option<String>,
    flag: Option<String>,
    limit: i64,
    offset: i64,
}

struct SetQuery {
    flag: String,
    student_ids: Vec<String>,
    present: bool,
}

pub(crate) fn list_arguments(value: &Value) -> Result<Value, ()> {
    let query = parse_list(value)?;
    let mut body = Map::new();
    if let Some(student_id) = query.student_id {
        body.insert("studentId".into(), json!(student_id));
    }
    if let Some(flag) = query.flag {
        body.insert("flag".into(), json!(flag));
    }
    body.insert("limit".into(), json!(query.limit));
    body.insert("offset".into(), json!(query.offset));
    Ok(Value::Object(body))
}

pub(crate) fn set_arguments(value: &Value) -> Result<Value, ()> {
    let query = parse_set(value)?;
    Ok(json!({"flag": query.flag, "studentIds": query.student_ids, "present": query.present}))
}

pub(crate) fn clear_arguments(value: &Value) -> Result<Value, ()> {
    Ok(json!({"flag": parse_clear(value)?}))
}

pub(crate) async fn for_student(
    tx: &Transaction<'_>,
    student_id: &str,
) -> Result<Option<Vec<String>>, Error> {
    let row = tx
        .query_opt(
            "SELECT ARRAY(SELECT flag FROM student_flags WHERE student_id = s.id ORDER BY flag) \
             FROM students s WHERE s.id = $1::text::uuid",
            &[&student_id],
        )
        .await?;
    Ok(row.map(|row| row.get(0)))
}

pub(crate) async fn list(tx: &Transaction<'_>, body: &Value) -> Result<Value, Error> {
    let query = parse_list(body).map_err(|()| Error::Invalid)?;
    let fetch = query.limit + 1;
    let rows = tx
        .query(
            "SELECT student_id::text, flag FROM student_flags \
             WHERE ($1::text IS NULL OR student_id = $1::text::uuid) \
               AND ($2::text IS NULL OR flag = $2) \
             ORDER BY flag, student_id LIMIT $3 OFFSET $4",
            &[&query.student_id, &query.flag, &fetch, &query.offset],
        )
        .await?;
    let has_more = rows.len() as i64 > query.limit;
    let flags = rows
        .into_iter()
        .take(query.limit as usize)
        .map(|row| json!({"studentId": row.get::<_, String>(0), "flag": row.get::<_, String>(1)}))
        .collect::<Vec<_>>();
    Ok(json!({"flags": flags, "hasMore": has_more}))
}

pub(crate) async fn apply(tx: &Transaction<'_>, path: &str, body: &Value) -> Result<Value, Error> {
    match path {
        SET => set_flag(tx, body).await,
        CLEAR => clear_flag(tx, body).await,
        _ => Err(Error::Invalid),
    }
}

async fn set_flag(tx: &Transaction<'_>, body: &Value) -> Result<Value, Error> {
    let query = parse_set(body).map_err(|()| Error::Invalid)?;
    lock_flag(tx, &query.flag).await?;
    lock_students(tx, &query.student_ids).await?;
    let changed = if query.present {
        tx.execute(
            "INSERT INTO student_flags (flag, student_id) \
             SELECT $1, id::uuid FROM unnest($2::text[]) AS id \
             ON CONFLICT (flag, student_id) DO NOTHING",
            &[&query.flag, &query.student_ids],
        )
        .await?
    } else {
        tx.execute(
            "DELETE FROM student_flags \
             WHERE flag = $1 AND student_id = ANY(SELECT unnest($2::text[])::uuid)",
            &[&query.flag, &query.student_ids],
        )
        .await?
    };
    Ok(json!({"flag": query.flag, "changed": changed}))
}

async fn clear_flag(tx: &Transaction<'_>, body: &Value) -> Result<Value, Error> {
    let flag = parse_clear(body).map_err(|()| Error::Invalid)?;
    lock_flag(tx, &flag).await?;
    let changed = tx
        .execute("DELETE FROM student_flags WHERE flag = $1", &[&flag])
        .await?;
    Ok(json!({"flag": flag, "changed": changed}))
}

pub(crate) async fn lock_flag(tx: &Transaction<'_>, flag: &str) -> Result<(), Error> {
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended('ashbal:student-flag:' || $1, 37))",
        &[&flag],
    )
    .await?;
    Ok(())
}

async fn lock_students(tx: &Transaction<'_>, ids: &[String]) -> Result<(), Error> {
    let rows = tx
        .query(
            "SELECT id::text FROM students \
             WHERE id = ANY(SELECT unnest($1::text[])::uuid) \
             ORDER BY id FOR KEY SHARE",
            &[&ids],
        )
        .await?;
    if rows.len() != ids.len() {
        return Err(Error::Invalid);
    }
    Ok(())
}

fn parse_list(value: &Value) -> Result<ListQuery, ()> {
    let object = fields(value, &["studentId", "flag", "limit", "offset"])?;
    Ok(ListQuery {
        student_id: optional_uuid(object, "studentId")?,
        flag: optional_flag(object)?,
        limit: bounded(object, "limit", DEFAULT_LIMIT, 1, MAX_LIMIT)?,
        offset: bounded(object, "offset", 0, 0, i64::MAX as u64)?,
    })
}

fn parse_set(value: &Value) -> Result<SetQuery, ()> {
    let object = fields(value, &["flag", "studentIds", "present"])?;
    let values = object
        .get("studentIds")
        .and_then(Value::as_array)
        .ok_or(())?;
    if !(1..=MAX_STUDENTS).contains(&values.len()) {
        return Err(());
    }
    let mut student_ids = Vec::with_capacity(values.len());
    for value in values {
        let id = value.as_str().filter(|id| valid_uuid(id)).ok_or(())?;
        student_ids.push(id.to_ascii_lowercase());
    }
    student_ids.sort();
    if student_ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(());
    }
    let present = object.get("present").and_then(Value::as_bool).ok_or(())?;
    Ok(SetQuery {
        flag: required_flag(object)?,
        student_ids,
        present,
    })
}

fn parse_clear(value: &Value) -> Result<String, ()> {
    required_flag(fields(value, &["flag"])?)
}

fn optional_flag(object: &Map<String, Value>) -> Result<Option<String>, ()> {
    match object.get("flag") {
        None => Ok(None),
        Some(Value::String(value)) => Ok(Some(normalize_flag(value)?)),
        Some(_) => Err(()),
    }
}

fn required_flag(object: &Map<String, Value>) -> Result<String, ()> {
    match object.get("flag") {
        Some(Value::String(value)) => normalize_flag(value),
        _ => Err(()),
    }
}

fn optional_uuid(object: &Map<String, Value>, key: &str) -> Result<Option<String>, ()> {
    match object.get(key) {
        None => Ok(None),
        Some(Value::String(value)) if valid_uuid(value) => Ok(Some(value.to_ascii_lowercase())),
        Some(_) => Err(()),
    }
}

fn normalize_flag(value: &str) -> Result<String, ()> {
    let flag = js_trim(value);
    if flag.is_empty()
        || flag.chars().count() > MAX_FLAG_CHARS
        || flag.chars().any(char::is_control)
    {
        return Err(());
    }
    Ok(flag.to_owned())
}

fn bounded(
    object: &Map<String, Value>,
    key: &str,
    default: i64,
    min: u64,
    max: u64,
) -> Result<i64, ()> {
    let Some(value) = object.get(key) else {
        return Ok(default);
    };
    value
        .as_u64()
        .filter(|number| (min..=max).contains(number))
        .and_then(|number| i64::try_from(number).ok())
        .ok_or(())
}

fn fields<'a>(value: &'a Value, allowed: &[&str]) -> Result<&'a Map<String, Value>, ()> {
    let object = value.as_object().ok_or(())?;
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err(());
    }
    Ok(object)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_student_flag_labels_ids_and_pagination() {
        let id = "e4856c4d-a0ad-4f0c-af15-f8f5e24dddac";
        let input = |flag: &str, ids: Vec<String>| json!({"flag": flag, "studentIds": ids, "present": true});

        assert_eq!(
            parse_clear(&json!({"flag": "  بطاقة  "})),
            Ok("بطاقة".to_owned())
        );
        for flag in [" ", "bad\nlabel", "bad\u{0007}"] {
            assert!(parse_set(&input(flag, vec![id.to_owned()])).is_err());
        }
        assert!(parse_set(&input(&"ب".repeat(100), vec![id.to_owned()])).is_ok());
        assert!(parse_set(&input(&"ب".repeat(101), vec![id.to_owned()])).is_err());
        assert!(parse_set(&input("card", vec![id.to_owned(), id.to_uppercase()])).is_err());
        assert!(parse_set(&input("card", vec![])).is_err());
        assert!(parse_list(&json!({"limit": 251})).is_err());
        assert!(parse_list(&json!({"offset": -1})).is_err());
        assert!(parse_clear(&json!({"flag": "card", "studentIds": [id]})).is_err());
    }
}
