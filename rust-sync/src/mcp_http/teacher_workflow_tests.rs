use super::*;
use crate::telegram_student::{binding, token_prefix};
use axum::body::Body;
use deadpool_postgres::Manager;
use tokio_postgres::NoTls;

const ORIGIN: &str = "http://telegram-memorization.localhost";
const WORKER: &str = "synthetic-telegram-workflow-secret";
const READ: &str = "get_teacher_memorization";
const RECORD: &str = "record_teacher_memorization";
const DAY: &str = "2026-12-12";

fn request(path: &str, bearer: &str, proof: Option<(&str, &str)>, params: Value) -> Request {
    let method = if params.is_null() {
        "tools/list"
    } else {
        "tools/call"
    };
    let mut request = Request::builder()
        .method(Method::POST)
        .uri(path)
        .header(header::HOST, "telegram-memorization.localhost")
        .header(header::AUTHORIZATION, format!("Bearer {bearer}"))
        .header(header::ACCEPT, "application/json, text/event-stream")
        .header(header::CONTENT_TYPE, "application/json");
    if let Some((name, value)) = proof {
        request = request.header(name, value);
    }
    request
        .body(Body::from(
            json!({
                "jsonrpc": "2.0", "id": 1, "method": method,
                "params": if params.is_null() { json!({}) } else { params }
            })
            .to_string(),
        ))
        .unwrap()
}

async fn result(response: Response) -> Value {
    assert_eq!(response.status(), StatusCode::OK);
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 128 * 1024).await.unwrap()).unwrap();
    body["result"].clone()
}

fn text_result(result: &Value) -> Value {
    assert_ne!(result["isError"], true, "{result}");
    serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn teacher_memorization_uses_course_scope_and_exact_ledger_retries() {
    let url = crate::test_support::database_url();
    let pool = Pool::builder(Manager::new(url.parse().unwrap(), NoTls))
        .build()
        .unwrap();
    let db = pool.get().await.unwrap();
    let ids: Vec<String> = db
        .query(
            "SELECT gen_random_uuid()::text FROM generate_series(1,13)",
            &[],
        )
        .await
        .unwrap()
        .into_iter()
        .map(|row| row.get(0))
        .collect();
    let [
        user,
        student,
        outside,
        manual,
        auto,
        enrollment,
        outside_enrollment,
        id,
        overlap,
        other_id,
        correction,
        assessment_id,
        denied_id,
    ] = <[String; 13]>::try_from(ids).unwrap();
    let phone = "+19990000009";
    let phone_token = user.replace('-', "").repeat(2)[..43].to_owned();
    let phone_identifier = format!("{}{user}", token_prefix(&phone_token));
    let browser_token = format!("telegram-test-{user}");
    let resource = format!("{ORIGIN}/mcp");
    db.execute(r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Demo teacher', $1 || '@example.test')"#, &[&user]).await.unwrap();
    db.execute(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid,$1,'Demo teacher','read_write')",
        &[&user],
    )
    .await
    .unwrap();
    db.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id, verified_phone) VALUES ($1,'teacher',$1::text::uuid,$2)", &[&user,&phone]).await.unwrap();
    db.execute(r#"INSERT INTO neon_auth.verification (id,identifier,value,"expiresAt") VALUES (gen_random_uuid(),$1,$2,now()+interval '1 hour')"#, &[&phone_identifier,&binding(&["teacher",&user,phone,&user])]).await.unwrap();
    db.execute(r#"INSERT INTO neon_auth.session ("userId",token,"expiresAt") VALUES ($1::text::uuid,$1,now()+interval '1 hour')"#, &[&user]).await.unwrap();
    db.execute(
        r#"INSERT INTO neon_auth."oauthClient" ("clientId","redirectUris") VALUES ($1,'[]')"#,
        &[&user],
    )
    .await
    .unwrap();
    db.execute(r#"INSERT INTO neon_auth."oauthResource" (identifier,name) VALUES ($1,'Telegram fixture') ON CONFLICT DO NOTHING"#, &[&resource]).await.unwrap();
    db.execute(r#"INSERT INTO neon_auth."oauthAccessToken" (token,"clientId","sessionId","userId",scopes,resources,"createdAt","expiresAt")
        SELECT $1,$2,id,"userId",'["mcp:read","mcp:write"]',jsonb_build_array($3::text),now(),now()+interval '1 hour'
        FROM neon_auth.session WHERE token=$2"#, &[&oauth::hash(browser_token.as_bytes()),&user,&resource]).await.unwrap();
    db.execute("INSERT INTO courses (id,name,requires_enrollment) VALUES ($1::text::uuid,'Demo manual',true),($2::text::uuid,'Demo automatic',false)", &[&manual,&auto]).await.unwrap();
    db.execute("INSERT INTO students (id,name,teacher_id) VALUES ($1::text::uuid,'Assigned',$3::text::uuid),($2::text::uuid,'Outside',NULL)", &[&student,&outside,&user]).await.unwrap();
    db.execute("INSERT INTO course_enrollments (id,course_id,student_id) VALUES ($1::text::uuid,$3::text::uuid,$4::text::uuid),($2::text::uuid,$3::text::uuid,$5::text::uuid)", &[&enrollment,&outside_enrollment,&manual,&student,&outside]).await.unwrap();
    let provisional: String = db
        .query_one(
            "SELECT ashbal_provisional_enrollment($1::text::uuid,$2::text::uuid)::text",
            &[&auto, &student],
        )
        .await
        .unwrap()
        .get(0);

    let phone_call = |params| {
        telegram(
            &pool,
            ORIGIN,
            Some(WORKER),
            request(
                "/api/telegram/teacher-mcp",
                WORKER,
                Some(("x-telegram-grant", &phone_token)),
                params,
            ),
        )
    };
    let oauth_call = |proof: Option<&str>, params| {
        public(
            &pool,
            ORIGIN,
            None,
            Some(WORKER),
            request(
                "/mcp",
                &browser_token,
                proof.map(|value| ("x-telegram-worker-secret", value)),
                params,
            ),
        )
    };
    let has_tool = |list: &Value, name: &str| {
        list["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == name)
    };
    let args = json!({"courseId":manual,"date":DAY});
    let read = json!({"name":READ,"arguments":args});
    assert!(has_tool(
        &result(phone_call(Value::Null).await).await,
        RECORD
    ));
    assert!(has_tool(
        &result(oauth_call(Some(WORKER), Value::Null).await).await,
        RECORD
    ));
    assert!(!has_tool(
        &result(oauth_call(None, Value::Null).await).await,
        RECORD
    ));
    assert_eq!(
        result(oauth_call(Some("invalid-proof"), read.clone()).await).await["isError"],
        true
    );

    let save = |input: Value| json!({"name": RECORD, "arguments": input});
    let pages = json!({"id":id,"studentId":student,"enrollmentId":provisional,"fromPage":596,"toPage":597,"memorizedOn":DAY});
    let recovered = result(phone_call(save(pages.clone())).await).await;
    assert_eq!(text_result(&recovered), json!({"kind":"saved"}));
    let retry = result(oauth_call(Some(WORKER), save(pages.clone())).await).await;
    assert_eq!(text_result(&retry), json!({"kind":"saved"}));
    let automatic =
        result(phone_call(json!({"name": READ, "arguments": {"courseId":auto,"date":DAY}})).await)
            .await;
    assert_eq!(
        text_result(&automatic),
        json!({"recordedEnrollmentIds":[provisional],"pointsPerPage":10})
    );
    let different_day = result(
        phone_call(json!({"name": READ, "arguments": {"courseId":auto,"date":"2026-12-11"}})).await,
    )
    .await;
    assert_eq!(
        text_result(&different_day)["recordedEnrollmentIds"],
        json!([])
    );

    // The overlap is tested against every effective page, even under a different course.
    let overlap_body = json!({"id":overlap,"studentId":student,"enrollmentId":enrollment,"fromPage":597,"toPage":598,"memorizedOn":DAY});
    for body in [overlap_body.clone(), overlap_body] {
        assert_eq!(
            text_result(&result(phone_call(save(body)).await).await),
            json!({"kind":"saved"})
        );
    }
    let saved_pages: Vec<i32> = db
        .query_one(
            "SELECT array_agg((payload->>'page')::int ORDER BY sequence) FROM events
             WHERE student_id::text=$1 AND payload->>'kind'='memorization'",
            &[&student],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(saved_pages, [596, 597, 598]);
    let denied = json!({"id":other_id,"studentId":outside,"enrollmentId":outside_enrollment,"fromPage":1,"toPage":1,"memorizedOn":DAY});
    assert_eq!(
        text_result(&result(phone_call(save(denied)).await).await),
        json!({"kind":"unavailable"})
    );
    let events: i64 = db
        .query_one(
            "SELECT count(*) FROM events WHERE student_id::text=ANY($1)",
            &[&vec![&student, &outside]],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(events, 5);

    let awqaf = "record_awqaf_assessments";
    assert!(has_tool(
        &result(phone_call(Value::Null).await).await,
        awqaf
    ));
    assert!(!has_tool(
        &result(oauth_call(None, Value::Null).await).await,
        awqaf
    ));
    let assessment = json!({"id":assessment_id,"studentId":student,
        "enrollmentId":enrollment,"sabr":"Part 4","mark":"87","date":DAY});
    let denied = json!({"id":denied_id,"studentId":outside,
        "enrollmentId":outside_enrollment,"sabr":"Part 7","mark":"","date":DAY});
    let batch = |records: Value| json!({"name":awqaf,"arguments":{"records":records}});
    let record_count = async || {
        db.query_one(
            "SELECT count(*) FROM events WHERE student_id::text=$1 AND payload->>'kind'='cst'",
            &[&student],
        )
        .await
        .unwrap()
        .get::<_, i64>(0)
    };
    let blocked = result(phone_call(batch(json!([assessment, denied]))).await).await;
    assert_eq!(text_result(&blocked), json!({"saved":0}));
    assert_eq!(record_count().await, 0);
    for _ in 0..2 {
        let saved = result(phone_call(batch(json!([assessment]))).await).await;
        assert_eq!(text_result(&saved), json!({"saved":1}));
    }
    assert_eq!(record_count().await, 1);

    // Credit moved elsewhere supersedes the earlier course hit even on the same day.
    db.execute("INSERT INTO events (id,teacher_id,student_id,enrollment_id,actor,client_time,payload)
        VALUES ($1::text::uuid,$2::text::uuid,$3::text::uuid,$4::text::uuid,$2,now(),$5), (gen_random_uuid(),$2::text::uuid,$3::text::uuid,$4::text::uuid,$2,now(),$6)",
        &[&correction,&user,&student,&enrollment,
          &json!({"kind":"memorization_correction","page":596,"memorizedOn":DAY,"removed":false}),
          &json!({"kind":"memorization_correction","page":597,"memorizedOn":DAY,"removed":true})]).await.unwrap();
    assert_eq!(
        text_result(&result(phone_call(read.clone()).await).await)["recordedEnrollmentIds"],
        json!([enrollment])
    );
    let automatic =
        result(phone_call(json!({"name": READ, "arguments": {"courseId":auto,"date":DAY}})).await)
            .await;
    assert_eq!(text_result(&automatic)["recordedEnrollmentIds"], json!([]));
    db.execute(
        "UPDATE course_enrollments SET active=false WHERE id=$1::text::uuid",
        &[&enrollment],
    )
    .await
    .unwrap();
    assert_eq!(
        text_result(&result(phone_call(read).await).await)["recordedEnrollmentIds"],
        json!([])
    );
    db.execute(
        "UPDATE app_accounts SET active=false WHERE auth_user_id=$1",
        &[&user],
    )
    .await
    .unwrap();
    assert_eq!(
        phone_call(save(pages)).await.status(),
        StatusCode::FORBIDDEN
    );

    db.execute(
        "DELETE FROM events WHERE student_id::text=ANY($1)",
        &[&vec![&student, &outside]],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM course_enrollments WHERE course_id::text=ANY($1)",
        &[&vec![&manual, &auto]],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM students WHERE id::text=ANY($1)",
        &[&vec![&student, &outside]],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM courses WHERE id::text=ANY($1)",
        &[&vec![&manual, &auto]],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM groups WHERE teacher_id=$1::text::uuid",
        &[&user],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM neon_auth.verification WHERE identifier=$1",
        &[&phone_identifier],
    )
    .await
    .unwrap();
    db.execute("DELETE FROM app_accounts WHERE auth_user_id=$1", &[&user])
        .await
        .unwrap();
    db.execute("DELETE FROM teachers WHERE id=$1::text::uuid", &[&user])
        .await
        .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."oauthAccessToken" WHERE "clientId"=$1"#,
        &[&user],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."oauthClient" WHERE "clientId"=$1"#,
        &[&user],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id=$1::text::uuid"#,
        &[&user],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."oauthResource" WHERE identifier=$1"#,
        &[&resource],
    )
    .await
    .unwrap();
}
