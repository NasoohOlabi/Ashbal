use crate::{access::Grant, ledger, writes::Error};
use serde_json::{Value, json};
use tokio_postgres::Transaction;

// Complete pages arrive newest first. Only adjacent history establishes a direction:
// starting a different section should not inherit the direction of a distant page.
fn suggested_page(pages: &[i32]) -> Option<i32> {
    let (&latest, earlier) = pages.split_first()?;
    let step = if latest == 604 || (latest > 1 && earlier.first() == Some(&(latest + 1))) {
        -1
    } else {
        1
    };
    let mut complete = [false; 605];
    for &page in pages {
        complete[page as usize] = true;
    }
    for direction in [step, -step] {
        let mut page = latest + direction;
        while (1..=604).contains(&page) {
            if !complete[page as usize] {
                return Some(page);
            }
            page += direction;
        }
    }
    None
}

pub(crate) async fn read(tx: &Transaction<'_>, grant: &Grant, query: &str) -> Result<Value, Error> {
    let mut kind = None;
    let mut before = None;
    let mut course = None;
    let mut scope = None;
    for (key, value) in url::form_urlencoded::parse(query.as_bytes()) {
        match key.as_ref() {
            "kind"
                if kind.is_none()
                    && matches!(value.as_ref(), "pages" | "manual" | "cst" | "homework") =>
            {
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
            "course" if course.is_none() && ledger::valid_uuid(&value) => {
                course = Some(value.into_owned());
            }
            "scope" if scope.is_none() && matches!(value.as_ref(), "mine" | "active" | "self") => {
                scope = Some(value);
            }
            _ => return Err(Error::Invalid),
        }
    }
    let kind = kind.ok_or(Error::Invalid)?;
    let student = grant.is_student();
    if student != (scope.as_deref() == Some("self")) {
        return Err(Error::Forbidden);
    }
    let course = course.ok_or(Error::Invalid)?;
    if student && tx.query_opt(
        "SELECT 1 FROM course_enrollments e JOIN courses c ON c.id=e.course_id
         WHERE e.student_id=$1::text::uuid AND e.course_id=$2::text::uuid AND e.active AND c.visible_to_parents
         FOR SHARE OF c",
        &[&grant.id(), &course],
    ).await?.is_none() {
        return Err(Error::Forbidden);
    }
    // Sequence is the server's immutable order; the extra row establishes continuation.
    let homework = if kind == "homework" || (student && before.is_none()) {
        crate::homework::installed(tx).await?
    } else {
        false
    };
    let rows = if kind == "homework" && !homework {
        Vec::new()
    } else if kind == "homework" {
        tx.query(
            "SELECT o.id::text,s.id::text,s.name,
              jsonb_build_object('date',o.report_on,'points',CASE WHEN $7 THEN o.personal_points ELSE o.official_points END,
                'label',v.rubric->'label'),o.receipt_sequence,NULL::text,NULL::text,s.first_name,s.last_name
            FROM homework_occurrences o JOIN course_enrollments ce ON ce.id=o.enrollment_id
            JOIN students s ON s.id=ce.student_id JOIN courses c ON c.id=ce.course_id
            JOIN homework_versions v ON v.program_id=o.program_id AND v.version=o.version
            WHERE c.points_enabled AND o.receipt_sequence IS NOT NULL
              AND ($4::bigint IS NULL OR o.receipt_sequence<$4)
              AND c.id=$5::text::uuid
              AND (NOT $6 OR s.active)
              AND CASE WHEN $7 THEN s.id=$2::text::uuid AND o.answers<>'{}'
                ELSE ($1 OR homework_reviewer(ce)=$2::text::uuid) AND o.official_answers<>'{}' END
              AND $3::text='homework'
            ORDER BY o.receipt_sequence DESC LIMIT 101",
            &[&(grant.is_admin() && scope.as_deref()!=Some("mine")), &grant.id(),
              &kind, &before, &course, &(scope.as_deref()==Some("active")), &student],
        ).await?
    } else {
        tx
        .query(
            r#"
        WITH candidates AS (
          SELECT e.*, s.name AS student_name
          FROM events e JOIN students s ON s.id=e.student_id
          LEFT JOIN groups g ON g.id=s.group_id
          WHERE CASE WHEN $7::boolean THEN e.student_id=$2::text::uuid
            ELSE ($1::boolean OR (s.active AND COALESCE(g.teacher_id,s.teacher_id)=$2::text::uuid)) END
            AND (NOT $6::boolean OR s.active)
            AND (($3='pages' AND (e.payload->>'kind' IN ('memorization','memorization_correction') OR (e.payload->>'kind'='memorization_receipt' AND e.payload ? 'verses')))
              OR ($3='manual' AND e.payload->>'kind'='manual_points')
              OR ($3='cst' AND e.payload->>'kind'='cst'))
        ), effective AS (
          SELECT DISTINCT ON (student_id, payload->>'page') * FROM candidates
          WHERE $3='pages' AND payload ? 'page' ORDER BY student_id, payload->>'page', sequence DESC
        ), selected AS (
          SELECT * FROM effective WHERE payload->>'removed' IS DISTINCT FROM 'true' AND payload->>'partial' IS DISTINCT FROM 'true'
          UNION ALL SELECT * FROM candidates WHERE $3 <> 'pages' OR payload->>'kind'='memorization_receipt'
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
                AND (NOT $7 OR previous.enrollment_id IS NULL OR EXISTS (
                  SELECT FROM course_enrollments pe JOIN courses pc ON pc.id=pe.course_id
                  WHERE pe.id=previous.enrollment_id AND pc.visible_to_parents))
            ) SELECT teacher_id FROM origin ORDER BY depth DESC LIMIT 1), e.teacher_id)),
          public.ashbal_student_name_qualifier(s.id, s.name, s.first_name, s.last_name, s.father_name, s.birth_year), s.first_name, s.last_name
        FROM selected e JOIN students s ON s.id=e.student_id
        LEFT JOIN course_enrollments ce ON ce.id=e.enrollment_id
        LEFT JOIN courses c ON c.id=ce.course_id
        WHERE (NOT $7 OR c.points_enabled)
          AND ($4::bigint IS NULL OR e.sequence < $4)
          AND ce.course_id=$5::text::uuid
        ORDER BY e.sequence DESC LIMIT 101
    "#,
            &[
                &(grant.all_students() && scope.as_deref() != Some("mine")),
                &grant.id(),
                &kind,
                &before,
                &course,
                &(scope.as_deref() == Some("active")),
                &student,
            ],
        )
        .await?
    };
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
        let mut record = json!({"id":row.get::<_,String>(0),"studentId":row.get::<_,String>(1),"studentName":row.get::<_,String>(2),"date":day,"teacherName":row.get::<_,Option<String>>(5),"firstName":row.get::<_,Option<String>>(7),"lastName":row.get::<_,Option<String>>(8)});
        if let Some(qualifier) = row.get::<_, Option<String>>(6) {
            record["nameQualifier"] = json!(qualifier);
        }
        let object = record.as_object_mut().unwrap();
        match kind.as_str() {
            "pages" => {
                if let Some(verses) = payload.get("verses") {
                    object.insert("verses".into(), verses.clone());
                } else if let Some(page) = payload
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
            "homework" => {
                object.insert("points".into(), payload["points"].clone());
                object.insert("label".into(), payload["label"].clone());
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
    let mut result = json!({"records": records, "nextBefore": next});
    if student && before.is_none() {
        let homework_points = if homework {
            "(SELECT COALESCE(sum(o.personal_points),0)
              FROM homework_occurrences o JOIN course_enrollments en ON en.id=o.enrollment_id
              JOIN courses hc ON hc.id=en.course_id AND hc.points_enabled
              WHERE en.student_id=$1::text::uuid AND hc.id=$2::text::uuid)"
        } else {
            "0::bigint"
        };
        let row = tx.query_one(&format!(r#"
            WITH entries AS (
              SELECT payload, enrollment_id, sequence FROM events
              WHERE student_id=$1::text::uuid AND payload->>'kind' IN
                ('memorization','memorization_correction','manual_points','cst')
            ), effective AS (
              SELECT DISTINCT ON (payload->>'page') payload,enrollment_id FROM entries
              WHERE payload ? 'page' ORDER BY payload->>'page', sequence DESC
            ), items AS (
              SELECT * FROM effective WHERE payload->>'removed' IS DISTINCT FROM 'true'
                AND payload->>'partial' IS DISTINCT FROM 'true'
              UNION ALL SELECT payload,enrollment_id FROM entries WHERE payload->>'kind' IN ('manual_points','cst')
            )
            SELECT count(*) FILTER (WHERE payload ? 'page'),
              count(*) FILTER (WHERE payload->>'kind'='cst'),
              COALESCE(sum(CASE WHEN payload->>'kind'='manual_points' AND payload->>'points' ~ '^[0-9]+$'
                THEN (payload->>'points')::numeric ELSE 0 END),0)::float8,
              {homework_points}
            FROM items i LEFT JOIN course_enrollments ce ON ce.id=i.enrollment_id
            LEFT JOIN courses c ON c.id=ce.course_id
            WHERE c.points_enabled
              AND ce.course_id=$2::text::uuid
        "#), &[&grant.id(), &course]).await?;
        result["summary"] = json!({"pages":row.get::<_,i64>(0),"assessments":row.get::<_,i64>(1),"manual":row.get::<_,f64>(2)});
        if homework {
            result["summary"]["homework"] = json!(row.get::<_, i64>(3));
        }
        let pages = crate::memorization::student_completed_pages(tx, grant.id()).await?;
        result["summary"]["suggestedPage"] = json!(suggested_page(&pages));
    }
    Ok(result)
}

pub(crate) async fn course_tally(tx: &Transaction<'_>, course_id: &str) -> Result<Value, Error> {
    let homework = if crate::homework::installed(tx).await? {
        "SELECT o.enrollment_id,sum(o.official_points) AS points
         FROM homework_occurrences o JOIN members m ON m.id=o.enrollment_id
         JOIN courses c ON c.id=$1::text::uuid AND c.points_enabled GROUP BY o.enrollment_id"
    } else {
        "SELECT NULL::uuid AS enrollment_id, 0::bigint AS points WHERE false"
    };
    let rows = tx.query(&format!(r#"
        WITH members AS (
          SELECT e.id, e.student_id, e.level, s.name, s.first_name, s.last_name, s.group_id, s.father_name, s.birth_year
          FROM course_enrollments e JOIN students s ON s.id=e.student_id
          WHERE e.course_id=$1::text::uuid
          UNION ALL
          SELECT ashbal_provisional_enrollment(c.id,s.id), s.id, ''::text, s.name, s.first_name, s.last_name, s.group_id, s.father_name, s.birth_year
          FROM students s JOIN courses c ON c.id=$1::text::uuid
          WHERE s.active AND c.open AND NOT c.requires_enrollment
            AND NOT EXISTS (SELECT 1 FROM course_enrollments e WHERE e.course_id=c.id AND e.student_id=s.id)
        ), effective AS (
          SELECT DISTINCT ON (e.student_id, (e.payload->>'page')::int)
            e.student_id, e.enrollment_id, e.payload
          FROM events e JOIN members m ON m.student_id=e.student_id
          WHERE e.payload->>'kind' IN ('memorization','memorization_correction')
          ORDER BY e.student_id, (e.payload->>'page')::int, e.sequence DESC
        ), pages AS (
          SELECT enrollment_id, count(*) AS count FROM effective
          WHERE payload->>'removed' IS DISTINCT FROM 'true' AND payload->>'partial' IS DISTINCT FROM 'true' GROUP BY enrollment_id
        ), points AS (
          SELECT e.enrollment_id,
            sum(CASE WHEN e.payload->>'kind'='manual_points' AND (e.payload->>'points') ~ '^[0-9]+$'
              THEN (e.payload->>'points')::numeric ELSE 0 END) AS manual,
            count(*) FILTER (WHERE e.payload->>'kind'='cst') AS assessments
          FROM events e JOIN members m ON m.id=e.enrollment_id AND m.student_id=e.student_id
          WHERE e.payload->>'kind' IN ('manual_points','cst') GROUP BY e.enrollment_id
        ), homework AS (
          {homework}
        )
        SELECT m.student_id::text, COALESCE(m.first_name,m.name), COALESCE(m.last_name,''),
          COALESCE(m.level,''), COALESCE(p.count,0), COALESCE(q.manual,0)::float8, COALESCE(q.assessments,0), COALESCE(g.name,''),
          public.ashbal_student_name_qualifier(m.student_id, m.name, m.first_name, m.last_name, m.father_name, m.birth_year),
          COALESCE(h.points,0)
        FROM members m LEFT JOIN groups g ON g.id=m.group_id LEFT JOIN pages p ON p.enrollment_id=m.id
        LEFT JOIN points q ON q.enrollment_id=m.id LEFT JOIN homework h ON h.enrollment_id=m.id
    "#), &[&course_id]).await?;
    let students: Vec<_> = rows
        .iter()
        .map(|row| {
            let mut student = json!({
                "studentId": row.get::<_,String>(0), "firstName": row.get::<_,String>(1),
                "lastName": row.get::<_,String>(2), "level": row.get::<_,String>(3),
                "pages": row.get::<_,i64>(4), "manualPoints": row.get::<_,f64>(5),
                "assessments": row.get::<_,i64>(6), "groupName": row.get::<_,String>(7),
                "homeworkPoints": row.get::<_,i64>(9)
            });
            if let Some(qualifier) = row.get::<_, Option<String>>(8) {
                student["nameQualifier"] = json!(qualifier);
            }
            student
        })
        .collect();
    Ok(json!({"students": students}))
}

#[test]
fn suggestion_follows_the_latest_run_of_complete_pages() {
    assert_eq!(suggested_page(&[]), None);
    assert_eq!(suggested_page(&[604]), Some(603));
    assert_eq!(suggested_page(&[603, 604]), Some(602));
    assert_eq!(suggested_page(&[604, 603]), Some(602));
    assert_eq!(suggested_page(&[582]), Some(583));
    assert_eq!(suggested_page(&[582, 603, 604]), Some(583));
    assert_eq!(suggested_page(&[420, 421, 419]), Some(418));
    assert_eq!(suggested_page(&[1, 2]), Some(3));
    assert_eq!(suggested_page(&(1..=604).collect::<Vec<_>>()), None);
}

#[tokio::test]
#[ignore = "requires migrated disposable PostgreSQL"]
async fn internal_courses_do_not_influence_student_achievements_or_suggestions() {
    let (mut client, connection) =
        tokio_postgres::connect(&crate::test_support::database_url(), tokio_postgres::NoTls)
            .await
            .unwrap();
    tokio::spawn(connection);
    let tx = client.transaction().await.unwrap();
    let student: String = tx.query_one(
        "INSERT INTO students(id,name) VALUES(gen_random_uuid(),'Synthetic Pupil') RETURNING id::text",
        &[],
    ).await.unwrap().get(0);
    let teacher: String = tx.query_one(
        "INSERT INTO teachers(id,auth_user_id,name,access_mode)
         VALUES(gen_random_uuid(),gen_random_uuid()::text,'Synthetic Teacher','read_write') RETURNING id::text",
        &[],
    ).await.unwrap().get(0);
    tx.execute(
        "INSERT INTO app_accounts(auth_user_id,role,student_id) VALUES($1,'student',$1::text::uuid)",
        &[&student],
    ).await.unwrap();
    let grant = crate::access::load(&tx, &student).await.unwrap().unwrap();
    let mut courses = Vec::new();
    for (visible, page) in [(true, 20), (false, 21)] {
        let course: String = tx
            .query_one(
                "INSERT INTO courses(id,name,visible_to_parents)
             VALUES(gen_random_uuid(),gen_random_uuid()::text,$1) RETURNING id::text",
                &[&visible],
            )
            .await
            .unwrap()
            .get(0);
        let enrollment: String = tx
            .query_one(
                "INSERT INTO course_enrollments(id,course_id,student_id)
             VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid) RETURNING id::text",
                &[&course, &student],
            )
            .await
            .unwrap()
            .get(0);
        for payload in [
            json!({"kind":"memorization","page":page,"memorizedOn":"2026-01-01"}),
            json!({"kind":"cst","date":"2026-01-01","sabr":course}),
        ] {
            tx.execute(
                "INSERT INTO events(id,teacher_id,student_id,enrollment_id,actor,client_time,payload)
                 VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,$3::text::uuid,'Test',now(),$4)",
                &[&teacher,&student,&enrollment,&payload],
            ).await.unwrap();
        }
        courses.push(course);
    }
    let achievements = crate::memorization::achievements(&tx, &student)
        .await
        .unwrap();
    assert_eq!(achievements["pages"], json!([20]));
    assert_eq!(
        achievements["assessments"],
        json!([{"date":"2026-01-01","mark":"","sabr":courses[0]}])
    );
    let request = |course: &str| format!("kind=pages&scope=self&course={course}");
    let visible = read(&tx, &grant, &request(&courses[0])).await.unwrap();
    assert_eq!(visible["summary"]["suggestedPage"], 21);
    assert!(matches!(
        read(&tx, &grant, &request(&courses[1])).await,
        Err(Error::Forbidden)
    ));
    tx.rollback().await.unwrap();
}
