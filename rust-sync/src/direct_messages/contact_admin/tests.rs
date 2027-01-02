use super::*;
use crate::{direct_messages, test_support};

const ORIGIN: &str = "http://127.0.0.1:3100";
const SECRET: &str = "synthetic-contact-admin-test-signing-key";
const OK: StatusCode = StatusCode::OK;
const DENIED: StatusCode = StatusCode::FORBIDDEN;
const CONFLICT: StatusCode = StatusCode::CONFLICT;

struct Fixture {
    router: Router,
    db: deadpool_postgres::Client,
    actors: [String; 6],
    course: String,
}

impl Fixture {
    async fn new() -> Self {
        let api =
            crate::api::create(&test_support::database_url(), ORIGIN, SECRET.into(), None).unwrap();
        let router = direct_messages::routes(AppState {
            pool: api.pool().clone(),
            origin: ORIGIN.into(),
            secret: SECRET.into(),
            push: None,
        });
        let mut db = api.pool().get().await.unwrap();
        let tx = db.transaction().await.unwrap();
        let ids: Vec<String> = tx
            .query_one(
                "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,6))",
                &[],
            )
            .await
            .unwrap()
            .get(0);
        let actors: [String; 6] = ids.try_into().unwrap();
        let [teacher, admin, other, child, sibling, guardian] = actors.each_ref();
        tx.execute(r#"INSERT INTO neon_auth."user"(id,name,email)
              SELECT id::uuid,'Synthetic contact',id || '@example.test' FROM unnest($1::text[]) id"#,
            &[&actors.as_slice()]).await.unwrap();
        for (actor, role, name) in [
            (teacher, "teacher", "Assigned teacher"),
            (admin, "administrator", "Review admin"),
            (other, "teacher", "Other teacher"),
        ] {
            tx.execute(
                "INSERT INTO teachers(id,auth_user_id,name,access_mode)
                VALUES($1::text::uuid,$1,$2,'read_write')",
                &[actor, &name],
            )
            .await
            .unwrap();
            tx.execute(
                "INSERT INTO app_accounts(auth_user_id,teacher_id,role)
                VALUES($1,$1::text::uuid,$2)",
                &[actor, &role],
            )
            .await
            .unwrap();
        }
        let phone = format!(
            "+999{:010}",
            u32::from_str_radix(&guardian[..8], 16).unwrap()
        );
        tx.execute(
            "INSERT INTO students(id,name,teacher_id,mother_phone) VALUES
            ($1::text::uuid,'First child',$3::text::uuid,$5),
            ($2::text::uuid,'Second child',$4::text::uuid,$5)",
            &[child, sibling, teacher, other, &phone],
        )
        .await
        .unwrap();
        tx.execute(
            "INSERT INTO app_accounts(auth_user_id,role,student_id)
            VALUES($1,'student',$1::text::uuid),($2,'student',$2::text::uuid)",
            &[child, sibling],
        )
        .await
        .unwrap();
        tx.execute(
            "INSERT INTO guardian_access(user_id,phone,student_ids)
            VALUES($1::text::uuid,$2,ARRAY[$3::text::uuid,$4::text::uuid])",
            &[guardian, &phone, child, sibling],
        )
        .await
        .unwrap();
        let course = tx
            .query_one(
                "INSERT INTO courses(id,name)
            VALUES(gen_random_uuid(),$1) RETURNING id::text",
                &[child],
            )
            .await
            .unwrap()
            .get(0);
        tx.execute(
            "INSERT INTO course_enrollments(id,course_id,student_id)
            VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid)",
            &[&course, child],
        )
        .await
        .unwrap();
        tx.execute(
            r#"INSERT INTO neon_auth.session("userId",token,"expiresAt")
              SELECT id::uuid,id,now()+interval '1 hour' FROM unnest($1::text[]) id"#,
            &[&actors.as_slice()],
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();
        Self {
            router,
            db,
            actors,
            course,
        }
    }

    async fn id(&self) -> String {
        self.db
            .query_one("SELECT gen_random_uuid()::text", &[])
            .await
            .unwrap()
            .get(0)
    }

    async fn request(&self, actor: &str, path: &str, input: Value) -> (StatusCode, Value) {
        let call = test_support::signed_requests(self.router.clone(), ORIGIN, SECRET);
        let response = call(
            &format!("/api/messages/contact-admin/{path}"),
            actor,
            Some(input),
        )
        .await
        .unwrap();
        assert_eq!(
            response.headers()[header::CACHE_CONTROL],
            "private, no-store"
        );
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    async fn post(&self, actor: &str, path: &str, input: Value, expected: StatusCode) -> Value {
        let (status, result) = self.request(actor, path, input).await;
        assert_eq!(status, expected, "{path} {result}");
        result
    }

    async fn queue(&self, actor: &str) -> Vec<Value> {
        self.post(actor, "queue", json!({}), OK).await["reviews"]
            .as_array()
            .unwrap()
            .clone()
    }

    async fn cleanup(mut self) {
        let tx = self.db.transaction().await.unwrap();
        for sql in [
            "DELETE FROM contact_messages WHERE thread_id IN (SELECT id FROM contact_threads WHERE requester::text=ANY($1))",
            "DELETE FROM contact_threads WHERE requester::text=ANY($1)",
            "DELETE FROM events WHERE student_id::text=ANY($1)",
            "DELETE FROM course_enrollments WHERE student_id::text=ANY($1)",
            "DELETE FROM app_accounts WHERE auth_user_id=ANY($1)",
            r#"DELETE FROM neon_auth."user" WHERE id::text=ANY($1)"#,
            "DELETE FROM students WHERE id::text=ANY($1)",
            "DELETE FROM groups WHERE teacher_id::text=ANY($1)",
            "DELETE FROM teachers WHERE id::text=ANY($1)",
        ] {
            tx.execute(sql, &[&self.actors.as_slice()]).await.unwrap();
        }
        tx.execute(
            "DELETE FROM courses WHERE id=$1::text::uuid",
            &[&self.course],
        )
        .await
        .unwrap();
        tx.commit().await.unwrap();
    }
}

fn assert_history(result: &Value, expected: &[(bool, &str)]) {
    assert_eq!(result.as_object().unwrap().len(), 1);
    let messages = result["messages"].as_array().unwrap();
    assert_eq!(messages.len(), expected.len());
    for (message, (mine, body)) in messages.iter().zip(expected) {
        assert!(message["createdAt"].is_string() && message["id"].is_string());
        assert_eq!(
            *message,
            json!({"id":message["id"],"body":body,"mine":mine,"createdAt":message["createdAt"]})
        );
    }
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn one_human_decision_commits_one_reply_and_one_page() {
    let f = Fixture::new().await;
    let [teacher, admin, other, child, sibling, _] = f.actors.each_ref();
    let report = "I memorized page 42 today";
    let incoming = json!({"id":f.id().await,"body":report});
    let (a, b) = tokio::join!(
        f.post(child, "send", incoming.clone(), OK),
        f.post(child, "send", incoming.clone(), OK),
    );
    assert_eq!(a, b);
    assert_history(&a, &[(true, report)]);
    f.post(
        child,
        "send",
        json!({"id":incoming["id"],"body":"Changed"}),
        CONFLICT,
    )
    .await;

    let queue = f.queue(teacher).await;
    assert_eq!(queue.len(), 1);
    let id = &queue[0]["id"];
    let select = json!({"id":id});
    let inbox = f.queue(admin).await;
    let item = inbox.iter().find(|r| r["id"] == *id).unwrap();
    assert_eq!(item["teacherName"], "Assigned teacher");
    assert_eq!(item["latestMessage"], report);
    assert!(item["repliedBy"].is_null());
    assert!(f.queue(other).await.is_empty());
    for actor in [child, sibling, other] {
        f.post(actor, "review", select.clone(), DENIED).await;
    }
    f.post(child, "queue", json!({}), DENIED).await;
    let review = f.post(teacher, "review", select.clone(), OK).await;
    let second = f.post(admin, "review", select.clone(), OK).await;
    assert_eq!(review["action"]["page"], 42);
    assert_eq!(review["action"]["points"].as_f64(), Some(10.0));
    assert_eq!(review["action"], second["action"]);
    let decision = |review: &Value, operation: String, body: &str| {
        json!({"id":id, "operationId":operation, "revision":review["revision"],
            "body":body, "action":review["action"]})
    };
    let by_teacher = decision(&review, f.id().await, "Checked by teacher");
    let by_admin = decision(&second, f.id().await, "Checked by admin");
    let mut tampered = by_teacher.clone();
    tampered["action"]["points"] = json!(1000);
    f.post(teacher, "decide", tampered, CONFLICT).await;
    f.post(child, "decide", by_teacher.clone(), DENIED).await;
    f.post(other, "decide", by_teacher.clone(), DENIED).await;
    assert_eq!(f.post(child, "history", json!({}), OK).await, a);
    assert!(
        f.db.query(
            "SELECT FROM events WHERE student_id=$1::text::uuid",
            &[child]
        )
        .await
        .unwrap()
        .is_empty()
    );

    let (first, second) = tokio::join!(
        f.request(teacher, "decide", by_teacher.clone()),
        f.request(admin, "decide", by_admin.clone()),
    );
    let (winner, request, name) = match (first.0, second.0) {
        (OK, CONFLICT) => (teacher, by_teacher, "Assigned teacher"),
        (CONFLICT, OK) => (admin, by_admin, "Review admin"),
        _ => panic!("Expected one decision to succeed: {first:?}, {second:?}"),
    };
    assert_eq!(
        f.post(winner, "decide", request.clone(), OK).await,
        json!({"sent":true})
    );
    let mut changed = request.clone();
    changed["body"] = json!("Changed reply");
    f.post(winner, "decide", changed, CONFLICT).await;
    for actor in [teacher, admin] {
        let resolved = f.post(actor, "review", select.clone(), OK).await;
        assert_eq!(resolved["repliedBy"], name);
    }
    assert_history(
        &f.post(child, "history", json!({}), OK).await,
        &[(true, report), (false, request["body"].as_str().unwrap())],
    );
    assert_history(&f.post(sibling, "history", json!({}), OK).await, &[]);
    let credit =
        f.db.query_one(
            "SELECT actor, payload->>'operationId', payload->>'page'
        FROM events WHERE student_id=$1::text::uuid AND payload->>'kind'='memorization'",
            &[child],
        )
        .await
        .unwrap();
    assert_eq!(credit.get::<_, &str>(0), winner);
    assert_eq!(credit.get::<_, &str>(1), request["operationId"]);
    assert_eq!(credit.get::<_, &str>(2), "42");

    let ask = "What did I memorize in the last seven days?";
    let history = f
        .post(child, "send", json!({"id":f.id().await,"body":ask}), OK)
        .await;
    let weekly = f.post(teacher, "review", select.clone(), OK).await;
    assert!(
        weekly["evidence"]
            .as_array()
            .unwrap()
            .iter()
            .any(|line| line.as_str().unwrap().contains("page 42"))
    );
    assert!(weekly["action"].is_null());
    assert_eq!(history, f.post(child, "history", json!({}), OK).await);
    let approve = decision(&weekly, f.id().await, "Weekly reply");
    f.post(
        child,
        "send",
        json!({"id":f.id().await,"body":"One more question"}),
        OK,
    )
    .await;
    f.post(teacher, "decide", approve, CONFLICT).await;
    let fresh = f.post(teacher, "review", select, OK).await;
    assert_ne!(weekly["revision"], fresh["revision"]);
    assert_eq!(fresh["messages"].as_array().unwrap().len(), 4);
    let manual = decision(&fresh, f.id().await, "What would you like to know?");
    f.post(teacher, "decide", manual, OK).await;
    f.db.execute(
        "UPDATE courses SET visible_to_parents=false WHERE id=$1::text::uuid",
        &[&f.course],
    )
    .await
    .unwrap();
    let hidden = f.post(child, "history", json!({}), OK).await;
    assert!(
        !hidden
            .to_string()
            .contains(request["body"].as_str().unwrap())
    );
    f.cleanup().await;
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn guardian_chats_follow_current_child_grant_and_current_assignment() {
    let f = Fixture::new().await;
    let [teacher, admin, other, child, sibling, guardian] = f.actors.each_ref();
    let first = json!({"studentId":child});
    let second = json!({"studentId":sibling});
    for invalid in [json!({}), json!({"studentId":f.id().await})] {
        f.post(guardian, "history", invalid, DENIED).await;
    }
    f.post(child, "history", second.clone(), DENIED).await;
    f.post(guardian, "queue", json!({}), DENIED).await;
    let ask = "What did my son memorize last week?";
    let send_id = f.id().await;
    let sent = f
        .post(
            guardian,
            "send",
            json!({"studentId":child,"id":send_id,"body":ask}),
            OK,
        )
        .await;
    assert_history(&sent, &[(true, ask)]);
    f.post(
        guardian,
        "send",
        json!({"studentId":sibling,"id":send_id,"body":ask}),
        CONFLICT,
    )
    .await;
    assert_history(&f.post(guardian, "history", second.clone(), OK).await, &[]);
    assert_history(&f.post(child, "history", json!({}), OK).await, &[]);
    f.post(
        guardian,
        "send",
        json!({"studentId":sibling,"id":f.id().await,"body":"Second conversation"}),
        OK,
    )
    .await;
    assert_eq!(sent, f.post(guardian, "history", first.clone(), OK).await);

    let one = f.queue(teacher).await;
    let two = f.queue(other).await;
    assert_eq!((one.len(), two.len()), (1, 1));
    assert_ne!(one[0]["id"], two[0]["id"]);
    let id = &one[0]["id"];
    let select = json!({"id":id});
    f.post(other, "review", select.clone(), DENIED).await;
    let detail = f.post(teacher, "review", select.clone(), OK).await;
    assert_eq!(detail["guardian"], true);
    assert_eq!(detail["evidence"], json!([]));
    assert!(detail["action"].is_null());
    let prep = f.post(admin, "review", select.clone(), OK).await;
    let reply = |review: &Value, op: String| json!({"id":id,"revision":review["revision"],"operationId":op,"body":"Please clarify."});

    f.db.execute(
        "UPDATE course_enrollments SET teacher_id=$2::text::uuid WHERE student_id=$1::text::uuid",
        &[child, other],
    )
    .await
    .unwrap();
    f.post(teacher, "decide", reply(&detail, f.id().await), DENIED)
        .await;
    f.post(teacher, "review", select.clone(), DENIED).await;
    f.post(admin, "decide", reply(&prep, f.id().await), CONFLICT)
        .await;
    assert!(f.queue(teacher).await.is_empty());
    assert_eq!(f.queue(other).await.len(), 2);
    let current = f.post(other, "review", select.clone(), OK).await;
    assert_eq!(current["teacherName"], "Other teacher");
    f.post(other, "decide", reply(&current, f.id().await), OK)
        .await;
    assert_history(
        &f.post(guardian, "history", first.clone(), OK).await,
        &[(true, ask), (false, "Please clarify.")],
    );
    assert_history(
        &f.post(guardian, "history", second.clone(), OK).await,
        &[(true, "Second conversation")],
    );

    f.db.execute(
        "UPDATE guardian_access SET revision=gen_random_uuid() WHERE user_id=$1::text::uuid",
        &[guardian],
    )
    .await
    .unwrap();
    f.post(admin, "review", select, DENIED).await;
    assert!(f.queue(other).await.is_empty());
    assert_history(&f.post(guardian, "history", first.clone(), OK).await, &[]);
    assert_history(&f.post(guardian, "history", second, OK).await, &[]);
    f.db.execute(
        "DELETE FROM guardian_access WHERE user_id=$1::text::uuid",
        &[guardian],
    )
    .await
    .unwrap();
    f.post(guardian, "history", first, DENIED).await;
    f.post(
        guardian,
        "send",
        json!({"studentId":child,"id":f.id().await,"body":ask}),
        DENIED,
    )
    .await;
    f.cleanup().await;
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn notebook_change_invalidates_both_answer_and_typed_action() {
    let mut f = Fixture::new().await;
    let [teacher, admin, _, child, _, _] = f.actors.each_ref();
    let question = "What did I memorize in the last seven days?";
    let history = f
        .post(
            child,
            "send",
            json!({"id":f.id().await,"body":question}),
            OK,
        )
        .await;
    let queue = f.queue(teacher).await;
    let id = &queue[0]["id"];
    let select = json!({"id":id});
    let review = f.post(admin, "review", select.clone(), OK).await;
    let day: String =
        f.db.query_one(
            "SELECT (created_at AT TIME ZONE 'Asia/Damascus')::date::text
             FROM contact_messages WHERE id=$1::text::uuid",
            &[&history["messages"][0]["id"].as_str().unwrap()],
        )
        .await
        .unwrap()
        .get(0);
    let proposal = f
        .post(teacher, "review", json!({"id":id,"page":43,"date":day}), OK)
        .await;
    assert_eq!(proposal["action"]["page"], 43);
    let reply = json!({"id":id,"operationId":f.id().await,"body":"No saved pages.","revision":review["revision"]});
    let confirm = json!({"id":id,"operationId":f.id().await,"body":"Page recorded.","revision":proposal["revision"],
        "preview":{"page":43,"date":day},"action":proposal["action"]});

    let event = f.id().await;
    let tx = f.db.transaction().await.unwrap();
    let grant = crate::access::load(&tx, admin).await.unwrap().unwrap();
    let enrollment: String = tx
        .query_one(
            "SELECT id::text FROM course_enrollments WHERE student_id=$1::text::uuid",
            &[child],
        )
        .await
        .unwrap()
        .get(0);
    let record = json!({"id":event,"studentId":child,"enrollmentId":enrollment,
        "fromPage":43,"toPage":43,"memorizedOn":day});
    crate::memorization::write(&tx, crate::memorization::RECORD, admin, &grant, &record)
        .await
        .unwrap();
    tx.commit().await.unwrap();

    f.post(admin, "decide", reply, CONFLICT).await;
    f.post(teacher, "decide", confirm, CONFLICT).await;
    assert_eq!(history, f.post(child, "history", json!({}), OK).await);
    let current = f.post(admin, "review", select, OK).await;
    assert_ne!(review["revision"], current["revision"]);
    assert_eq!(current["evidence"][1], format!("{day} · page 43"));
    let approved = json!({"id":id,"operationId":f.id().await,"revision":current["revision"],"body":"Page 43."});
    f.post(admin, "decide", approved, OK).await;
    assert_history(
        &f.post(child, "history", json!({}), OK).await,
        &[(true, question), (false, "Page 43.")],
    );
    f.cleanup().await;
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn reply_only_discards_a_report_and_requires_live_access() {
    let f = Fixture::new().await;
    let [teacher, admin, _, child, _, _] = f.actors.each_ref();
    let report = "My son memorized page 17 today";
    let before = f
        .post(child, "send", json!({"id":f.id().await,"body":report}), OK)
        .await;
    let queue = f.queue(teacher).await;
    let id = &queue[0]["id"];
    let select = json!({"id":id});
    let review = f.post(teacher, "review", select.clone(), OK).await;
    let success = review["draft"].as_str().unwrap();
    let safe = review["replyOnlyDraft"].as_str().unwrap();
    assert!(!success.is_empty() && !safe.is_empty() && safe != success);
    let mut reply =
        json!({"id":id,"operationId":f.id().await,"body":success,"revision":review["revision"]});
    f.post(teacher, "decide", reply.clone(), CONFLICT).await;
    assert_eq!(f.post(child, "history", json!({}), OK).await, before);
    reply["body"] = json!(safe);
    f.post(teacher, "decide", reply, OK).await;
    assert_history(
        &f.post(child, "history", json!({}), OK).await,
        &[(true, report), (false, safe)],
    );
    assert!(
        f.db.query(
            "SELECT FROM events WHERE student_id=$1::text::uuid",
            &[child]
        )
        .await
        .unwrap()
        .is_empty()
    );

    f.post(
        child,
        "send",
        json!({"id":f.id().await,"body":"One more question"}),
        OK,
    )
    .await;
    let open = f.post(admin, "review", select.clone(), OK).await;
    let approve = json!({"id":id,"operationId":f.id().await,"body":"Clarification","revision":open["revision"]});
    f.db.execute(
        "UPDATE app_accounts SET active=false WHERE auth_user_id=$1",
        &[child],
    )
    .await
    .unwrap();
    f.post(admin, "decide", approve, DENIED).await;
    f.post(teacher, "review", select, DENIED).await;
    assert!(f.queue(teacher).await.is_empty());
    f.post(child, "history", json!({}), DENIED).await;
    f.cleanup().await;
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn conflicting_course_assignments_leave_only_admin_review() {
    let f = Fixture::new().await;
    let [teacher, admin, other, child, _, _] = f.actors.each_ref();
    let additional: String =
        f.db.query_one(
            "INSERT INTO courses(id,name) VALUES(gen_random_uuid(),$1) RETURNING id::text",
            &[other],
        )
        .await
        .unwrap()
        .get(0);
    f.db.execute(
        "INSERT INTO course_enrollments(id,course_id,student_id,teacher_id)
        VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,$3::text::uuid)",
        &[&additional, child, other],
    )
    .await
    .unwrap();
    let report = "I memorized page 17 today";
    let incoming = f.id().await;
    f.post(child, "send", json!({"id":incoming,"body":report}), OK)
        .await;
    let id: String =
        f.db.query_one(
            "SELECT thread_id::text FROM contact_messages WHERE id=$1::text::uuid",
            &[&incoming],
        )
        .await
        .unwrap()
        .get(0);
    for reviewer in [teacher, other] {
        assert!(f.queue(reviewer).await.is_empty());
        f.post(reviewer, "review", json!({"id":id}), DENIED).await;
    }
    assert!(f.queue(admin).await.iter().any(|r| r["id"] == id));
    let detail = f.post(admin, "review", json!({"id":id}), OK).await;
    assert!(detail["teacherName"].is_null());
    assert!(detail["courseName"].is_null());
    assert!(detail["action"].is_null());
    assert_eq!(detail["canRecord"], false);
    let reply = json!({"id":id,"operationId":f.id().await,"revision":detail["revision"],"body":"Which course?"});
    f.post(admin, "decide", reply, OK).await;
    assert_history(
        &f.post(child, "history", json!({}), OK).await,
        &[(true, report), (false, "Which course?")],
    );
    f.db.execute(
        "DELETE FROM course_enrollments WHERE course_id=$1::text::uuid",
        &[&additional],
    )
    .await
    .unwrap();
    f.db.execute(
        "DELETE FROM courses WHERE id=$1::text::uuid",
        &[&additional],
    )
    .await
    .unwrap();
    f.cleanup().await;
}
