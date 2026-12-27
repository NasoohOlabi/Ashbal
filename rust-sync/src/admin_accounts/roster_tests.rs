use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
    response::Response,
};
use serde_json::{Value, json};
use tower::ServiceExt;

use super::{DISABLE, GRANT, REISSUE, VERIFY_PHONE};
use crate::auth_sign_in::{SignInOutcome, redeem_invitation, sign_in};

const ORIGIN: &str = "http://127.0.0.1:3000";
const SECRET: &str = "synthetic roster-account signing secret";

async fn post(app: &Router, path: &str, session: Option<(&str, &str)>, body: Value) -> Response {
    let mut request = Request::post(path)
        .header("origin", ORIGIN)
        .header("content-type", "application/json");
    if let Some((user, token)) = session {
        let cookie =
            crate::auth_get_session::signed_cookie("session_token", token, SECRET, false, false);
        request = request
            .header("x-user-id", user)
            .header("cookie", cookie.split(';').next().unwrap());
    } else {
        request = request.header("authorization", format!("Bearer {SECRET}"));
    }
    app.clone()
        .oneshot(request.body(Body::from(body.to_string())).unwrap())
        .await
        .unwrap()
}

async fn ok(response: Response) -> Value {
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    body
}

fn row<'a>(board: &'a Value, collection: &str, key: &str, id: &str) -> &'a Value {
    board[collection]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row[key] == id)
        .unwrap()
}

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn roster_accounts_keep_their_login_and_profiles_across_role_changes() {
    let database_url = crate::test_support::database_url();
    let api =
        crate::api::create(&database_url, ORIGIN, SECRET.into(), Some(SECRET.into())).unwrap();
    let app = api.router();
    let mut db = api.pool().get().await.unwrap();
    let ids = db
        .query_one(
            "SELECT gen_random_uuid()::text, gen_random_uuid()::text, gen_random_uuid()::text",
            &[],
        )
        .await
        .unwrap();
    let admin: &str = ids.get(0);
    let student: &str = ids.get(1);
    let teacher: &str = ids.get(2);
    db.execute(r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Roster test admin', $1 || '@example.test')"#, &[&admin]).await.unwrap();
    db.execute(r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#, &[&admin]).await.unwrap();
    db.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Roster test admin', 'read_write')", &[&admin]).await.unwrap();
    db.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, 'administrator', $1::text::uuid)", &[&admin]).await.unwrap();

    let write = |path, body| post(&app, path, Some((admin, admin)), body);
    let contact = "+12025550129";
    let family_contact = "+12025550127";
    let login = "+12025550128";
    let board_phone = |phone| json!({"action":"login-phone", "phone":phone});
    let telegram = |body| post(&app, "/api/telegram/student", None, body);
    ok(write(
        "/api/admin/teachers/save",
        json!({"id":teacher,"name":"Roster test teacher","phone":login,"email":null,"notes":null}),
    )
    .await)
    .await;
    let board = ok(write(
        "/api/admin/students",
        json!({
            "studentId":student, "teacherId":null, "group":"", "active":true,
            "firstName":"Roster test", "lastName":student, "whatsapp":contact,
            "otherPhone":family_contact, "otherPhoneLabel":" Sister ",
        }),
    )
    .await)
    .await;
    let student_row = row(&board, "students", "studentId", student);
    assert_eq!(student_row["otherPhone"], family_contact);
    assert_eq!(student_row["otherPhoneLabel"], "Sister");
    assert_eq!(
        telegram(board_phone(family_contact)).await.status(),
        StatusCode::FORBIDDEN
    );
    let user = student_row["authUserId"].as_str().unwrap();
    let teacher_row = row(&board, "teacherDirectory", "teacherId", teacher);
    let teacher_user = teacher_row["authUserId"].as_str().unwrap();
    assert_eq!(student_row["role"], "student");
    assert_eq!(teacher_row["role"], "teacher");
    for (id, number) in [(user, contact), (teacher_user, login)] {
        let account = row(&board, "accounts", "authUserId", id);
        assert_eq!(account["rosterProvisioned"], true);
        assert_eq!(account["accessActive"], true);
        assert_eq!(account["verifiedPhone"], number);
    }
    assert_eq!(
        ok(telegram(board_phone(login)).await).await["role"],
        "teacher"
    );
    let updated = "+12025550126";
    for number in [Some(updated), None] {
        ok(write(
            "/api/admin/teachers/save",
            json!({"id":teacher,"name":"Roster test teacher","phone":number,"email":null,"notes":null}),
        ).await).await;
        let account = db
            .query_one(
                "SELECT verified_phone FROM app_accounts WHERE auth_user_id = $1",
                &[&teacher_user],
            )
            .await
            .unwrap();
        assert_eq!(account.get::<_, Option<&str>>(0), number);
        assert_eq!(
            telegram(board_phone(login)).await.status(),
            StatusCode::FORBIDDEN
        );
        if number.is_some() {
            assert_eq!(
                ok(telegram(board_phone(updated)).await).await["role"],
                "teacher"
            );
        } else {
            assert_eq!(
                telegram(board_phone(updated)).await.status(),
                StatusCode::FORBIDDEN
            );
        }
    }
    db.execute(
        r#"DELETE FROM neon_auth.account WHERE "userId" = $1::text::uuid"#,
        &[&teacher_user],
    )
    .await
    .unwrap();
    db.execute(
        "UPDATE app_accounts SET roster_provisioned = false WHERE auth_user_id = $1",
        &[&teacher_user],
    )
    .await
    .unwrap();
    let legacy = ok(write(REISSUE, json!({"authUserId":teacher_user})).await).await;
    let legacy_code = legacy["invitations"][0]["code"].as_str().unwrap();
    let SignInOutcome::SignedIn(legacy_session) =
        redeem_invitation(&mut db, legacy_code, "", "", &[])
            .await
            .unwrap()
    else {
        panic!("a linked legacy identity can receive its first credential and sign in");
    };
    assert_eq!(legacy_session.user_id, teacher_user);

    let token = ok(telegram(board_phone(contact)).await).await["token"]
        .as_str()
        .unwrap()
        .to_owned();
    let first = ok(write(REISSUE, json!({"authUserId":user})).await).await;
    let second = ok(write(REISSUE, json!({"authUserId":user})).await).await;
    let old_code = first["invitations"][0]["code"].as_str().unwrap();
    let code = second["invitations"][0]["code"].as_str().unwrap();
    assert_eq!(second["invitations"][0]["phone"], contact);
    assert!(matches!(
        redeem_invitation(&mut db, old_code, "", "", &[])
            .await
            .unwrap(),
        SignInOutcome::InvalidCredentials
    ));
    let SignInOutcome::SignedIn(invited) =
        redeem_invitation(&mut db, code, "", "", &[]).await.unwrap()
    else {
        panic!("the current link must sign in before password setup");
    };
    assert_eq!(invited.user_id, user);
    assert!(matches!(
        redeem_invitation(&mut db, code, "", "", &[]).await.unwrap(),
        SignInOutcome::InvalidCredentials
    ));
    let password = "synthetic-roster-password";
    ok(post(
        &app,
        "/api/me/invitation-profile",
        Some((user, &invited.token)),
        json!({"newPassword":password}),
    )
    .await)
    .await;
    ok(write(
        VERIFY_PHONE,
        json!({"authUserId":user, "phone":login, "phoneConfirmed":true}),
    )
    .await)
    .await;

    let switch = |role| write(GRANT, json!({"authUserId":user,"role":role}));
    assert_eq!(
        write(GRANT, json!({"authUserId":admin,"role":"student"}))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        post(
            &app,
            GRANT,
            Some((user, &invited.token)),
            json!({"authUserId":teacher_user,"role":"administrator"})
        )
        .await
        .status(),
        StatusCode::UNAUTHORIZED
    );
    let expiry = "2099-01-01T00:00:00.000Z";
    let teacher_board = ok(write(
        GRANT,
        json!({"authUserId":user, "role":"teacher", "expiresAt":expiry}),
    )
    .await)
    .await;
    let staff_account = row(&teacher_board, "accounts", "authUserId", user);
    let staff_id = staff_account["teacherId"].as_str().unwrap();
    assert_eq!(staff_account["studentId"], student);
    assert_eq!(
        row(&teacher_board, "students", "studentId", student)["role"],
        "teacher"
    );
    assert_eq!(
        telegram(board_phone(contact)).await.status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        telegram(json!({"action":"attendance", "token":token}))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        ok(telegram(board_phone(login)).await).await["role"],
        "teacher"
    );

    let admin_board = ok(switch("administrator").await).await;
    assert_eq!(
        row(&admin_board, "teacherDirectory", "teacherId", staff_id)["role"],
        "administrator"
    );
    ok(write(
        "/api/admin/teachers/save",
        json!({"id":staff_id,"name":"Promoted roster teacher","phone":null,"email":null,"notes":null}),
    ).await).await;
    assert_eq!(
        write("/api/admin/teachers/remove", json!({"id":staff_id}))
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        telegram(board_phone(login)).await.status(),
        StatusCode::FORBIDDEN
    );
    let student_board = ok(switch("student").await).await;
    let account = row(&student_board, "accounts", "authUserId", user);
    assert_eq!(account["role"], "student");
    assert_eq!(account["teacherId"], staff_id);
    assert_eq!(account["studentId"], student);
    assert_eq!(account["verifiedPhone"], login);
    assert_eq!(account["expiresAt"], expiry);
    let SignInOutcome::SignedIn(session) = sign_in(&mut db, login, password, false, "", "", &[])
        .await
        .unwrap()
    else {
        panic!("changing roles must preserve the password");
    };
    assert_eq!(session.user_id, user);
    assert_eq!(
        post(
            &app,
            GRANT,
            Some((user, &session.token)),
            json!({"authUserId":teacher_user,"role":"administrator"})
        )
        .await
        .status(),
        StatusCode::FORBIDDEN
    );

    ok(write(DISABLE, json!({"authUserId":user})).await).await;
    assert_eq!(
        write(REISSUE, json!({"authUserId":user})).await.status(),
        StatusCode::BAD_REQUEST
    );
    let enabled = ok(write(
        GRANT,
        json!({"authUserId":user,"role":"student","active":true,"expiresAt":null}),
    )
    .await)
    .await;
    assert_eq!(
        row(&enabled, "accounts", "authUserId", user)["accessActive"],
        true
    );
    assert!(row(&enabled, "accounts", "authUserId", user)["expiresAt"].is_null());
    ok(write("/api/admin/teachers/remove", json!({"id":staff_id})).await).await;
    assert_eq!(switch("teacher").await.status(), StatusCode::CONFLICT);

    db.execute(
        "DELETE FROM app_accounts WHERE auth_user_id IN ($1, $2, $3)",
        &[&admin, &user, &teacher_user],
    )
    .await
    .unwrap();
    db.execute(r#"DELETE FROM neon_auth."user" WHERE id IN ($1::text::uuid,$2::text::uuid,$3::text::uuid)"#, &[&admin, &user, &teacher_user]).await.unwrap();
    db.execute(
        "DELETE FROM teachers WHERE id IN ($1::text::uuid,$2::text::uuid,$3::text::uuid)",
        &[&admin, &teacher, &staff_id],
    )
    .await
    .unwrap();
    db.execute(
        "DELETE FROM students WHERE id = $1::text::uuid",
        &[&student],
    )
    .await
    .unwrap();
    db.execute("DELETE FROM neon_auth.verification WHERE right(identifier, length($1)) = $1 OR right(identifier, length($2)) = $2", &[&format!(":{user}"), &format!(":roster:{student}")]).await.unwrap();
}
