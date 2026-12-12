use axum::{
    body::{Body, to_bytes},
    http::{Request, StatusCode},
    response::Response,
};
use serde_json::{Value, json};
use tower::ServiceExt;

async fn json_response(response: Response, expected: StatusCode) -> Value {
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    assert_eq!(status, expected, "{}", String::from_utf8_lossy(&body));
    serde_json::from_slice(&body).unwrap()
}

fn find<'a>(items: &'a Value, id: &str) -> &'a Value {
    items
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == id)
        .unwrap()
}

#[tokio::test]
async fn course_groups_are_independent_and_require_active_enrollments() {
    let Ok(url) = std::env::var("TEST_RAILWAY_DATABASE_URL") else {
        return;
    };
    let origin = "http://127.0.0.1:3000";
    let secret = "synthetic course-group test signing secret";
    let api = crate::api::create(&url, origin, secret.into(), None).unwrap();
    let db = api.pool().get().await.unwrap();
    let ids: [String; 13] = db
        .query_one(
            "SELECT ARRAY(SELECT gen_random_uuid()::text FROM generate_series(1,13))",
            &[],
        )
        .await
        .unwrap()
        .get::<_, Vec<String>>(0)
        .try_into()
        .unwrap();
    let [
        admin,
        teacher,
        course,
        other_course,
        roster_group,
        group,
        other_group,
        student,
        inactive,
        unenrolled,
        enrollment,
        inactive_enrollment,
        other_enrollment,
    ] = ids.each_ref();
    for (actor, role) in [(admin, "administrator"), (teacher, "teacher")] {
        db.execute(r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Course group actor', $1 || '@example.test')"#, &[&actor]).await.unwrap();
        db.execute(r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#, &[&actor]).await.unwrap();
        db.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Course group staff', 'read_write')", &[&actor]).await.unwrap();
        db.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, $2, $1::text::uuid)", &[&actor, &role]).await.unwrap();
    }
    db.execute("INSERT INTO courses (id, name, requires_enrollment) VALUES ($1::text::uuid, 'Group course', true), ($2::text::uuid, 'Other group course', false)", &[&course, &other_course]).await.unwrap();
    db.execute("INSERT INTO groups (id, course_id, name, teacher_id) VALUES ($1::text::uuid, $4::text::uuid, 'Permanent roster group', $6::text::uuid), ($2::text::uuid, $4::text::uuid, 'Course group', NULL), ($3::text::uuid, $5::text::uuid, 'Other course group', NULL)", &[&roster_group, &group, &other_group, &course, &other_course, &teacher]).await.unwrap();
    db.execute("INSERT INTO students (id, name, teacher_id, group_id, active) VALUES ($1::text::uuid, 'A student', $4::text::uuid, $5::text::uuid, true), ($2::text::uuid, 'B inactive student', $4::text::uuid, $5::text::uuid, false), ($3::text::uuid, 'C unenrolled student', $4::text::uuid, $5::text::uuid, true)", &[&student, &inactive, &unenrolled, &teacher, &roster_group]).await.unwrap();
    db.execute("INSERT INTO course_enrollments (id, course_id, student_id, practical, teacher_id) VALUES ($1::text::uuid, $4::text::uuid, $6::text::uuid, 86, $8::text::uuid), ($2::text::uuid, $4::text::uuid, $7::text::uuid, NULL, NULL), ($3::text::uuid, $5::text::uuid, $6::text::uuid, NULL, NULL)", &[&enrollment, &inactive_enrollment, &other_enrollment, &course, &other_course, &student, &inactive, &teacher]).await.unwrap();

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
    let path = "/api/groups/enrollments";
    let assignment =
        json!({"courseId": course, "studentIds": [student, inactive], "groupId": group});
    assert_eq!(
        call(path, teacher, Some(assignment.clone()))
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    let change = |students: &[&String], group: Option<&String>| {
        call(
            path,
            admin,
            Some(json!({"courseId": course, "studentIds": students, "groupId": group})),
        )
    };
    assert_eq!(
        change(&[student], Some(other_group))
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        change(&[student, unenrolled], Some(group))
            .await
            .unwrap()
            .status(),
        StatusCode::CONFLICT
    );
    let scoped_path = format!("/api/groups?courseId={course}");
    let scoped = || call(&scoped_path, admin, None);
    let empty = json_response(scoped().await.unwrap(), StatusCode::OK).await;
    assert_eq!(find(&empty["groups"], group)["studentIds"], json!([]));
    assert_eq!(
        json_response(
            call(path, admin, Some(assignment)).await.unwrap(),
            StatusCode::OK
        )
        .await,
        json!({"ok": true})
    );
    let move_other = call(
        "/api/groups/transfer",
        admin,
        Some(json!({"courseId": other_course, "studentId": student, "groupId": other_group})),
    )
    .await
    .unwrap();
    json_response(move_other, StatusCode::OK).await;
    let assigned = json_response(scoped().await.unwrap(), StatusCode::OK).await;
    assert_eq!(
        find(&assigned["groups"], group)["studentIds"],
        json!([student, inactive])
    );
    let permanent = json_response(
        call("/api/groups", admin, None).await.unwrap(),
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        find(&permanent["groups"], roster_group)["studentIds"],
        json!([student, inactive, unenrolled])
    );

    for actor in [admin, teacher] {
        let notebook = json_response(
            call("/api/notebook", actor, None).await.unwrap(),
            StatusCode::OK,
        )
        .await;
        let entries = &notebook["enrollments"];
        assert_eq!(find(entries, enrollment)["groupId"], *group);
        assert_eq!(find(entries, enrollment)["groupName"], "Course group");
        assert_eq!(find(entries, enrollment)["teacherId"], *teacher);
        assert_eq!(find(entries, other_enrollment)["groupId"], *other_group);
        let provisional = entries
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["studentId"] == *unenrolled && row["provisional"] == true)
            .unwrap();
        assert_eq!(provisional.get("groupId"), Some(&Value::Null));
    }

    let membership = |active| {
        call(
            "/api/admin/enrollments/membership",
            admin,
            Some(
                json!({"id": enrollment, "courseId": course, "studentId": student, "active": active}),
            ),
        )
    };
    json_response(membership(false).await.unwrap(), StatusCode::OK).await;
    let withdrawn = json_response(scoped().await.unwrap(), StatusCode::OK).await;
    assert_eq!(
        find(&withdrawn["groups"], group)["studentIds"],
        json!([inactive])
    );
    assert_eq!(
        change(&[student, inactive], None).await.unwrap().status(),
        StatusCode::CONFLICT
    );
    json_response(membership(true).await.unwrap(), StatusCode::OK).await;
    let rejoined = json_response(scoped().await.unwrap(), StatusCode::OK).await;
    assert_eq!(
        find(&rejoined["groups"], group)["studentIds"],
        json!([student, inactive])
    );
    json_response(change(&[inactive], None).await.unwrap(), StatusCode::OK).await;
    let cleared = json_response(scoped().await.unwrap(), StatusCode::OK).await;
    assert_eq!(
        find(&cleared["groups"], group)["studentIds"],
        json!([student])
    );
    let remove = call("/api/groups/remove", admin, Some(json!({"id": group})))
        .await
        .unwrap();
    json_response(remove, StatusCode::OK).await;
    let notebook = json_response(
        call("/api/notebook", admin, None).await.unwrap(),
        StatusCode::OK,
    )
    .await;
    let entries = &notebook["enrollments"];
    assert_eq!(find(entries, enrollment).get("groupId"), Some(&Value::Null));
    assert_eq!(find(entries, enrollment)["practical"], 86.0);
    assert_eq!(find(entries, other_enrollment)["groupId"], *other_group);

    let cleanup = [
        (
            "DELETE FROM course_enrollments WHERE course_id = ANY(SELECT unnest($1::text[])::uuid)",
            vec![course, other_course],
        ),
        (
            "DELETE FROM students WHERE id = ANY(SELECT unnest($1::text[])::uuid)",
            vec![student, inactive, unenrolled],
        ),
        (
            "DELETE FROM groups WHERE id = ANY(SELECT unnest($1::text[])::uuid)",
            vec![roster_group, other_group],
        ),
        (
            "DELETE FROM courses WHERE id = ANY(SELECT unnest($1::text[])::uuid)",
            vec![course, other_course],
        ),
        (
            "DELETE FROM app_accounts WHERE auth_user_id = ANY($1::text[])",
            vec![admin, teacher],
        ),
        (
            "DELETE FROM teachers WHERE id = ANY(SELECT unnest($1::text[])::uuid)",
            vec![admin, teacher],
        ),
        (
            r#"DELETE FROM neon_auth."user" WHERE id = ANY(SELECT unnest($1::text[])::uuid)"#,
            vec![admin, teacher],
        ),
    ];
    for (statement, ids) in cleanup {
        db.execute(statement, &[&ids]).await.unwrap();
    }
}
