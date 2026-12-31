use std::time::Duration;

use serde_json::json;
use tokio::time::timeout;
use tokio_postgres::{Client, NoTls, Transaction};

use super::{
    CORRECTION_LOCK_SQL, CORRECTION_READ_SQL, apply, correct, lock_event_ids, lock_students,
    version,
};
use crate::{access, qr_scan, writes::Error};

async fn connect(url: &str) -> Client {
    let (client, connection) = tokio_postgres::connect(url, NoTls).await.unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    client
}

async fn lock_batch_in_order(tx: Transaction<'_>, students: &[&str]) {
    lock_event_ids(&tx, students).await.unwrap();
    lock_students(&tx, students).await.unwrap();
    tx.commit().await.unwrap();
}

fn reversal(id: &str, target: &str) -> serde_json::Value {
    let time = "2026-03-11T04:00:00.000Z";
    json!({"id":id,"actor":"Reviewer","clientTime":time,"receivedAt":time,
           "payload":{"kind":"reversal","targetId":target,"reason":"Correction"}})
}

#[test]
fn correction_input_validates_uuid_shape_without_normalizing_case() {
    let id = "11bde415-fbf1-4d4a-9c44-8d1797d720ab";
    for target in [id.to_owned(), id.to_uppercase(), id.replacen('b', "B", 1)] {
        let event = crate::ledger::decode_input(&reversal(id, &target)).unwrap();
        assert_eq!(event["payload"]["targetId"], target);
    }
    for target in ["not-a-uuid", &id.replace('-', ""), &format!("{{{id}}}")] {
        assert!(crate::ledger::decode_input(&reversal(id, target)).is_err());
    }
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn corrections_match_exact_targets_and_lock_both_student_references_in_order() {
    let mut client = connect(&crate::test_support::database_url()).await;
    let tx = client.transaction().await.unwrap();
    let ids: Vec<String> = tx.query_one(
        "SELECT array_agg(id::text ORDER BY id) FROM (SELECT gen_random_uuid() id FROM generate_series(1,7)) ids",
        &[],
    ).await.unwrap().get(0);
    let [admin, last, first, second, other_mark, undo, other_undo] = ids.as_slice() else {
        unreachable!()
    };
    tx.execute(
        "INSERT INTO teachers (id,auth_user_id,name,access_mode) VALUES ($1::text::uuid,$1,'Reviewer','read_write')",
        &[admin],
    ).await.unwrap();
    tx.execute(
        "INSERT INTO app_accounts (auth_user_id,role,teacher_id) VALUES ($1,'administrator',$1::text::uuid)",
        &[admin],
    ).await.unwrap();
    let grant = access::load(&tx, admin).await.unwrap().unwrap();
    // Insert tied names out of UUID order. The inactive row is only in a legacy payload.
    tx.execute(
        "INSERT INTO students (id,name,active) VALUES
         ($1::text::uuid,'Z',true),($2::text::uuid,'A',true),($3::text::uuid,'A',false)",
        &[last, second, first],
    )
    .await
    .unwrap();
    let mark = "a41b4ad2-70ca-4c84-9244-32f24ee6de33";
    for (id, fk, student) in [(mark, last, first), (other_mark.as_str(), second, second)] {
        let payload =
            json!({"kind":"attendance","studentId":student,"date":"2026-03-11","status":"present"});
        tx.execute(
            "INSERT INTO events (id,teacher_id,student_id,actor,client_time,payload)
             VALUES ($1::text::uuid,$2::text::uuid,$3::text::uuid,'Reviewer',now(),$4)",
            &[&id, admin, fk, &payload],
        )
        .await
        .unwrap();
    }

    let lock_sql = format!("SELECT id::text FROM ({CORRECTION_LOCK_SQL}) locked");
    let upper = mark.to_uppercase();
    let compact = mark.replace('-', "");
    let misses = vec!["invalid", &upper, &compact, admin.as_str()];
    for sql in [lock_sql.as_str(), CORRECTION_READ_SQL] {
        assert!(tx.query(sql, &[&misses]).await.unwrap().is_empty());
    }
    let targets = vec![other_mark.as_str(), mark, mark, "invalid"];
    let locked: Vec<String> = tx
        .query(&lock_sql, &[&targets])
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect();
    assert_eq!(locked, [first, second, last].map(String::as_str));
    let rows = tx.query(CORRECTION_READ_SQL, &[&targets]).await.unwrap();
    assert_eq!(rows.len(), 2);
    for row in rows {
        assert_eq!(
            row.get::<_, bool>("student_active"),
            row.get::<_, &str>("id") == other_mark
        );
    }

    for target in ["invalid", &compact] {
        let input = json!({"events":[reversal(undo,target)]});
        assert!(matches!(
            correct(&tx, &grant, input).await,
            Err(Error::Invalid)
        ));
    }
    for target in [upper.as_str(), admin, mark] {
        let input = json!({"events":[reversal(undo,target)]});
        assert!(matches!(
            correct(&tx, &grant, input).await,
            Err(Error::Forbidden)
        ));
    }
    // Both the payload student and the foreign-key student must be active.
    tx.execute(
        "UPDATE students SET active = (id=$1::text::uuid) WHERE id IN ($1::text::uuid,$2::text::uuid)",
        &[first, last],
    ).await.unwrap();
    let input = json!({"events":[reversal(undo,mark),reversal(other_undo,other_mark)]});
    assert!(matches!(
        correct(&tx, &grant, input.clone()).await,
        Err(Error::Forbidden)
    ));
    tx.execute(
        "UPDATE students SET active=true WHERE id=$1::text::uuid",
        &[last],
    )
    .await
    .unwrap();
    assert_eq!(
        correct(&tx, &grant, input).await.unwrap(),
        json!({"saved":2})
    );
    tx.rollback().await.unwrap();
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn overlapping_student_batches_and_request_ids_lock_in_order() {
    let url = crate::test_support::database_url();
    let (mut first, mut second) = tokio::join!(connect(&url), connect(&url));
    let ids: Vec<String> = first
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,2))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let a = ids[0].as_str();
    let b = ids[1].as_str();
    let a_upper = a.to_ascii_uppercase();
    let first_tx = first.transaction().await.unwrap();
    let second_tx = second.transaction().await.unwrap();
    lock_students(&first_tx, &[a, a]).await.unwrap();
    let legacy_barrier: bool = second_tx
        .query_one(
            "SELECT pg_try_advisory_xact_lock(hashtextextended('attendance-ledger', 0))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    assert!(!legacy_barrier);
    let previous_student_lock: bool = second_tx
        .query_one(
            "SELECT pg_try_advisory_xact_lock((key >> 32)::int, ((key << 32) >> 32)::int)
             FROM (SELECT hashtextextended($1::text::uuid::text, 0) & 9223372036854775807 AS key) lock_key",
            &[&a_upper],
        )
        .await.unwrap().get(0);
    assert!(!previous_student_lock);
    // The same UUID can identify a student and an unrelated request.
    lock_event_ids(&second_tx, &[a]).await.unwrap();
    second_tx
        .batch_execute("SET LOCAL lock_timeout = '250ms'")
        .await
        .unwrap();
    let result = lock_students(&second_tx, &[&a_upper]).await;
    assert!(matches!(result, Err(Error::Other(error)) if error
        .downcast_ref::<tokio_postgres::Error>()
        .and_then(tokio_postgres::Error::code)
        .is_some_and(|code| code.code() == "55P03")));
    second_tx.rollback().await.unwrap();
    first_tx.commit().await.unwrap();

    let first_tx = first.transaction().await.unwrap();
    let second_tx = second.transaction().await.unwrap();
    let first_order = [a, b];
    let second_order = [b, a];
    timeout(Duration::from_secs(5), async {
        tokio::join!(
            lock_batch_in_order(first_tx, &first_order),
            lock_batch_in_order(second_tx, &second_order),
        );
    })
    .await
    .expect("overlapping batches should finish in either input order");
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn a_pending_mark_blocks_its_correction_and_allows_an_unrelated_qr_scan() {
    let url = crate::test_support::database_url();
    let (mut first, mut second) = tokio::join!(connect(&url), connect(&url));
    let ids: Vec<String> = first
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,7))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let [writer, reviewer, course, student, unrelated, mark, reversal] = ids.as_slice() else {
        unreachable!()
    };
    let staff = vec![writer, reviewer];
    let students = vec![student, unrelated];
    first
        .execute(
            "INSERT INTO teachers (id, auth_user_id, name, access_mode)
                   SELECT id::uuid,id,id,'read_write' FROM unnest($1::text[]) AS ids(id)",
            &[&staff],
        )
        .await
        .unwrap();
    first
        .execute(
            "INSERT INTO app_accounts (auth_user_id, role, teacher_id)
                   SELECT id,'administrator',id::uuid FROM unnest($1::text[]) AS ids(id)",
            &[&staff],
        )
        .await
        .unwrap();
    first
        .execute(
            "INSERT INTO students (id, name)
                   SELECT id::uuid,id FROM unnest($1::text[]) AS ids(id)",
            &[&students],
        )
        .await
        .unwrap();
    first
        .execute(
            "INSERT INTO courses (id, name, requires_enrollment) VALUES ($1::text::uuid,'Attendance lock test',false)",
            &[course],
        )
        .await
        .unwrap();
    let enrollment: String = first
        .query_one(
            "SELECT ashbal_provisional_enrollment($1::text::uuid,$2::text::uuid)::text",
            &[course, student],
        )
        .await
        .unwrap()
        .get(0);
    let date = "2026-03-11";
    let time = "2026-03-11T04:00:00.000Z";
    let attendance = json!({"kind":"attendance","studentId":student,"enrollmentId":enrollment,"date":date,"status":"present"});
    let event =
        json!({"id":mark,"actor":writer,"clientTime":time,"receivedAt":time,"payload":attendance});
    let correction = json!({"id":reversal,"actor":reviewer,"clientTime":time,"receivedAt":time,"payload":{"kind":"reversal","targetId":mark,"reason":"Concurrent correction"}});

    let first_tx = first.transaction().await.unwrap();
    let writer_grant = access::load(&first_tx, writer).await.unwrap().unwrap();
    let result = apply(
        &first_tx,
        "/api/attendance/sync",
        writer,
        &writer_grant,
        json!({"accountId":writer,"records":[{"event":event,"expectedEventId":null}]}),
    )
    .await
    .unwrap();
    assert_eq!(result["outcomes"][0]["kind"], "saved");

    let acknowledgement = apply(
        &first_tx,
        "/api/events",
        writer,
        &writer_grant,
        json!({"events":[event], "returnMinimal":true}),
    )
    .await
    .unwrap();
    assert_eq!(acknowledgement, json!({"saved":1}));
    let scan_tx = second.transaction().await.unwrap();
    let reviewer_grant = access::load(&scan_tx, reviewer).await.unwrap().unwrap();
    assert!(
        timeout(
            Duration::from_secs(5),
            qr_scan::approve(&scan_tx, &reviewer_grant, course, date, unrelated)
        )
        .await
        .expect("another student can be marked while the first write is uncommitted")
        .unwrap()
    );
    scan_tx.commit().await.unwrap();

    let review_tx = second.transaction().await.unwrap();
    let reviewer_grant = access::load(&review_tx, reviewer).await.unwrap().unwrap();
    let input = json!({"events":[correction]});
    {
        let pending = correct(&review_tx, &reviewer_grant, input.clone());
        tokio::pin!(pending);
        assert!(
            timeout(Duration::from_millis(250), &mut pending)
                .await
                .is_err()
        );
        first_tx.commit().await.unwrap();
        let result = timeout(Duration::from_secs(5), pending)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(result["saved"], 1);
    }
    assert!(
        super::sync_version(&review_tx, &attendance)
            .await
            .unwrap()
            .is_null()
    );
    review_tx.commit().await.unwrap();

    let retry_tx = second.transaction().await.unwrap();
    let reviewer_grant = access::load(&retry_tx, reviewer).await.unwrap().unwrap();
    let retry = correct(&retry_tx, &reviewer_grant, input).await.unwrap();
    assert_eq!(retry["saved"], 1);
    retry_tx.commit().await.unwrap();

    let ordered: Vec<String> = first
        .query(
            "SELECT id::text FROM events WHERE student_id=$1::text::uuid ORDER BY sequence",
            &[student],
        )
        .await
        .unwrap()
        .iter()
        .map(|row| row.get(0))
        .collect();
    assert_eq!(ordered, [mark.clone(), reversal.clone()]);

    first
        .execute(
            "DELETE FROM events WHERE student_id::text=ANY($1)",
            &[&students],
        )
        .await
        .unwrap();
    first
        .execute(
            "DELETE FROM course_enrollments WHERE course_id=$1::text::uuid",
            &[course],
        )
        .await
        .unwrap();
    first
        .execute("DELETE FROM courses WHERE id=$1::text::uuid", &[course])
        .await
        .unwrap();
    first
        .execute("DELETE FROM students WHERE id::text=ANY($1)", &[&students])
        .await
        .unwrap();
    first
        .execute(
            "DELETE FROM app_accounts WHERE auth_user_id=ANY($1)",
            &[&staff],
        )
        .await
        .unwrap();
    first
        .execute("DELETE FROM teachers WHERE id::text=ANY($1)", &[&staff])
        .await
        .unwrap();
}

#[test]
fn attendance_version_uses_sequence_and_projects_legacy_status_after_reversal() {
    let payload = json!({"kind":"attendance","studentId":"s","enrollmentId":"c","date":"2026-01-12","status":"late"});
    let mark = |id, time, status| {
        let mut mark = payload.clone();
        mark["status"] = json!(status);
        json!({"id":id, "clientTime":time, "payload":mark})
    };
    let correction =
        |id: &str, target: &str| json!({"id":id,"payload":{"kind":"reversal","targetId":target}});
    let early = mark("early", "2026-01-12T19:00:00Z", "late");
    let late = mark("late", "2026-01-12T01:00:00Z", "absent");
    let forward = correction("forward", "early");
    assert_eq!(
        version(&[forward.clone(), early.clone(), late.clone()], &payload),
        json!({"eventId":"late","status":"absent"})
    );
    let events = [
        forward,
        early,
        late,
        correction("undo", "late"),
        correction("undo-correction", "undo"),
    ];
    assert_eq!(
        version(&events, &payload),
        json!({"eventId":"early","status":"present"})
    );
}
