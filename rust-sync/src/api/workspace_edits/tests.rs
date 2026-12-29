use super::*;
use crate::{access, catalog, writes};
use axum::http::HeaderValue;

fn headers(grant: &Grant, id: &str) -> HeaderMap {
    let mut headers = HeaderMap::new();
    let mut scope = grant.view();
    scope["create"] = json!(true);
    headers.insert(SCOPE, HeaderValue::from_str(&scope.to_string()).unwrap());
    headers.insert("x-edit-id", HeaderValue::from_str(id).unwrap());
    headers.insert(
        "x-edit-time",
        HeaderValue::from_static("2026-12-19T13:00:00.000Z"),
    );
    headers
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn receipt_precedes_revision_checks_and_binds_the_original_writer_and_payload() {
    let url = crate::test_support::database_url();
    let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let tx = client.transaction().await.unwrap();
    let ids=tx.query_one("SELECT gen_random_uuid()::text,gen_random_uuid()::text,gen_random_uuid()::text,gen_random_uuid()::text",&[]).await.unwrap();
    let admin: &str = ids.get(0);
    let teacher: &str = ids.get(1);
    let course: &str = ids.get(2);
    let request_id: &str = ids.get(3);
    for (subject, role) in [(admin, "administrator"), (teacher, "teacher")] {
        tx.execute(r#"INSERT INTO neon_auth."user" (id,name,email) VALUES ($1::text::uuid,'Original name',$1 || '@example.test')"#,&[&subject]).await.unwrap();
        tx.execute("INSERT INTO teachers (id,auth_user_id,name,access_mode) VALUES ($1::text::uuid,$1,'Staff','read_write')",&[&subject]).await.unwrap();
        tx.execute(
            "INSERT INTO app_accounts (auth_user_id,role,teacher_id) VALUES ($1,$2,$1::text::uuid)",
            &[&subject, &role],
        )
        .await
        .unwrap();
    }
    let grant = access::load(&tx, admin).await.unwrap().unwrap();
    let other = access::load(&tx, teacher).await.unwrap().unwrap();
    let h = headers(&grant, request_id);
    let path = "/api/admin/courses";
    let input = json!({"id":course,"name":"Offline course"});
    assert!(matches!(
        replay(&tx, &h, teacher, &other, path, &input).await,
        Err(Error::Forbidden)
    ));
    assert!(matches!(
        replay(
            &tx,
            &headers(&other, request_id),
            teacher,
            &other,
            path,
            &input
        )
        .await,
        Err(Error::Forbidden)
    ));
    assert!(matches!(
        replay(&tx, &h, admin, &grant, "/api/admin/accounts/grant", &input).await,
        Err(Error::Invalid)
    ));
    assert!(
        replay(&tx, &h, admin, &grant, path, &input)
            .await
            .unwrap()
            .is_none()
    );
    catalog::apply(&tx, path, admin, input.clone())
        .await
        .unwrap();
    let old_wire_input = json!([
        "ashbal.workspace.v1",
        admin,
        serde_json::from_slice::<Value>(h[SCOPE].as_bytes()).unwrap(),
        path,
        &input,
        Value::Null,
        h["x-edit-time"].to_str().unwrap()
    ])
    .to_string();
    let matches_legacy: bool = tx
        .query_one(
            "SELECT fingerprint = encode(sha256(convert_to($2,'UTF8')),'hex')
         FROM grade_sync_receipts WHERE request_id = $1::text::uuid",
            &[&request_id, &old_wire_input],
        )
        .await
        .unwrap()
        .get(0);
    assert!(matches_legacy);
    let duplicate = replay(&tx, &h, admin, &grant, path, &input)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(duplicate["replayed"], true);
    let revision = duplicate["revision"].as_str().unwrap();
    writes::check_revisions(&tx, path, &input, revision)
        .await
        .unwrap();
    assert!(matches!(
        writes::check_revisions(&tx, path, &input, "9999999999999").await,
        Err(Error::Conflict)
    ));
    let changed = json!({"id":course,"name":"Different"});
    assert!(matches!(
        replay(&tx, &h, admin, &grant, path, &changed).await,
        Err(Error::Conflict)
    ));
    let mut changed_base = h.clone();
    changed_base.insert("x-edit-base", HeaderValue::from_static("0"));
    assert!(matches!(
        replay(&tx, &changed_base, admin, &grant, path, &input).await,
        Err(Error::Conflict)
    ));
    let mut changed_time = h.clone();
    changed_time.insert(
        "x-edit-time",
        HeaderValue::from_static("2026-12-19T13:00:00Z"),
    );
    assert!(matches!(
        replay(&tx, &changed_time, admin, &grant, path, &input).await,
        Err(Error::Conflict)
    ));
    let name = json!({"name":"New","previousName":"Original name"});
    assert!(matches!(
        replay(&tx, &h, admin, &grant, "/api/me/profile", &name).await,
        Err(Error::Conflict)
    ));
    rename(&tx, admin, &name).await.unwrap();
    assert!(matches!(
        rename(
            &tx,
            admin,
            &json!({"name":"Stale","previousName":"Original name"})
        )
        .await,
        Err(Error::Conflict)
    ));
    assert!(matches!(
        rename(
            &tx,
            admin,
            &json!({"name":"Extra","previousName":"New","role":"administrator"})
        )
        .await,
        Err(Error::Invalid)
    ));
    let unchanged: String = tx
        .query_one(
            r#"SELECT name FROM neon_auth."user" WHERE id=$1::text::uuid"#,
            &[&teacher],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(unchanged, "Original name");
    tx.rollback().await.unwrap();
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn materials_keep_the_local_date_and_group_assignments_check_every_original_revision() {
    let url = crate::test_support::database_url();
    let (mut client, connection) = tokio_postgres::connect(&url, tokio_postgres::NoTls)
        .await
        .unwrap();
    tokio::spawn(async move { connection.await.unwrap() });
    let tx = client.transaction().await.unwrap();
    let ids: Vec<String> = tx
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,11))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let (admin, course, first, second) = (&ids[0], &ids[1], &ids[2], &ids[3]);
    tx.execute(
        r#"INSERT INTO neon_auth."user" (id,name,email)
           VALUES ($1::text::uuid,'Staff',$1 || '@example.test')"#,
        &[admin],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO teachers (id,auth_user_id,name,access_mode)
         VALUES ($1::text::uuid,$1,'Staff','read_write')",
        &[admin],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO app_accounts (auth_user_id,role,teacher_id)
         VALUES ($1,'administrator',$1::text::uuid)",
        &[admin],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO courses(id,name) VALUES($1::text::uuid,'Local group')",
        &[course],
    )
    .await
    .unwrap();
    for (student, enrollment) in [(first, &ids[4]), (second, &ids[5])] {
        tx.execute(
            "INSERT INTO students(id,name,active) VALUES ($1::text::uuid,'Synthetic',true)",
            &[student],
        )
        .await
        .unwrap();
        tx.execute(
            "INSERT INTO course_enrollments(id,course_id,student_id)
             VALUES ($1::text::uuid,$2::text::uuid,$3::text::uuid)",
            &[enrollment, course, student],
        )
        .await
        .unwrap();
    }
    let grant = access::load(&tx, admin).await.unwrap().unwrap();
    let mut scope = grant.view();
    scope["receivedOn"] = json!("2026-03-07");
    let mut h = headers(&grant, &ids[6]);
    h.insert(SCOPE, HeaderValue::from_str(&scope.to_string()).unwrap());
    let path = "/api/admin/enrollments/materials";
    let input = json!({"id":ids[4],"item":"folder","received":true});
    assert!(
        replay(&tx, &h, admin, &grant, path, &input)
            .await
            .unwrap()
            .is_none()
    );
    catalog::apply(&tx, path, admin, input.clone())
        .await
        .unwrap();
    let row=tx.query_one(
        "SELECT folder_received_on::text,edit_xid::text FROM course_enrollments WHERE id=$1::text::uuid",
        &[&ids[4]],
    ).await.unwrap();
    assert_eq!(row.get::<_, String>(0), "2026-03-07");
    let revision: String = row.get(1);
    let saved = replay(&tx, &h, admin, &grant, path, &input)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(saved["revision"], revision);
    scope["receivedOn"] = json!("2026-03-08");
    h.insert(SCOPE, HeaderValue::from_str(&scope.to_string()).unwrap());
    assert!(matches!(
        replay(&tx, &h, admin, &grant, path, &input).await,
        Err(Error::Conflict)
    ));

    let path = "/api/groups/enrollments";
    let input = json!({"courseId":course,"studentIds":[first,second],"groupId":null});
    let valid = format!("{revision},{revision}");
    let stale = format!("{revision},0");
    for (id, base, expected) in [
        (&ids[7], valid.as_str(), None),
        (&ids[8], stale.as_str(), Some("stale")),
        (&ids[9], revision.as_str(), Some("short")),
    ] {
        let mut h = headers(&grant, id);
        h.insert(
            SCOPE,
            HeaderValue::from_str(&grant.view().to_string()).unwrap(),
        );
        h.insert("x-edit-base", HeaderValue::from_str(base).unwrap());
        let result = replay(&tx, &h, admin, &grant, path, &input).await;
        match expected {
            None => assert!(result.unwrap().is_none()),
            Some("stale") => assert!(matches!(result, Err(Error::Conflict))),
            _ => assert!(matches!(result, Err(Error::Invalid))),
        }
    }
    tx.rollback().await.unwrap();
}
