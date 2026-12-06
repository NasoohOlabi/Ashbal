use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode},
    response::Response,
};
use tower::ServiceExt;

use super::*;

async fn body(response: Response) -> Value {
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(
        status,
        StatusCode::OK,
        "{}",
        String::from_utf8_lossy(&bytes)
    );
    serde_json::from_slice(&bytes).unwrap()
}

fn student(list: &Value, id: &str) -> Option<Value> {
    list["students"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["studentId"] == id)
        .cloned()
}

#[tokio::test]
async fn browser_trash_retains_history_and_rejects_stale_approvals_and_edits() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let origin = "http://127.0.0.1:3000";
    let secret = "synthetic student-trash test signing secret";
    let api = crate::api::create(&url, origin, secret.into(), None).unwrap();
    let db = api.pool().get().await.unwrap();
    let ids = db.query_one(
        "SELECT gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text",
        &[],
    ).await.unwrap();
    let admin: &str = ids.get(0);
    let teacher: &str = ids.get(1);
    let recorded: &str = ids.get(2);
    let disposable: &str = ids.get(3);
    for (actor, role) in [(admin, "administrator"), (teacher, "teacher")] {
        db.execute(r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Trash test actor', $1 || '@example.test')"#, &[&actor]).await.unwrap();
        db.execute(r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#, &[&actor]).await.unwrap();
        db.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Trash test staff', 'read_write')", &[&actor]).await.unwrap();
        db.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, $2, $1::text::uuid)", &[&actor, &role]).await.unwrap();
    }
    let recorded_name = "Student with history";
    let disposable_name = "Student without history";
    db.execute(
        "INSERT INTO students (id, name, teacher_id) VALUES ($1::text::uuid, $2, $5::text::uuid), ($3::text::uuid, $4, $5::text::uuid)",
        &[&recorded, &recorded_name, &disposable, &disposable_name, &teacher],
    ).await.unwrap();
    let note = json!({"kind":"note", "studentId":recorded, "date":"2026-11-28", "tags":["review"], "text":"Synthetic history"});
    let event_id: String = db
        .query_one(
            "INSERT INTO events (id, teacher_id, student_id, actor, client_time, payload)
         VALUES (gen_random_uuid(), $1::text::uuid, $2::text::uuid, 'Trash test staff', now(), $3)
         RETURNING id::text",
            &[&teacher, &recorded, &note],
        )
        .await
        .unwrap()
        .get(0);

    let router = api.router();
    let call = |path: &str, actor: &str, change: Option<Value>| {
        let cookie =
            crate::auth_get_session::signed_cookie("session_token", actor, secret, false, false);
        let request = Request::builder()
            .method(if change.is_some() { "POST" } else { "GET" })
            .uri(path)
            .header("origin", origin)
            .header("x-user-id", actor)
            .header("cookie", cookie.split(';').next().unwrap())
            .header("content-type", "application/json")
            .body(change.map_or_else(Body::empty, |change| Body::from(change.to_string())))
            .unwrap();
        router.clone().oneshot(request)
    };
    let list = || call(PATH, admin, None);
    let change = |value| call(PATH, admin, Some(value));
    let delete = |id, name| change(json!({"kind":"delete","studentId":id,"name":name}));
    let row_edit = |id, name, update_only| {
        call(
            "/api/admin/students",
            admin,
            Some(json!({
                "studentId":id,"name":name,"teacherId":teacher,"active":true,"group":"","updateOnly":update_only
            })),
        )
    };

    assert_eq!(
        call(PATH, teacher, None).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        call(
            PATH,
            teacher,
            Some(json!({"kind":"delete","studentId":recorded,"name":recorded_name}))
        )
        .await
        .unwrap()
        .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        delete(recorded, "Mistyped name").await.unwrap().status(),
        StatusCode::CONFLICT
    );
    let uppercase_id = recorded.to_ascii_uppercase();
    assert_eq!(
        body(delete(&uppercase_id, recorded_name).await.unwrap()).await,
        json!({"ok":true})
    );
    assert_eq!(
        row_edit(recorded, recorded_name, true)
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );

    let board = body(call("/api/admin", admin, None).await.unwrap()).await;
    assert!(student(&board, recorded).is_none());
    let notebook = body(call("/api/notebook", teacher, None).await.unwrap()).await;
    let recorded_student = student(&notebook, recorded).unwrap();
    assert_eq!(recorded_student["deleted"], true);
    assert_eq!(recorded_student["active"], false);
    assert!(
        notebook["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["id"] == event_id && entry["payload"] == note)
    );

    let listed = student(&body(list().await.unwrap()).await, recorded).unwrap();
    assert_eq!(listed["canPurge"], false);
    let deleted_at = listed["deletedAt"].as_str().unwrap();
    let restore = || change(json!({"kind":"restore","studentId":recorded,"deletedAt":deleted_at}));
    assert_eq!(
        change(
            json!({"kind":"purge","studentId":recorded,"name":recorded_name,"deletedAt":deleted_at})
        )
        .await
        .unwrap()
        .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(body(restore().await.unwrap()).await, json!({"ok":true}));
    let restored = body(call("/api/admin", admin, None).await.unwrap()).await;
    assert_eq!(student(&restored, recorded).unwrap()["active"], false);
    assert_eq!(
        body(delete(recorded, recorded_name).await.unwrap()).await,
        json!({"ok":true})
    );
    assert_eq!(restore().await.unwrap().status(), StatusCode::CONFLICT);

    assert_eq!(
        row_edit(disposable, disposable_name, false)
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        row_edit(disposable, disposable_name, true)
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        body(delete(disposable, disposable_name).await.unwrap()).await,
        json!({"ok":true})
    );
    let listed = student(&body(list().await.unwrap()).await, disposable).unwrap();
    assert_eq!(listed["canPurge"], true);
    let purge = |name, deleted_at: &Value| {
        change(json!({
            "kind":"purge","studentId":disposable,"name":name,"deletedAt":deleted_at
        }))
    };
    assert_eq!(
        purge("Mistyped name", &listed["deletedAt"])
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        purge(disposable_name, &json!(deleted_at))
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        body(purge(disposable_name, &listed["deletedAt"]).await.unwrap()).await,
        json!({"ok":true})
    );
    assert_eq!(
        row_edit(disposable, disposable_name, true)
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    assert!(student(&body(list().await.unwrap()).await, disposable).is_none());

    db.execute("DELETE FROM events WHERE id = $1::text::uuid", &[&event_id])
        .await
        .unwrap();
    assert_eq!(
        db.execute(
            "DELETE FROM students WHERE id IN ($1::text::uuid, $2::text::uuid)",
            &[&recorded, &disposable]
        )
        .await
        .unwrap(),
        1
    );
    db.execute(
        "DELETE FROM app_accounts WHERE auth_user_id IN ($1, $2)",
        &[&admin, &teacher],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM groups WHERE teacher_id IN ($1::text::uuid, $2::text::uuid)",
        &[&admin, &teacher],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM teachers WHERE id IN ($1::text::uuid, $2::text::uuid)",
        &[&admin, &teacher],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id IN ($1::text::uuid, $2::text::uuid)"#,
        &[&admin, &teacher],
    )
    .await
    .unwrap();
}
