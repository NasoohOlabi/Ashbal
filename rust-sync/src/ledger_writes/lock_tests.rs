use std::time::Duration;

use serde_json::json;
use tokio::time::timeout;
use tokio_postgres::{Client, NoTls, Transaction};

use super::{apply, correct, lock_event_ids, lock_students};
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
