use super::*;

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn outreach_permission_claim_and_suppression() {
    let url = crate::test_support::database_url();
    let api = crate::api::create(
        &url,
        "http://127.0.0.1:3100",
        "synthetic-outreach-test-secret-for-local-db".into(),
        None,
    )
    .unwrap();
    let mut db = api.pool().get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let ids: Vec<String> = tx
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,12))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let teacher = &ids[0];
    let student = &ids[1];
    let course = &ids[2];
    tx.execute(
        "INSERT INTO teachers(id,name,auth_user_id,access_mode) VALUES($1::text::uuid,'Synthetic teacher',$1,'read_write')",
        &[teacher],
    )
    .await
    .unwrap();
    tx.execute("INSERT INTO students(id,name,teacher_id,mother_phone) VALUES($1::text::uuid,'Test',$2::text::uuid,'٠٩٩٩١٢٣٤٥٦')",&[student,teacher]).await.unwrap();
    tx.execute(
        "INSERT INTO courses(id,name,open) VALUES($1::text::uuid,'Test',true)",
        &[course],
    )
    .await
    .unwrap();
    tx.execute("INSERT INTO course_enrollments(id,course_id,student_id) VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid)",&[course,student]).await.unwrap();
    let admin = Scope {
        subject: &ids[3],
        course,
        admin: true,
        teacher,
    };
    let staff = Scope {
        subject: teacher,
        course,
        admin: false,
        teacher,
    };
    let other = Scope {
        subject: &ids[4],
        course,
        admin: false,
        teacher: &ids[4],
    };
    assert_eq!(other.list(&tx, "").await.unwrap()["people"], json!([]));
    let mut cmd = Command {
        action: "verify".into(),
        id: ids[5].clone(),
        topic: "permission".into(),
        student: student.clone(),
        field: "primary".into(),
        phone: "+963999123456".into(),
        source: "phone".into(),
        language: "ar".into(),
        purposes: vec!["general".into(), "absence".into()],
        ..Default::default()
    };
    assert!(matches!(
        staff.apply(&tx, &cmd, b"a").await,
        Err(Problem::Forbidden)
    ));
    admin.apply(&tx, &cmd, b"a").await.unwrap();
    let list = staff.list(&tx, "").await.unwrap();
    assert_eq!(list["people"][0]["contacts"][0]["field"], "primary");
    assert_eq!(list["people"][0]["contacts"][0]["relationship"], "mother");
    cmd.revision = list["people"][0]["contacts"][0]["revision"]
        .as_str()
        .unwrap()
        .into();
    cmd.action = "handoff".into();
    cmd.topic = "2026-10-10".into();
    cmd.id = ids[6].clone();
    assert!(matches!(
        staff.apply(&tx, &cmd, b"b").await,
        Err(Problem::Conflict)
    ));
    let enrollment:String=tx.query_one("SELECT id::text FROM course_enrollments WHERE student_id=$1::text::uuid AND course_id=$2::text::uuid",&[student,course]).await.unwrap().get(0);
    let mark = json!({"kind":"attendance","studentId":student,"enrollmentId":enrollment,"status":"absent","date":"2026-10-10"});
    tx.execute("INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload,enrollment_id) VALUES($1::text::uuid,$2::text::uuid,$3::text::uuid,'Test',now(),$4,$5::text::uuid)",&[&ids[10],teacher,student,&mark,&enrollment]).await.unwrap();
    assert_eq!(
        staff.list(&tx, &cmd.topic).await.unwrap()["absent"],
        json!([student])
    );
    let undo = json!({"kind":"reversal","studentId":student,"targetId":ids[10],"reason":"Test"});
    tx.execute("INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload) VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,'Test',now(),$3)",&[teacher,student,&undo]).await.unwrap();
    assert_eq!(
        staff.list(&tx, &cmd.topic).await.unwrap()["absent"],
        json!([])
    );
    assert!(matches!(
        staff.apply(&tx, &cmd, b"b").await,
        Err(Problem::Conflict)
    ));
    cmd.topic = "general".into();
    staff.apply(&tx, &cmd, b"b").await.unwrap();
    assert_eq!(
        staff.apply(&tx, &cmd, b"b").await.unwrap()["replayed"],
        true
    );
    cmd.id = ids[7].clone();
    assert!(matches!(
        admin.apply(&tx, &cmd, b"c").await,
        Err(Problem::Conflict)
    ));
    cmd.previous = ids[6].clone();
    cmd.action = "sent".into();
    staff.apply(&tx, &cmd, b"c").await.unwrap();
    cmd.id = ids[8].clone();
    cmd.action = "stop".into();
    cmd.topic = "permission".into();
    staff.apply(&tx, &cmd, b"d").await.unwrap();
    let list = staff.list(&tx, "").await.unwrap();
    assert_eq!(list["people"][0]["contacts"][0]["blocked"], true);
    assert_eq!(list["activity"][1]["action"], "sent");
    cmd.id = ids[9].clone();
    cmd.previous = ids[7].clone();
    cmd.topic = "general".into();
    cmd.action = "handoff".into();
    assert!(staff.apply(&tx, &cmd, b"e").await.is_err());
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn primary_phone_selection_preserves_contacts_and_routes_once() {
    let url = crate::test_support::database_url();
    let api = crate::api::create(
        &url,
        "http://127.0.0.1:3100",
        "synthetic-primary-phone-test-secret".into(),
        None,
    )
    .unwrap();
    let mut db = api.pool().get().await.unwrap();
    let tx = db.transaction().await.unwrap();
    let student: String = tx
        .query_one("SELECT gen_random_uuid()::text", &[])
        .await
        .unwrap()
        .get(0);
    tx.execute(
        "INSERT INTO students(id,name,mother_phone) VALUES($1::text::uuid,'Test','+963999123456')",
        &[&student],
    )
    .await
    .unwrap();
    let primary: Option<String> = tx
        .query_one(
            "SELECT whatsapp FROM students WHERE id=$1::text::uuid",
            &[&student],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(primary.as_deref(), Some("+963999123456"));
    let fields: Vec<String> = tx.query_one("SELECT array_agg(field ORDER BY field) FROM wa_destinations WHERE student=$1::text::uuid", &[&student]).await.unwrap().get(0);
    assert_eq!(fields, vec!["primary"]);
    tx.execute(
        "UPDATE students SET mother_phone='+963999123457' WHERE id=$1::text::uuid",
        &[&student],
    )
    .await
    .unwrap();
    let primary: Option<String> = tx
        .query_one(
            "SELECT whatsapp FROM students WHERE id=$1::text::uuid",
            &[&student],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(primary.as_deref(), Some("+963999123457"));
    tx.execute(
        "UPDATE students SET father_phone=mother_phone,mother_phone=NULL WHERE id=$1::text::uuid",
        &[&student],
    )
    .await
    .unwrap();
    let primary: Option<String> = tx
        .query_one(
            "SELECT whatsapp FROM students WHERE id=$1::text::uuid",
            &[&student],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(primary.as_deref(), Some("+963999123457"));
    tx.execute(
        "UPDATE students SET whatsapp=NULL,father_phone=NULL WHERE id=$1::text::uuid",
        &[&student],
    )
    .await
    .unwrap();
    let primary: Option<String> = tx
        .query_one(
            "SELECT whatsapp FROM students WHERE id=$1::text::uuid",
            &[&student],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(primary, None);
}
