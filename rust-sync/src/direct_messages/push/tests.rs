use super::*;

#[test]
fn contact_push_only_contains_a_locale_and_a_destination_kind() {
    let delivery = Delivery::new(VapidKey::generate(), "https://ashbal.example.test").unwrap();
    let browser = webpush::UserAgent::generate();
    let subscription = browser.subscription("https://fcm.googleapis.com/fcm/send/fixture");
    for (review, kind) in [
        (true, "ashbal-contact-review"),
        (false, "ashbal-contact-reply"),
    ] {
        let outbound = delivery
            .contact_request(&subscription, "ar", review)
            .unwrap();
        assert_eq!(outbound.headers()["topic"], kind);
        let decrypted = browser
            .decrypt(outbound.body().unwrap().as_bytes().unwrap())
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&decrypted).unwrap(),
            json!({"kind":kind,"language":"ar"})
        );
    }
}

async fn claims(tx: &Transaction<'_>) -> Vec<Row> {
    tx.query(CONTACT_CLAIM, &[&LEASE.as_secs_f64()])
        .await
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn contact_alerts_recheck_audience_and_stop_after_resolution_or_revocation() {
    let api = crate::api::create(
        &crate::test_support::database_url(),
        "http://127.0.0.1:3100",
        "synthetic-contact-push-test-signing-key".into(),
        None,
    )
    .unwrap();
    let mut db = api.pool().get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let ids: Vec<String> = tx
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,5))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let [student, teacher, admin, other, second_admin] = ids.as_slice() else {
        unreachable!()
    };
    tx.execute(
        r#"INSERT INTO neon_auth."user"(id,name,email)
        SELECT u::uuid, 'Synthetic user', u || '@example.test' FROM unnest($1::text[]) u"#,
        &[&ids],
    )
    .await
    .unwrap();
    tx.execute(
        r#"INSERT INTO neon_auth.session("userId",token,"expiresAt")
        SELECT u::uuid, u, now()+interval '1 hour' FROM unnest($1::text[]) u"#,
        &[&ids],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO teachers(id,auth_user_id,name,access_mode)
        SELECT u::uuid, u, 'Synthetic teacher', 'read_write' FROM unnest($1::text[]) u WHERE u<>$2",
        &[&ids, student],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO students(id,name,teacher_id)
        VALUES($1::text::uuid,'Synthetic student',$2::text::uuid)",
        &[student, teacher],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO app_accounts(auth_user_id,role,teacher_id,student_id) VALUES
        ($1,'student',NULL,$1::text::uuid),($2,'teacher',$2::text::uuid,NULL),
        ($3,'administrator',$3::text::uuid,NULL),($4,'teacher',$4::text::uuid,NULL),
        ($5,'administrator',$5::text::uuid,NULL)",
        &[student, teacher, admin, other, second_admin],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO direct_message_push_subscriptions(endpoint,session_id,p256dh,auth,language)
        SELECT token,id,'fixture','fixture','ar' FROM neon_auth.session WHERE token=ANY($1)",
        &[&ids],
    )
    .await
    .unwrap();
    let thread: String = tx
        .query_one(
            "INSERT INTO contact_threads(requester,student_id)
        VALUES($1::text::uuid,$1::text::uuid) RETURNING id::text",
            &[student],
        )
        .await
        .unwrap()
        .get(0);
    let message: String = tx
        .query_one(
            "INSERT INTO contact_messages(id,thread_id,author,body)
        VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,'Question') RETURNING id::text",
            &[&thread, student],
        )
        .await
        .unwrap()
        .get(0);
    contact_admin::notify(&tx, &thread, &message, false)
        .await
        .unwrap();
    let batch = claims(&tx).await;
    assert_eq!(batch.len(), 3);
    for recipient in [teacher, admin, second_admin] {
        assert!(
            batch
                .iter()
                .any(|r| r.get::<_, &str>("endpoint") == recipient
                    && r.get::<_, bool>("eligible")
                    && r.get::<_, bool>("review"))
        );
    }
    assert!(claims(&tx).await.is_empty());

    // Let a failed provider attempt retry after a reassignment and revocation.
    let expire = "UPDATE direct_message_push_subscriptions SET contact_attempt_at=now()
                  WHERE endpoint=ANY($1)";
    tx.execute(
        "UPDATE students SET teacher_id=$2::text::uuid WHERE id=$1::text::uuid",
        &[student, other],
    )
    .await
    .unwrap();
    tx.execute(
        "UPDATE app_accounts SET active=false WHERE auth_user_id=$1",
        &[second_admin],
    )
    .await
    .unwrap();
    tx.execute(expire, &[&ids]).await.unwrap();
    let batch = claims(&tx).await;
    assert_eq!(batch.len(), 3);
    for row in batch {
        assert_eq!(
            row.get::<_, bool>("eligible"),
            row.get::<_, &str>("endpoint") == admin
        );
    }

    let reply: String = tx
        .query_one(
            "INSERT INTO contact_messages(id,thread_id,author,body,reply_to,operation_id,decision)
            VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,'Answer',
                   $3::text::uuid,gen_random_uuid(),'{}')
            RETURNING id::text",
            &[&thread, admin, &message],
        )
        .await
        .unwrap()
        .get(0);
    contact_admin::notify(&tx, &thread, &reply, true)
        .await
        .unwrap();
    tx.execute(expire, &[&ids]).await.unwrap();
    let batch = claims(&tx).await;
    assert_eq!(batch.len(), 4);
    for row in batch {
        let family = row.get::<_, &str>("endpoint") == student;
        assert_eq!(row.get::<_, bool>("eligible"), family);
        assert_eq!(row.get::<_, bool>("review"), !family);
    }
    tx.execute(
        "UPDATE app_accounts SET active=false WHERE auth_user_id=$1",
        &[student],
    )
    .await
    .unwrap();
    tx.execute(expire, &[&ids]).await.unwrap();
    assert!(
        claims(&tx)
            .await
            .iter()
            .all(|r| !r.get::<_, bool>("eligible"))
    );
    tx.rollback().await.unwrap();
}
