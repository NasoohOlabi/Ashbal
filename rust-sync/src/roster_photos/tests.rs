use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
    response::Response,
};
use tower::ServiceExt;

use super::*;

const IMAGE: &str = "data:image/png;base64,iVBORw0KGgo=";
const ID: &str = "00000000-0000-4000-8000-000000000001";

#[test]
fn photo_changes_require_a_uuid_and_an_explicit_valid_image_or_null() {
    let parse = |value: Value| Change::parse(&serde_json::to_vec(&value).unwrap());
    for image in [json!(IMAGE), Value::Null] {
        assert!(parse(json!({"kind":"student","id":ID,"image":image})).is_ok());
    }

    for value in [
        json!({"kind":"student","id":ID}),
        json!({"kind":"student","id":"invalid","image":null}),
        json!({"kind":"other","id":ID,"image":null}),
        json!({"kind":"teacher","id":ID,"image":null,"extra":true}),
        json!({"kind":"teacher","id":ID,"image":true}),
        json!({"kind":"teacher","id":ID,"image":"https://example.test/photo.png"}),
        json!({"kind":"teacher","id":ID,"image":"data:image/svg+xml;base64,iVBORw0KGgo="}),
        json!({"kind":"teacher","id":ID,"image":"data:image/webp;base64,iVBORw0KGgo="}),
        json!({"kind":"teacher","id":ID,"image":"data:image/png;base64,iVBORw0KGgo"}),
        json!({"kind":"teacher","id":ID,"image":format!("data:image/png;base64,iVBORw0KGgp{}", "A".repeat(auth_profile::MAX_IMAGE_LENGTH))}),
    ] {
        assert!(matches!(parse(value), Err(Error::Invalid)));
    }
}

async fn result(response: Response, status: StatusCode) -> Value {
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    let actual = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(actual, status, "{}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn roster_photo_routes_enforce_browser_access_and_keep_photos_separate() {
    let url = crate::test_support::database_url();
    let origin = "http://127.0.0.1:3000";
    let secret = "synthetic roster photo test signing secret";
    let api = crate::api::create(&url, origin, secret.into(), None).unwrap();
    let db = api.pool().get().await.unwrap();
    let ids: Vec<String> = db
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1, 6))",
            &[],
        )
        .await
        .unwrap()
        .get(0);
    let [admin, teacher, student, student_user, deleted, archived]: [&str; 6] = ids
        .iter()
        .map(String::as_str)
        .collect::<Vec<_>>()
        .try_into()
        .unwrap();

    for actor in [admin, teacher, student_user] {
        db.execute(
            r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Photo test actor', $1 || '@example.test')"#,
            &[&actor],
        ).await.unwrap();
        db.execute(
            r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#,
            &[&actor],
        ).await.unwrap();
    }
    for (actor, role) in [(admin, "administrator"), (teacher, "teacher")] {
        db.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Photo test staff', 'read_write')", &[&actor]).await.unwrap();
        db.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, $2, $1::text::uuid)", &[&actor, &role]).await.unwrap();
    }
    db.execute(
        "INSERT INTO teachers (id, auth_user_id, name, access_mode, active, archived_at, roster_photo)
         VALUES ($1::text::uuid, $1, 'Archived photo test staff', 'read_write', false, now(), $2)",
        &[&archived, &IMAGE],
    ).await.unwrap();
    db.execute(
        "INSERT INTO students (id, name, active, deleted_at, roster_photo) VALUES
         ($1::text::uuid, 'Photo test student', true, NULL, NULL),
         ($2::text::uuid, 'Deleted photo test student', false, now(), $3)",
        &[&student, &deleted, &IMAGE],
    )
    .await
    .unwrap();
    db.execute(
        "INSERT INTO app_accounts (auth_user_id, role, student_id) VALUES ($1, 'student', $2::text::uuid)",
        &[&student_user, &student],
    ).await.unwrap();
    let revision = || async {
        db.query_one(
            "SELECT edit_xid FROM students WHERE id=$1::text::uuid",
            &[&student],
        )
        .await
        .unwrap()
        .get::<_, i64>(0)
    };
    let initial_revision = revision().await;

    let router = api.router();
    let call = |path: &str, actor: Option<&str>, expected: &str, body: Option<Value>| {
        let mut req = Request::builder()
            .method(if body.is_some() { "POST" } else { "GET" })
            .uri(path)
            .header(header::ORIGIN, origin)
            .header("x-user-id", expected)
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(actor) = actor {
            let cookie = crate::auth_get_session::signed_cookie(
                "session_token",
                actor,
                secret,
                false,
                false,
            );
            req = req.header(header::COOKIE, cookie.split(';').next().unwrap());
        }
        let body = body.map_or_else(Body::empty, |value| Body::from(value.to_string()));
        router.clone().oneshot(req.body(body).unwrap())
    };
    let get = |path: &str, actor: &str| call(path, Some(actor), actor, None);
    let change = |actor: &str, kind: &str, id: &str, image: Option<&str>| {
        call(
            WRITE_PATH,
            Some(actor),
            actor,
            Some(json!({"kind":kind,"id":id,"image":image})),
        )
    };
    let student_list = format!("{READ_PATH}?kind=student");
    let student_photo = format!("{student_list}&id={student}");
    let deleted_photo = format!("{student_list}&id={deleted}");
    let teacher_list = format!("{READ_PATH}?kind=teacher");
    let teacher_photo = format!("{teacher_list}&id={teacher}");
    let archived_photo = format!("{teacher_list}&id={archived}");

    for res in [
        call(&student_photo, None, admin, None).await.unwrap(),
        call(&student_photo, Some(teacher), admin, None)
            .await
            .unwrap(),
    ] {
        result(res, StatusCode::UNAUTHORIZED).await;
    }
    for res in [
        get(&student_photo, student_user).await.unwrap(),
        get(&teacher_list, teacher).await.unwrap(),
        get(&teacher_photo, teacher).await.unwrap(),
        change(student_user, "student", student, Some(IMAGE))
            .await
            .unwrap(),
        change(teacher, "student", student, Some(IMAGE))
            .await
            .unwrap(),
    ] {
        result(res, StatusCode::FORBIDDEN).await;
    }
    let invalid_query = format!("{READ_PATH}?kind=student&id=invalid");
    result(
        get(&invalid_query, admin).await.unwrap(),
        StatusCode::BAD_REQUEST,
    )
    .await;
    let ok = StatusCode::OK;
    for (path, actor, image) in [
        (&student_photo, teacher, None),
        (&deleted_photo, teacher, None),
        (&deleted_photo, admin, Some(IMAGE)),
        (&archived_photo, admin, None),
    ] {
        assert_eq!(
            result(get(path, actor).await.unwrap(), ok).await,
            json!({"image":image})
        );
    }
    result(
        change(admin, "teacher", archived, None).await.unwrap(),
        StatusCode::NOT_FOUND,
    )
    .await;

    for (kind, id) in [("student", student), ("teacher", teacher)] {
        assert_eq!(
            result(change(admin, kind, id, Some(IMAGE)).await.unwrap(), ok).await,
            json!({"ok":true})
        );
    }
    assert_eq!(initial_revision, revision().await);
    for (path, actor) in [(&student_photo, teacher), (&teacher_photo, admin)] {
        assert_eq!(
            result(get(path, actor).await.unwrap(), ok).await,
            json!({"image":IMAGE})
        );
    }
    for (path, actor, included, excluded) in [
        (&student_list, teacher, student, deleted),
        (&student_list, admin, deleted, admin),
        (&teacher_list, admin, teacher, archived),
    ] {
        let list = result(get(path, actor).await.unwrap(), ok).await;
        assert_eq!(list.as_object().unwrap().len(), 1);
        let ids = list["ids"].as_array().unwrap();
        assert!(ids.contains(&json!(included)));
        assert!(!ids.contains(&json!(excluded)));
    }

    let edit = call(
        "/api/admin/students",
        Some(admin),
        admin,
        Some(json!({"studentId":student,"name":"Renamed photo test student","teacherId":null,"active":true,"group":"","updateOnly":true})),
    ).await.unwrap();
    assert!(!result(edit, ok).await.to_string().contains(IMAGE));
    assert_ne!(initial_revision, revision().await);
    assert_eq!(
        result(get(&student_photo, teacher).await.unwrap(), ok).await,
        json!({"image":IMAGE})
    );
    assert_eq!(
        result(change(admin, "student", student, None).await.unwrap(), ok).await,
        json!({"ok":true})
    );
    assert_eq!(
        result(get(&student_photo, teacher).await.unwrap(), ok).await,
        json!({"image":null})
    );

    let subjects = vec![admin, teacher, student_user];
    db.execute(
        "DELETE FROM app_accounts WHERE auth_user_id = ANY($1)",
        &[&subjects],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM students WHERE id::text = ANY($1)",
        &[&vec![student, deleted]],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM teachers WHERE id::text = ANY($1)",
        &[&vec![admin, teacher, archived]],
    )
    .await
    .unwrap();
    db.execute(
        r#"DELETE FROM neon_auth."user" WHERE id::text = ANY($1)"#,
        &[&subjects],
    )
    .await
    .unwrap();
}
