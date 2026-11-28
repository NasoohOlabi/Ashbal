use serde_json::{Value, json};
use tokio_postgres::Transaction;

use crate::{ledger, writes::Error};

fn uuid<'a>(body: &'a Value, key: &str) -> Result<&'a str, Error> {
    body.get(key)
        .and_then(Value::as_str)
        .filter(|s| ledger::valid_uuid(s))
        .ok_or(Error::Invalid)
}

fn grade(body: &Value, key: &str) -> Result<Option<String>, Error> {
    match body.get(key) {
        Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_f64()
            .filter(|n| (0.0..=100.0).contains(n))
            .map(|n| Some(ryu_js::Buffer::new().format_finite(n).to_owned()))
            .ok_or(Error::Invalid),
        None => Err(Error::Invalid),
    }
}

fn history(value: &Value) -> Result<&Vec<Value>, Error> {
    let items = value.as_array().ok_or(Error::Invalid)?;
    for item in items {
        let object = item.as_object().ok_or(Error::Invalid)?;
        if object.len() != 5
            || uuid(item, "requestId").is_err()
            || !matches!(
                item["result"].as_str(),
                Some("pass" | "fail" | "calculated")
            )
            || !item["note"].as_str().is_some_and(|s| {
                let n = ledger::js_trim(s).encode_utf16().count();
                (1..=2000).contains(&n)
            })
            || item["actor"].as_str().is_none_or(|s| s.is_empty())
            || !item["at"].as_str().is_some_and(ledger::iso_datetime)
        {
            return Err(Error::Invalid);
        }
    }
    Ok(items)
}

pub(crate) async fn apply(
    tx: &Transaction<'_>,
    path: &str,
    subject: &str,
    body: Value,
) -> Result<Value, Error> {
    let id = uuid(&body, "id")?;
    match path {
        "/api/admin/enrollments/decision" => {
            if body.as_object().is_none_or(|o| o.len() != 4) {
                return Err(Error::Invalid);
            }
            let request = uuid(&body, "requestId")?;
            let result = body["result"]
                .as_str()
                .filter(|v| ["pass", "fail", "calculated"].contains(v))
                .ok_or(Error::Invalid)?;
            let note = body["note"]
                .as_str()
                .map(ledger::js_trim)
                .filter(|s| (1..=2000).contains(&s.encode_utf16().count()))
                .ok_or(Error::Invalid)?;
            let row = tx.query_opt("SELECT grade_decisions FROM course_enrollments WHERE id = $1::text::uuid FOR UPDATE", &[&id]).await?.ok_or(Error::Invalid)?;
            let decisions: Value = row.get(0);
            let decisions = history(&decisions)?;
            if let Some(existing) = decisions.iter().find(|d| d["requestId"] == request) {
                if existing["result"] != result
                    || existing["note"].as_str().map(ledger::js_trim) != Some(note)
                    || existing["actor"] != subject
                {
                    return Err(Error::Conflict);
                }
            } else {
                tx.execute("UPDATE course_enrollments SET grade_decisions = grade_decisions || jsonb_build_array(jsonb_build_object('requestId', $2::text, 'result', $3::text, 'note', $4::text, 'actor', $5::text, 'at', to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'))) WHERE id = $1::text::uuid", &[&id, &request, &result, &note, &subject]).await?;
            }
        }
        "/api/admin/enrollments" => {
            let course = uuid(&body, "courseId")?;
            let student = uuid(&body, "studentId")?;
            let level = body["level"]
                .as_str()
                .map(ledger::js_trim)
                .filter(|s| s.encode_utf16().count() <= 200)
                .ok_or(Error::Invalid)?;
            let _ = level;
            let practical = grade(&body, "practical")?;
            let theory = grade(&body, "theory")?;
            let active = match body.get("active") {
                None => None,
                Some(v) => Some(v.as_bool().ok_or(Error::Invalid)?),
            };
            let teacher = match body.get("teacherId") {
                None | Some(Value::Null) => None,
                Some(_) => Some(uuid(&body, "teacherId")?),
            };
            if let Some(v) = body.get("teacherName")
                && !v.is_null()
                && !v.is_string()
            {
                return Err(Error::Invalid);
            }
            if let Some(v) = body.get("handbookReceived")
                && !v.is_boolean()
            {
                return Err(Error::Invalid);
            }
            if let Some(v) = body.get("notes")
                && !v.is_string()
            {
                return Err(Error::Invalid);
            }
            if let Some(v) = body.get("gradeDecisions") {
                history(v)?;
            }
            tx.query_one(
                "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                &[&course],
            )
            .await?;
            tx.query_opt(
                "SELECT id FROM students WHERE id = $1::text::uuid FOR UPDATE",
                &[&student],
            )
            .await?
            .ok_or(Error::Invalid)?;
            if tx
                .query_opt(
                    "SELECT id FROM courses WHERE id = $1::text::uuid FOR SHARE",
                    &[&course],
                )
                .await?
                .is_none()
            {
                return Err(Error::Invalid);
            }
            let rows = tx.query("SELECT id::text, student_id::text, course_id::text FROM course_enrollments WHERE id = $1::text::uuid OR (student_id = $2::text::uuid AND course_id = $3::text::uuid) FOR UPDATE", &[&id, &student, &course]).await?;
            if rows.iter().any(|row| {
                row.get::<_, String>(0) != id
                    || row.get::<_, String>(1) != student
                    || row.get::<_, String>(2) != course
            }) {
                return Err(Error::Conflict);
            }
            if let Some(teacher) = teacher
                && tx
                    .query_opt(
                        "SELECT id FROM teachers WHERE id = $1::text::uuid FOR SHARE",
                        &[&teacher],
                    )
                    .await?
                    .is_none()
            {
                return Err(Error::Invalid);
            }
            let teacher_present = body.get("teacherId").is_some();
            tx.execute("INSERT INTO course_enrollments (id, course_id, student_id, level, practical, theory, active, teacher_id) VALUES ($1::text::uuid, $2::text::uuid, $3::text::uuid, '', $4::text::numeric, $5::text::numeric, COALESCE($6, true), $7::text::uuid) ON CONFLICT (course_id, student_id) DO UPDATE SET practical = EXCLUDED.practical, theory = EXCLUDED.theory, active = COALESCE($6, course_enrollments.active), teacher_id = CASE WHEN $8 THEN EXCLUDED.teacher_id ELSE course_enrollments.teacher_id END", &[&id, &course, &student, &practical, &theory, &active, &teacher, &teacher_present]).await?;
        }
        "/api/admin/courses/status" => {
            if body.as_object().is_none_or(|o| o.len() != 2) {
                return Err(Error::Invalid);
            }
            let open = body["open"].as_bool().ok_or(Error::Invalid)?;
            tx.query_one(
                "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
                &[&id],
            )
            .await?;
            if tx
                .execute(
                    "UPDATE courses SET open = $2 WHERE id = $1::text::uuid",
                    &[&id, &open],
                )
                .await?
                == 0
            {
                return Err(Error::Invalid);
            }
        }
        _ => return Err(Error::NotFound),
    }
    Ok(json!({"saved": true}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn decisions_and_closure_preserve_roster_and_retries() {
        let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
            return;
        };
        let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
            .await
            .unwrap();
        tokio::spawn(async move { connection.await.unwrap() });
        let tx = client.transaction().await.unwrap();
        let row = tx.query_one("SELECT gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text", &[]).await.unwrap();
        let course: &str = row.get(0);
        let student: &str = row.get(1);
        let other: &str = row.get(2);
        let enrollment: &str = row.get(3);
        let other_enrollment: &str = row.get(4);
        let teacher: &str = row.get(5);
        let request: &str = row.get(6);
        tx.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $2, 'Test teacher', 'read_write')", &[&teacher, &teacher]).await.unwrap();
        tx.execute(
            "INSERT INTO courses (id, name) VALUES ($1::text::uuid, 'Test course')",
            &[&course],
        )
        .await
        .unwrap();
        tx.execute("INSERT INTO students (id, name, group_name) VALUES ($1::text::uuid, 'First student', '1'), ($2::text::uuid, 'Second student', '1')", &[&student, &other]).await.unwrap();
        for (id, student_id) in [(enrollment, student), (other_enrollment, other)] {
            let input = json!({"id":id,"studentId":student_id,"courseId":course,"level":"ignored","practical":90,"theory":90});
            assert_eq!(
                apply(&tx, "/api/admin/enrollments", "admin", input)
                    .await
                    .unwrap(),
                json!({"saved":true})
            );
        }
        let mark = json!({"kind":"attendance","studentId":student,"enrollmentId":enrollment,"date":"2026-11-20","status":"late"});
        tx.execute("INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload, enrollment_id) VALUES (gen_random_uuid(), $1::text::uuid, $2::text::uuid, 'Test teacher', now(), $3, $4::text::uuid)", &[&teacher, &student, &mark, &enrollment]).await.unwrap();
        let decision =
            json!({"id":other_enrollment,"requestId":request,"result":"pass","note":" reason "});
        assert_eq!(
            apply(
                &tx,
                "/api/admin/enrollments/decision",
                "admin",
                decision.clone()
            )
            .await
            .unwrap(),
            json!({"saved":true})
        );
        assert_eq!(
            apply(
                &tx,
                "/api/admin/enrollments/decision",
                "admin",
                decision.clone()
            )
            .await
            .unwrap(),
            json!({"saved":true})
        );
        let mut conflict = decision;
        conflict["result"] = json!("fail");
        assert!(matches!(
            apply(&tx, "/api/admin/enrollments/decision", "admin", conflict).await,
            Err(Error::Conflict)
        ));
        for open in [false, false, true, false] {
            apply(
                &tx,
                "/api/admin/courses/status",
                "admin",
                json!({"id":course,"open":open}),
            )
            .await
            .unwrap();
        }
        let rows = tx.query("SELECT group_name FROM students WHERE id = ANY(SELECT unnest($1::text[])::uuid) ORDER BY name", &[&vec![student, other]]).await.unwrap();
        assert_eq!(
            rows.iter().map(|r| r.get::<_, &str>(0)).collect::<Vec<_>>(),
            vec!["1", "1"]
        );
        assert_eq!(tx.query_one("SELECT jsonb_array_length(grade_decisions) FROM course_enrollments WHERE id = $1::text::uuid", &[&other_enrollment]).await.unwrap().get::<_, i32>(0), 1);
        tx.rollback().await.unwrap();
    }
}
