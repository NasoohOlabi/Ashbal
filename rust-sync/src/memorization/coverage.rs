use super::{EFFECTIVE, Error, strict, uuid};
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::LazyLock;
use tokio_postgres::{Row, Transaction};

#[derive(Deserialize)]
struct Mushaf {
    pages: Vec<i32>,
    surahs: Vec<i32>,
}
static MUSHAF: LazyLock<Mushaf> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../shared/mushaf.json"))
        .expect("Madani mushaf offsets")
});

fn chapters(page: i32) -> std::ops::RangeInclusive<usize> {
    let i = page as usize;
    let first = MUSHAF.surahs.partition_point(|v| *v <= MUSHAF.pages[i - 1]);
    let last = MUSHAF.surahs.partition_point(|v| *v < MUSHAF.pages[i]);
    first..=last
}

pub(super) fn validate(v: &Value, from: i32, to: i32) -> Result<Option<usize>, Error> {
    let Some(number) = v.get("surah") else {
        return Ok(None);
    };
    let n = number
        .as_u64()
        .filter(|x| (1..=114).contains(x))
        .ok_or(Error::Invalid)? as usize;
    let first = MUSHAF.pages.partition_point(|v| *v <= MUSHAF.surahs[n - 1]);
    let last = MUSHAF.pages.partition_point(|v| *v < MUSHAF.surahs[n]);
    if (first, last) != (from as usize, to as usize) {
        return Err(Error::Invalid);
    }
    Ok(Some(n))
}

pub(super) fn snapshot(row: &Row) -> Value {
    json!({"page":row.get::<_,i32>(1),"memorizedOn":row.get::<_,String>(2),
 "enrollmentId":row.get::<_,Option<String>>(3),"removed":row.get::<_,bool>(4),
 "parts":row.get::<_,Option<Value>>(5),"partial":row.get::<_,bool>(6)})
}

fn assemble(page: i32, day: &str, parts: Vec<Value>) -> Value {
    let complete = parts.len() == chapters(page).count();
    let credit = parts
        .first()
        .map(|p| &p["enrollmentId"])
        .filter(|id| complete && parts.iter().all(|p| p["enrollmentId"] == **id));
    json!({"page":page,"memorizedOn":day,"enrollmentId":credit,"removed":parts.is_empty(),"partial":!parts.is_empty()&&!complete,"parts":parts})
}

// A page version carries the exact covered surahs. Legacy whole pages need no expansion.
pub(super) fn add(
    page: i32,
    old: Option<&Value>,
    surah: Option<usize>,
    day: &str,
    en: Option<&str>,
) -> Option<Value> {
    if old.is_some_and(|p| p["partial"] != true) {
        return None;
    }
    let mut parts = old
        .and_then(|p| p["parts"].as_array())
        .cloned()
        .unwrap_or_default();
    let before = parts.len();
    for n in chapters(page) {
        if surah.is_none_or(|s| s == n) && !parts.iter().any(|p| p["surah"] == n) {
            parts.push(json!({"surah":n,"memorizedOn":day,"enrollmentId":en}));
        }
    }
    if parts.len() == before {
        return None;
    }
    if old.is_none() && parts.len() == chapters(page).count() {
        return Some(json!({"page":page,"memorizedOn":day,"enrollmentId":en}));
    }
    Some(assemble(page, day, parts))
}

pub(super) fn correct(
    row: &Row,
    remove: bool,
    en: Option<&str>,
    surah: Option<usize>,
) -> Result<Value, Error> {
    let page = row.get::<_, i32>(1);
    let day = row.get::<_, String>(2);
    let mut parts = row
        .get::<_, Option<Value>>(5)
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_else(|| {
            let enrollment = row.get::<_, Option<String>>(3);
            chapters(page)
                .map(|s| json!({"surah":s, "memorizedOn":day, "enrollmentId": enrollment}))
                .collect()
        });
    if surah.is_some_and(|n| !parts.iter().any(|p| p["surah"] == n)) {
        return Err(Error::Invalid);
    }
    parts.retain_mut(|p| {
        if surah.is_some_and(|n| p["surah"] != n) {
            return true;
        }
        p["enrollmentId"] = json!(en);
        !remove
    });
    Ok(assemble(page, &day, parts))
}

pub(super) async fn append(
    tx: &Transaction<'_>,
    teacher: &str,
    student: &str,
    actor: &str,
    changes: Vec<Value>,
) -> Result<(), Error> {
    tx.execute("INSERT INTO events(id,teacher_id,student_id,enrollment_id,actor,client_time,payload)
 SELECT gen_random_uuid(),$1::text::uuid,$2::text::uuid,(entry->>'enrollmentId')::uuid,$3,now(),entry
 FROM jsonb_array_elements($4::jsonb) AS entry", &[&teacher,&student,&actor,&json!(changes)]).await?;
    Ok(())
}

// Undo is all-or-nothing. A later credit change or addition invalidates the batch.
pub(super) async fn undo(
    tx: &Transaction<'_>,
    teacher: &str,
    student: &str,
    actor: &str,
    v: &Value,
) -> Result<(), Error> {
    strict(v, &["kind", "studentId", "id", "eventId"])?;
    let operation = uuid(v, "eventId")?;
    let receipt:Value=tx.query_opt("SELECT payload FROM events WHERE id=$1::text::uuid AND student_id=$2::text::uuid AND actor=$3 AND payload->>'kind'='memorization_receipt'", &[&operation,&student,&actor]).await?.ok_or(Error::Conflict)?.get(0);
    let prior = receipt["before"].as_array().ok_or(Error::Conflict)?;
    let rows = tx.query(EFFECTIVE, &[&student]).await?;
    let mut changes = Vec::new();
    for old in prior {
        let row = rows
            .iter()
            .find(|r| {
                old["page"] == r.get::<_, i32>(1)
                    && r.get::<_, Option<String>>(7).as_deref() == Some(operation)
            })
            .ok_or(Error::Conflict)?;
        let mut restored = old.clone();
        restored["kind"] = json!("memorization_correction");
        restored["targetId"] = json!(row.get::<_, String>(0));
        changes.push(restored);
    }
    let id = uuid(v, "id")?;
    tx.execute("INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,$4,now(),$5)", &[&id,&teacher,&student,&actor,&json!({"kind":"memorization_receipt","request":v})]).await?;
    append(tx, teacher, student, actor, changes).await
}
