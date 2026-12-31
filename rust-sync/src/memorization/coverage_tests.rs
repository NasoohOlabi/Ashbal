use super::*;

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn individual_surahs_share_a_page_without_double_counting() {
    let url = crate::test_support::database_url();
    let api = crate::api::create(
        &url,
        "http://127.0.0.1:3000",
        "synthetic memorization signing secret".into(),
        None,
    )
    .unwrap();
    let mut db = api.pool().get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let ids: Vec<String> = tx
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,14))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let (teacher, student, course, enrollment) = (&ids[0], &ids[1], &ids[2], &ids[3]);
    tx.execute(r#"INSERT INTO neon_auth."user" (id,name,email) VALUES ($1::text::uuid,'Test',$1 || '@example.test')"#,&[teacher]).await.unwrap();
    tx.execute("INSERT INTO teachers(id,auth_user_id,name,access_mode) VALUES($1::text::uuid,$1,'Test','read_write')",&[teacher]).await.unwrap();
    tx.execute("INSERT INTO app_accounts(auth_user_id,role,teacher_id) VALUES($1,'administrator',$1::text::uuid)",&[teacher]).await.unwrap();
    tx.execute(
        "INSERT INTO students(id,name,active) VALUES ($1::text::uuid,'Test',true)",
        &[student],
    )
    .await
    .unwrap();
    tx.execute(
        "INSERT INTO courses(id,name,requires_enrollment) VALUES($1::text::uuid,'Test',true)",
        &[course],
    )
    .await
    .unwrap();
    tx.execute("INSERT INTO course_enrollments(id,course_id,student_id) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid)",&[enrollment,course,student]).await.unwrap();
    let grant = crate::access::load(&tx, teacher).await.unwrap().unwrap();
    let record = async |v: &Value| write(&tx, RECORD, teacher, &grant, v).await;
    let correct =
        async |v: &Value| write(&tx, "/api/memorization/correct", teacher, &grant, v).await;
    let query = format!("studentId={student}");
    let history = || read(&tx, &grant, &query);
    let mut v = json!({"id":ids[4],"studentId":student,"surah":87,"fromPage":591,"toPage":592,"enrollmentId":enrollment,"memorizedOn":"2026-10-10"});
    let mut bad = v.clone();
    bad["toPage"] = json!(591);
    assert!(matches!(record(&bad).await, Err(Error::Invalid)));
    record(&v).await.unwrap();
    record(&v).await.unwrap();
    let data = history().await.unwrap();
    assert_eq!(data["pages"], json!([]));
    assert_eq!(data["partials"].as_array().unwrap().len(), 2);
    assert_eq!(data["partials"][1]["parts"][0]["surah"], 87);
    v["id"] = json!(ids[5]);
    assert!(matches!(record(&v).await, Err(Error::Conflict)));
    v["surah"] = json!(88);
    v["fromPage"] = json!(592);
    record(&v).await.unwrap();
    let report = format!("courseId={course}");
    let course_pages = async || {
        let report = read(&tx, &grant, &report).await.unwrap();
        assert_eq!(report["students"][0]["id"], json!(student));
        report["students"][0]["pages"].clone()
    };
    assert_eq!(course_pages().await, json!([592]));
    let undo = json!({"id":ids[6],"kind":"undo","studentId":student,"eventId":ids[5]});
    correct(&undo).await.unwrap();
    correct(&undo).await.unwrap();
    assert_eq!(history().await.unwrap()["pages"], json!([]));
    assert_eq!(course_pages().await, json!([]));
    v.as_object_mut().unwrap().remove("surah");
    v["id"] = json!(ids[7]);
    v["enrollmentId"] = Value::Null;
    record(&v).await.unwrap();
    let data = history().await.unwrap();
    assert_eq!(
        data["pages"][0]["parts"][0]["enrollmentId"],
        json!(enrollment)
    );
    assert_eq!(data["pages"][0]["enrollmentId"], Value::Null);
    assert_eq!(course_pages().await, json!([]));
    let edit = json!({"id":ids[8],"kind":"credit","eventId":data["pages"][0]["id"],"studentId":student,"surah":88,"enrollmentId":enrollment});
    correct(&edit).await.unwrap();
    assert_eq!(course_pages().await, json!([592]));
    assert_eq!(
        history().await.unwrap()["pages"][0]["enrollmentId"],
        json!(enrollment)
    );
    assert!(matches!(
        correct(&json!({"id":ids[9],"kind":"undo","studentId":student,"eventId":ids[7]})).await,
        Err(Error::Conflict)
    ));
    correct(&json!({"id":ids[10],"kind":"remove","eventId":ids[8],"studentId":student,"surah":87}))
        .await
        .unwrap();
    assert_eq!(history().await.unwrap()["pages"], json!([]));
    assert_eq!(course_pages().await, json!([]));
    assert_eq!(
        history().await.unwrap()["partials"][1]["parts"][0]["surah"],
        88
    );

    record(&json!({"id":ids[11],"studentId":student,"fromPage":82,"toPage":84,"enrollmentId":enrollment,"memorizedOn":"2026-10-11"})).await.unwrap();
    let result = history().await.unwrap();
    assert_eq!(result["suggestedPage"], 85);
    assert_eq!(result["directionPrompt"]["juz"], 5);
    let choice = json!({"id":ids[12],"studentId":student,"anchor":result["directionPrompt"]["anchor"],"direction":"ascending"});
    for _ in 0..2 {
        write(&tx, "/api/memorization/direction", teacher, &grant, &choice)
            .await
            .unwrap();
    }
    assert!(history().await.unwrap()["directionPrompt"].is_null());
}
