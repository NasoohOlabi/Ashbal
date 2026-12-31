use axum::{body::Body, http};
use tower::ServiceExt;

use super::*;
use crate::auth_get_session::signed_cookie;

const ORIGIN: &str = "http://127.0.0.1:3100";
const SECRET: &str = "synthetic-direct-message-test-signing-key";
const ROOT: &str = "/api/messages/direct";

fn request(path: &str, actor: &str, expected: &str, body: Option<Value>) -> http::Request<Body> {
    let cookie = signed_cookie("session_token", actor, SECRET, false, false);
    http::Request::builder()
        .method(if body.is_some() { "POST" } else { "GET" })
        .uri(format!("{ROOT}/{path}"))
        .header(header::ORIGIN, ORIGIN)
        .header(header::COOKIE, cookie.split(';').next().unwrap())
        .header("x-user-id", expected)
        .header(header::CONTENT_TYPE, "application/json")
        .body(body.map_or_else(Body::empty, |value| Body::from(value.to_string())))
        .unwrap()
}

async fn call(router: &Router, request: http::Request<Body>, status: StatusCode) -> Value {
    let response = router.clone().oneshot(request).await.unwrap();
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    let actual = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(actual, status, "{}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

async fn identity(db: &tokio_postgres::Client, account: &str, name: &str) {
    db.execute(
        r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, $2, $1 || '@example.test')"#,
        &[&account, &name],
    ).await.unwrap();
    db.execute(
        r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt")
           VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#,
        &[&account],
    )
    .await
    .unwrap();
}

async fn staff_profile(db: &tokio_postgres::Client, account: &str, name: &str) {
    db.execute(
        "INSERT INTO public.teachers (id, auth_user_id, name, access_mode)
         VALUES ($1::text::uuid, $1, $2, 'read_write')",
        &[&account, &name],
    )
    .await
    .unwrap();
}

#[test]
fn history_requires_a_valid_exclusive_cursor() {
    let mut query = HistoryQuery {
        peer_id: String::new(),
        before: None,
        after: None,
        wait: None,
    };
    assert!(matches!(query.cursor(), Ok((Cursor::Latest, false))));
    query.before = Some(10);
    assert!(matches!(query.cursor(), Ok((Cursor::Before(10), false))));
    query.after = Some(0);
    assert!(matches!(query.cursor(), Err(Problem::Invalid)));
    query.before = None;
    query.wait = Some(1);
    assert!(matches!(query.cursor(), Ok((Cursor::After(0), true))));
    query.after = Some(-1);
    assert!(matches!(query.cursor(), Err(Problem::Invalid)));
}

#[test]
fn direct_history_keeps_exclusive_sql_boundaries_and_page_order() {
    assert_eq!(cursor_query(Cursor::Latest), ("sequence > $4", "DESC", 0));
    assert_eq!(
        cursor_query(Cursor::Before(52)),
        ("sequence < $4", "DESC", 52)
    );
    assert_eq!(cursor_query(Cursor::After(0)), ("sequence > $4", "ASC", 0));

    let newest = Cursor::Latest.page((1..=51).rev());
    let oldest = Cursor::Before(52).page((1..=51).rev());
    assert_eq!(newest.messages, (2..=51).collect::<Vec<_>>());
    assert_eq!(oldest.messages, newest.messages);
    assert!(newest.has_more && oldest.has_more);

    let incremental = Cursor::After(0).page(1..=51);
    assert_eq!(incremental.messages, (1..=50).collect::<Vec<_>>());
    assert!(incremental.has_more);
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn committed_messages_queue_private_push_for_the_recipient_session() {
    let url = crate::test_support::database_url();
    let api = crate::api::create(&url, ORIGIN, SECRET.into(), None).unwrap();
    let delivery = Arc::new(
        push::Delivery::new(webpush::VapidKey::generate(), "https://ashbal.example.test").unwrap(),
    );
    let pool = api.pool();
    let router = routes(AppState {
        pool: pool.clone(),
        origin: ORIGIN.to_owned(),
        secret: SECRET.into(),
        push: Some(Arc::clone(&delivery)),
    });
    let db = pool.get().await.unwrap();
    let ids: Vec<String> = db
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1, 4))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let [teacher, student, first, second] = ids.as_slice() else {
        unreachable!()
    };
    identity(&db, teacher, "Synthetic push teacher").await;
    staff_profile(&db, teacher, "Synthetic push teacher").await;
    identity(&db, student, "Synthetic push student").await;
    db.execute(
        "INSERT INTO public.students (id, name, teacher_id)
         VALUES ($1::text::uuid, 'Synthetic push student', $2::text::uuid)",
        &[student, teacher],
    )
    .await
    .unwrap();
    db.execute(
        "INSERT INTO public.app_accounts (auth_user_id, role, teacher_id, student_id) VALUES
         ($1, 'teacher', $1::text::uuid, NULL), ($2, 'student', NULL, $2::text::uuid)",
        &[teacher, student],
    )
    .await
    .unwrap();

    let browser = webpush::UserAgent::generate();
    let subscription =
        browser.subscription(format!("https://fcm.googleapis.com/fcm/send/{student}"));
    let manage = |actor: &str, body| request("push", actor, actor, Some(body));
    let enable = json!({ "action": "enable", "subscription": subscription, "language": "ar" });
    let status = json!({ "action": "status", "endpoint": subscription.endpoint });
    let ok = StatusCode::OK;
    assert_eq!(
        call(&router, manage(student, enable.clone()), ok).await,
        json!({ "enabled": true })
    );
    assert_eq!(
        call(&router, manage(teacher, status.clone()), ok).await,
        json!({ "enabled": false })
    );
    let disable = json!({ "action": "disable", "endpoint": subscription.endpoint });
    call(&router, manage(teacher, disable.clone()), ok).await;
    assert_eq!(
        call(&router, manage(student, status), ok).await,
        json!({ "enabled": true })
    );
    let send = |id: &str| {
        request(
            "send",
            teacher,
            teacher,
            Some(json!({ "peerId": student, "id": id, "body": "Synthetic private text" })),
        )
    };
    call(&router, send(first), ok).await;
    let claimed = push::claim(pool).await.unwrap();
    assert_eq!(claimed.len(), 1);
    assert_eq!(claimed[0].get::<_, &str>("pending_message_id"), first);
    assert!(claimed[0].get::<_, bool>("eligible"));
    assert_eq!(claimed[0].get::<_, &str>("endpoint"), subscription.endpoint);
    let outbound = delivery
        .request(&subscription, claimed[0].get("language"))
        .unwrap();
    assert_eq!(outbound.headers()["content-encoding"], "aes128gcm");
    assert_eq!(outbound.headers()["topic"], "ashbal-direct-message");
    assert_eq!(outbound.headers()["ttl"], "300");
    let decrypted = browser
        .decrypt(outbound.body().unwrap().as_bytes().unwrap())
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&decrypted).unwrap(),
        json!({ "language": "ar" })
    );
    call(&router, send(first), ok).await;
    assert!(push::claim(pool).await.unwrap().is_empty());

    call(&router, send(second), ok).await;
    db.execute(
        "UPDATE public.students SET teacher_id = NULL WHERE id = $1::text::uuid",
        &[student],
    )
    .await
    .unwrap();
    let claimed = push::claim(pool).await.unwrap();
    assert_eq!(claimed.len(), 1);
    assert!(!claimed[0].get::<_, bool>("eligible"));
    call(&router, manage(student, disable), ok).await;
    call(&router, manage(student, enable), ok).await;
    db.execute("DELETE FROM neon_auth.session WHERE token = $1", &[student])
        .await
        .unwrap();
    let count: i64 = db
        .query_one(
            "SELECT count(*) FROM public.direct_message_push_subscriptions WHERE endpoint = $1",
            &[&subscription.endpoint],
        )
        .await
        .unwrap()
        .get(0);
    assert_eq!(count, 0);
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn direct_routes_enforce_current_private_access_and_exact_retries() {
    let url = crate::test_support::database_url();
    let api = crate::api::create(&url, ORIGIN, SECRET.into(), None).unwrap();
    let router = router(api.pool().clone(), ORIGIN.to_owned(), SECRET.into());
    let db = api.pool().get().await.unwrap();
    let ids: Vec<String> = db
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1, 10))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let ids: [String; 10] = ids.try_into().unwrap();
    let [
        admin,
        teacher,
        other_teacher,
        student,
        other_student,
        pending_teacher,
        substitute,
        first_id,
        next_id,
        unused_id,
    ] = ids.each_ref().map(String::as_str);

    for (actor, name, role) in [
        (admin, "Synthetic direct admin", "administrator"),
        (teacher, "Synthetic direct teacher", "teacher"),
        (other_teacher, "Synthetic direct other teacher", "teacher"),
        (
            pending_teacher,
            "Synthetic direct pending teacher",
            "teacher",
        ),
    ] {
        identity(&db, actor, name).await;
        staff_profile(&db, actor, name).await;
        db.execute(
            "INSERT INTO public.app_accounts (auth_user_id, role, teacher_id) VALUES ($1, $2, $1::text::uuid)",
            &[&actor, &role],
        ).await.unwrap();
    }
    db.execute(
        "UPDATE public.app_accounts SET invitation_requires_setup = true WHERE auth_user_id = $1",
        &[&pending_teacher],
    )
    .await
    .unwrap();

    for (actor, name, assigned) in [
        (student, "Synthetic direct student", teacher),
        (
            other_student,
            "Synthetic direct other student",
            other_teacher,
        ),
    ] {
        identity(&db, actor, name).await;
        db.execute(
            "INSERT INTO public.students (id, name, teacher_id) VALUES ($1::text::uuid, $2, $3::text::uuid)",
            &[&actor, &name, &assigned],
        ).await.unwrap();
        db.execute(
            "INSERT INTO public.app_accounts (auth_user_id, role, student_id) VALUES ($1, 'student', $1::text::uuid)",
            &[&actor],
        ).await.unwrap();
    }
    identity(&db, substitute, "Synthetic direct replacement identity").await;

    let ok = StatusCode::OK;
    let denied = StatusCode::FORBIDDEN;
    let mismatch = StatusCode::UNAUTHORIZED;
    let conflict = StatusCode::CONFLICT;
    let room_for = |peer| format!("room?peerId={peer}");
    let history_for = |peer| format!("history?peerId={peer}");
    let get = |actor: &str, path: &str| request(path, actor, actor, None);
    let send = |actor: &str, peer: &str, id: &str, body: &str| {
        request(
            "send",
            actor,
            actor,
            Some(json!({ "peerId": peer, "id": id, "body": body })),
        )
    };
    let has_peer = |list: &Value, id: &str| {
        list["rooms"]
            .as_array()
            .unwrap()
            .iter()
            .any(|room| room["peerId"] == id)
    };
    let list = call(&router, get(teacher, "contacts"), ok).await;
    assert!(list["rooms"].as_array().unwrap().contains(&json!({
        "peerId": student, "peerName": "Synthetic direct student", "peerRole": "student", "canPost": true
    })));
    assert!(list["rooms"].as_array().unwrap().contains(&json!({
        "peerId": pending_teacher, "peerName": "Synthetic direct pending teacher", "peerRole": "teacher", "canPost": true
    })));
    assert!(!has_peer(&list, admin));
    assert!(!has_peer(&list, other_student));
    let list = call(&router, get(admin, "contacts"), ok).await;
    assert!(has_peer(&list, other_student));
    call(&router, get(pending_teacher, "contacts"), denied).await;
    call(&router, get(pending_teacher, "rooms"), denied).await;
    call(&router, get(student, "contacts"), denied).await;
    call(&router, get(student, &room_for(teacher)), denied).await;
    call(&router, get(student, &history_for(other_student)), denied).await;
    call(&router, get(teacher, &room_for(teacher)), denied).await;
    call(&router, get(other_teacher, &history_for(student)), denied).await;
    call(
        &router,
        send(student, teacher, unused_id, "Unsolicited"),
        denied,
    )
    .await;
    call(
        &router,
        send(teacher, other_student, unused_id, "Out of roster"),
        denied,
    )
    .await;
    assert_eq!(
        call(&router, get(teacher, "rooms"), ok).await["rooms"],
        json!([])
    );
    assert_eq!(
        call(&router, get(teacher, &room_for(student)), ok).await,
        json!({
            "room": { "peerId": student, "peerName": "Synthetic direct student", "canPost": true }
        })
    );

    for invalid in [" \n ", "\0", &"x".repeat(2001)] {
        call(
            &router,
            send(teacher, student, unused_id, invalid),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    call(
        &router,
        send(teacher, "invalid", unused_id, "Text"),
        StatusCode::BAD_REQUEST,
    )
    .await;
    call(
        &router,
        send(teacher, student, "invalid", "Text"),
        StatusCode::BAD_REQUEST,
    )
    .await;
    call(
        &router,
        request(
            "send",
            teacher,
            teacher,
            Some(json!({ "peerId": student, "id": unused_id, "body": "Text", "extra": true })),
        ),
        StatusCode::BAD_REQUEST,
    )
    .await;
    for query in [
        "before=0",
        "after=-1",
        "wait=1",
        "after=0&wait=0",
        "before=2&after=0",
    ] {
        call(
            &router,
            get(teacher, &format!("{}&{query}", history_for(student))),
            StatusCode::BAD_REQUEST,
        )
        .await;
    }
    let mut cross_origin = send(teacher, student, unused_id, "Cross origin");
    cross_origin.headers_mut().insert(
        header::ORIGIN,
        HeaderValue::from_static("https://example.test"),
    );
    call(&router, cross_origin, denied).await;
    let mut cross_site = get(teacher, "rooms");
    cross_site
        .headers_mut()
        .insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
    call(&router, cross_site, denied).await;
    call(&router, request("rooms", teacher, student, None), mismatch).await;
    call(
        &router,
        request(
            "send",
            teacher,
            student,
            Some(json!({ "peerId": teacher, "id": unused_id, "body": "Stale account" })),
        ),
        mismatch,
    )
    .await;

    let (sent, retry) = tokio::join!(
        call(
            &router,
            send(teacher, student, first_id, "  First private message  "),
            ok
        ),
        call(
            &router,
            send(teacher, student, first_id, "First private message"),
            ok
        ),
    );
    assert_eq!(sent, retry);
    let first = &sent["message"];
    assert_eq!(first["body"], "First private message");
    assert_eq!(first["mine"], true);
    let first_sequence = first["sequence"].as_i64().unwrap();
    call(
        &router,
        send(teacher, student, first_id, "Changed retry"),
        conflict,
    )
    .await;
    call(
        &router,
        send(teacher, other_teacher, first_id, "First private message"),
        conflict,
    )
    .await;
    call(
        &router,
        send(student, teacher, first_id, "First private message"),
        conflict,
    )
    .await;
    assert!(has_peer(
        &call(&router, get(student, "rooms"), ok).await,
        teacher
    ));
    assert_eq!(
        call(&router, get(admin, &history_for(student)), ok).await["messages"],
        json!([])
    );

    db.execute(
        r#"UPDATE neon_auth."user" SET name = 'Synthetic updated sender' WHERE id = $1::text::uuid"#,
        &[&teacher],
    ).await.unwrap();
    let page = call(&router, get(student, &history_for(teacher)), ok).await;
    assert_eq!(page["messages"].as_array().unwrap().len(), 1);
    assert_eq!(page["messages"][0]["mine"], false);
    assert_eq!(
        page["messages"][0]["senderName"],
        "Synthetic updated sender"
    );
    let retry = call(
        &router,
        send(teacher, student, first_id, "First private message"),
        ok,
    )
    .await;
    assert_eq!(retry["message"]["sequence"], first_sequence);
    assert_eq!(retry["message"]["senderName"], "Synthetic updated sender");

    let (page, reply) = tokio::join!(
        call(
            &router,
            get(
                teacher,
                &format!("{}&after={first_sequence}&wait=1", history_for(student))
            ),
            ok
        ),
        async {
            sleep(Duration::from_millis(100)).await;
            call(
                &router,
                send(student, teacher, next_id, "Private reply"),
                ok,
            )
            .await
        },
    );
    assert_eq!(page["messages"][0]["id"], reply["message"]["id"]);
    assert_eq!(page["messages"][0]["mine"], false);

    db.execute(
        "INSERT INTO public.direct_messages
          (id, staff_subject, peer_subject, peer_is_student, author_subject, sender_name, body)
         SELECT gen_random_uuid(), $1::text::uuid, $2::text::uuid, true, $1::text::uuid, 'Fixture', n::text
         FROM generate_series(1, 50) n",
        &[&teacher, &student],
    ).await.unwrap();
    let page = call(&router, get(student, &history_for(teacher)), ok).await;
    assert_eq!(page["hasMore"], true);
    let messages = page["messages"].as_array().unwrap();
    assert_eq!(messages.len(), PAGE_SIZE);
    let oldest = messages[0]["sequence"].as_i64().unwrap();
    let newest = messages[PAGE_SIZE - 1]["sequence"].as_i64().unwrap();
    assert!(oldest < newest);
    let earlier = call(
        &router,
        get(
            student,
            &format!("{}&before={oldest}", history_for(teacher)),
        ),
        ok,
    )
    .await;
    assert_eq!(earlier["hasMore"], false);
    assert_eq!(earlier["messages"].as_array().unwrap().len(), 2);
    assert_eq!(earlier["messages"][0]["id"], first_id);

    tokio::join!(
        call(
            &router,
            get(
                teacher,
                &format!("{}&after={newest}&wait=1", history_for(student))
            ),
            denied
        ),
        async {
            sleep(Duration::from_millis(100)).await;
            db.execute(
                "UPDATE public.students SET teacher_id = $2::text::uuid WHERE id = $1::text::uuid",
                &[&student, &other_teacher],
            )
            .await
            .unwrap();
        }
    );
    call(&router, get(teacher, &room_for(student)), denied).await;
    call(
        &router,
        send(teacher, student, first_id, "First private message"),
        denied,
    )
    .await;
    call(
        &router,
        send(student, teacher, next_id, "Private reply"),
        denied,
    )
    .await;
    assert_eq!(
        call(&router, get(student, "rooms"), ok).await["rooms"],
        json!([])
    );
    assert_eq!(
        call(&router, get(other_teacher, &history_for(student)), ok).await["messages"],
        json!([])
    );

    staff_profile(&db, student, "Synthetic promoted student").await;
    db.execute(
        "UPDATE public.app_accounts SET role = 'teacher', teacher_id = $1::text::uuid WHERE auth_user_id = $1",
        &[&student],
    ).await.unwrap();
    assert!(has_peer(
        &call(&router, get(student, "contacts"), ok).await,
        teacher
    ));
    assert_eq!(
        call(&router, get(student, &history_for(teacher)), ok).await["messages"],
        json!([])
    );
    call(
        &router,
        send(teacher, student, first_id, "First private message"),
        conflict,
    )
    .await;
    call(
        &router,
        send(student, teacher, unused_id, "Staff-only room"),
        ok,
    )
    .await;
    db.execute(
        "UPDATE public.app_accounts SET auth_user_id = $2 WHERE auth_user_id = $1",
        &[&student, &substitute],
    )
    .await
    .unwrap();
    call(&router, get(student, "rooms"), denied).await;
    assert_eq!(
        call(&router, get(substitute, &history_for(teacher)), ok).await["messages"],
        json!([])
    );

    db.execute(
        "UPDATE public.app_accounts SET expires_at = now() WHERE auth_user_id = $1",
        &[&other_teacher],
    )
    .await
    .unwrap();
    call(&router, get(other_teacher, "rooms"), denied).await;
    call(&router, get(teacher, &room_for(other_teacher)), denied).await;
    db.execute(
        "UPDATE public.teachers SET access_mode = 'read_only' WHERE id = $1::text::uuid",
        &[&admin],
    )
    .await
    .unwrap();
    call(&router, get(admin, "contacts"), denied).await;
    db.execute(
        r#"UPDATE neon_auth.session SET "expiresAt" = now() WHERE token = $1"#,
        &[&teacher],
    )
    .await
    .unwrap();
    call(&router, get(teacher, "rooms"), mismatch).await;

    let actors = &ids[..7];
    db.execute(
        "DELETE FROM public.direct_messages WHERE author_subject::text = ANY($1)",
        &[&actors],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM public.app_accounts WHERE auth_user_id = ANY($1)",
        &[&actors],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM public.students WHERE id::text = ANY($1)",
        &[&actors],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM public.groups WHERE teacher_id::text = ANY($1)",
        &[&actors],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM public.teachers WHERE id::text = ANY($1)",
        &[&actors],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id::text = ANY($1)"#,
        &[&actors],
    )
    .await
    .unwrap();
}
