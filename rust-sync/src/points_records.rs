use crate::{access::Grant, ledger, writes::Error};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

pub(super) async fn read(tx: &Transaction<'_>, grant: &Grant, query: &str) -> Result<Value, Error> {
    let mut kind = None;
    let mut before = None;
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "kind" if kind.is_none() && matches!(value.as_ref(), "pages" | "manual" | "cst") => {
                kind = Some(value.into_owned())
            }
            "before" if before.is_none() => {
                let sequence = value
                    .parse::<i64>()
                    .ok()
                    .filter(|n| *n > 0)
                    .ok_or(Error::Invalid)?;
                before = Some(sequence);
            }
            _ => return Err(Error::Invalid),
        }
    }
    let kind = kind.ok_or(Error::Invalid)?;
    // Sequence is the server's immutable order; the extra row establishes continuation.
    let rows = tx
        .query(
            r#"
        WITH candidates AS (
          SELECT e.*, s.name AS student_name
          FROM events e JOIN students s ON s.id=e.student_id
          LEFT JOIN groups g ON g.id=s.group_id
          WHERE ($1::boolean OR (s.active AND COALESCE(g.teacher_id,s.teacher_id)=$2::text::uuid))
            AND (($3='pages' AND e.payload->>'kind' IN ('memorization','memorization_correction'))
              OR ($3='manual' AND e.payload->>'kind'='manual_points')
              OR ($3='cst' AND e.payload->>'kind'='cst'))
        ), effective AS (
          SELECT DISTINCT ON (student_id, payload->>'page') * FROM candidates
          WHERE $3='pages' ORDER BY student_id, payload->>'page', sequence DESC
        ), selected AS (
          SELECT * FROM effective WHERE payload->>'removed' IS DISTINCT FROM 'true'
          UNION ALL SELECT * FROM candidates WHERE $3 <> 'pages'
        )
        SELECT e.id::text,e.student_id::text,e.student_name,e.payload,e.sequence,
          (SELECT t.name FROM teachers t WHERE t.id=COALESCE(
            (WITH RECURSIVE origin AS (
              SELECT e.id,e.teacher_id,e.payload,0 AS depth
              UNION ALL
              SELECT previous.id,previous.teacher_id,previous.payload,origin.depth+1
              FROM origin JOIN events previous
                ON previous.id=(origin.payload->>'targetId')::uuid AND previous.student_id=e.student_id
              WHERE origin.payload->>'kind'='memorization_correction' AND origin.depth < 1000
            ) SELECT teacher_id FROM origin ORDER BY depth DESC LIMIT 1), e.teacher_id))
        FROM selected e WHERE ($4::bigint IS NULL OR e.sequence < $4)
        ORDER BY e.sequence DESC LIMIT 101
    "#,
            &[&grant.is_admin(), &grant.id(), &kind, &before],
        )
        .await?;
    let has_more = rows.len() > 100;
    let mut records = Vec::new();
    for row in rows.iter().take(100) {
        let payload: Value = row.get(3);
        let day = if kind == "pages" {
            payload.get("memorizedOn")
        } else {
            payload.get("date")
        }
        .and_then(Value::as_str)
        .filter(|s| ledger::date(s));
        let Some(day) = day else { continue };
        let mut record = json!({"id":row.get::<_,String>(0),"studentId":row.get::<_,String>(1),"studentName":row.get::<_,String>(2),"date":day,"teacherName":row.get::<_,Option<String>>(5)});
        let object = record.as_object_mut().unwrap();
        match kind.as_str() {
            "pages" => {
                if let Some(page) = payload
                    .get("page")
                    .and_then(Value::as_i64)
                    .filter(|n| (1..=604).contains(n))
                {
                    object.insert("pageNumber".into(), json!(page));
                } else {
                    continue;
                }
            }
            "manual" => {
                if let (Some(points), Some(reason)) = (
                    payload
                        .get("points")
                        .and_then(Value::as_i64)
                        .filter(|n| *n > 0),
                    payload.get("reason").and_then(Value::as_str),
                ) {
                    object.insert("points".into(), json!(points));
                    object.insert("reason".into(), json!(reason));
                } else {
                    continue;
                }
            }
            _ => {
                if let Some(sabr) = payload.get("sabr").and_then(Value::as_str) {
                    object.insert("sabr".into(), json!(sabr));
                    object.insert(
                        "mark".into(),
                        json!(
                            payload
                                .get("mark")
                                .and_then(Value::as_str)
                                .filter(|s| !s.is_empty())
                        ),
                    );
                } else {
                    continue;
                }
            }
        }
        records.push(record);
    }
    let next = has_more.then(|| rows[99].get::<_, i64>(4).to_string());
    Ok(json!({"records": records, "nextBefore": next}))
}
