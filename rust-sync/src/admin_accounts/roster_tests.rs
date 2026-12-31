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

#[tokio::test]
#[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
async fn guardian_invites_are_explicit_scoped_and_revocable() {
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
    let sibling: &str = ids.get(2);
    db.execute(r#"INSERT INTO neon_auth."user" (id, name, email) VALUES ($1::text::uuid, 'Roster test admin', $1 || '@example.test')"#, &[&admin]).await.unwrap();
    db.execute(r#"INSERT INTO neon_auth.session ("userId", token, "expiresAt") VALUES ($1::text::uuid, $1, now() + interval '1 hour')"#, &[&admin]).await.unwrap();
    db.execute("INSERT INTO teachers (id, auth_user_id, name, access_mode) VALUES ($1::text::uuid, $1, 'Roster test admin', 'read_write')", &[&admin]).await.unwrap();
    db.execute("INSERT INTO app_accounts (auth_user_id, role, teacher_id) VALUES ($1, 'administrator', $1::text::uuid)", &[&admin]).await.unwrap();

    let write = |path, body| post(&app, path, Some((admin, admin)), body);

    let digits = u32::from_str_radix(&student[..8], 16).unwrap();
    let phone = format!("+199{digits:010}");
    let formatted = format!("001 (99) {digits:010}");
    let phone = phone.as_str();
    for (id, number) in [(student, phone), (sibling, formatted.as_str())] {
        db.execute(
            "INSERT INTO students (id,name,whatsapp) VALUES ($1::text::uuid,$1,$2)",
            &[&id, &number],
        )
        .await
        .unwrap();
        db.query_one(
            "SELECT ashbal_provision_roster_student($1::text::uuid)",
            &[&id],
        )
        .await
        .unwrap();
    }
    let family = super::FAMILY;
    let invite =
        json!({"action":"invite","confirmed":true,"phone":phone,"studentIds":[student,sibling]});
    let review = ok(write(family, json!({"action":"review","phone":phone})).await).await;
    assert_eq!(review["candidates"].as_array().unwrap().len(), 2);
    assert_eq!(review["linked"], json!([]));
    let mut invalid = invite.clone();
    invalid["studentIds"] = json!([student, admin]);
    assert_eq!(write(family, invalid).await.status(), StatusCode::CONFLICT);
    let issued = ok(write(family, invite.clone()).await).await;
    assert_eq!(
        write(family, invite.clone()).await.status(),
        StatusCode::CONFLICT
    );
    // A later matching contact never expands an existing approval.
    let other: String = db
        .query_one(
            "INSERT INTO students(id,name,whatsapp) VALUES (gen_random_uuid(),'Another learner',$1) RETURNING id::text",
            &[&phone],
        )
        .await
        .unwrap()
        .get(0);
    let other_user: String = db
        .query_one(
            "SELECT ashbal_provision_roster_student($1::text::uuid)",
            &[&other],
        )
        .await
        .unwrap()
        .get(0);
    db.execute(r#"INSERT INTO neon_auth.session ("userId",token,"expiresAt") VALUES($1::text::uuid,$1,now()+interval '1 hour')"#,&[&other_user]).await.unwrap();
    let get = crate::test_support::signed_requests(app.clone(), ORIGIN, SECRET);
    let own = ok(get("/api/student/attendance", &other_user, None)
        .await
        .unwrap())
    .await;
    assert_eq!(own["student"]["studentId"], other);
    assert!(own.get("children").is_none());
    let path = "/api/student/achievements";
    assert_eq!(
        get(path, admin, None).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    for (id, payload) in [
        (student, json!({"kind":"memorization","page":4})),
        (&other, json!({"kind":"memorization","page":1})),
        (&other, json!({"kind":"memorization","page":2})),
        (
            &other,
            json!({"kind":"memorization_correction","page":2,"removed":true}),
        ),
        (
            &other,
            json!({"kind":"memorization","page":3,"partial":true}),
        ),
        (
            &other,
            json!({"kind":"cst","date":"2026-03-05","sabr":"Part 1","mark":"95","request":{"private":true}}),
        ),
    ] {
        db.execute(
            "INSERT INTO events(id,teacher_id,student_id,actor,client_time,payload)
            VALUES(gen_random_uuid(),$1::text::uuid,$2::text::uuid,$1,now(),$3)",
            &[&admin, &id, &payload],
        )
        .await
        .unwrap();
    }
    assert_eq!(
        ok(get(path, &other_user, None).await.unwrap()).await,
        json!({"pages":[1],"assessments":[{"date":"2026-03-05","sabr":"Part 1","mark":"95"}]})
    );
    let code = issued["code"].as_str().unwrap();
    let SignInOutcome::SignedIn(session) =
        redeem_invitation(&mut db, code, "", "", &[]).await.unwrap()
    else {
        panic!()
    };
    let user = &session.user_id;
    let token = &session.token;
    let fetch = |path: &'static str| {
        let cookie =
            crate::auth_get_session::signed_cookie("session_token", token, SECRET, false, false);
        app.clone().oneshot(
            Request::get(path)
                .header("x-user-id", user)
                .header("cookie", cookie.split(';').next().unwrap())
                .body(Body::empty())
                .unwrap(),
        )
    };
    assert_eq!(
        ok(fetch("/api/me").await.unwrap()).await["account"]["guardian"],
        true
    );
    assert_eq!(fetch(path).await.unwrap().status(), StatusCode::FORBIDDEN);
    let read = ok(fetch("/api/student/attendance").await.unwrap()).await;
    assert_eq!(read["children"].as_array().unwrap().len(), 2);
    assert!(read["children"][0].get("events").is_none());
    assert_eq!(
        fetch("/api/notebook").await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        post(&app, family, Some((user, token)), invite.clone())
            .await
            .status(),
        StatusCode::FORBIDDEN
    );
    let password = crate::auth_sign_in::session_token().unwrap();
    ok(post(
        &app,
        "/api/me/invitation-profile",
        Some((user, token)),
        json!({"newPassword":password}),
    )
    .await)
    .await;
    assert!(matches!(
        sign_in(&mut db, phone, &password, true, "", "", &[])
            .await
            .unwrap(),
        SignInOutcome::SignedIn(_)
    ));
    db.execute(
        "UPDATE app_accounts SET active=false WHERE student_id=$1::text::uuid",
        &[&sibling],
    )
    .await
    .unwrap();
    let read = ok(fetch("/api/student/attendance").await.unwrap()).await;
    assert_eq!(read["children"].as_array().unwrap().len(), 1);
    assert_eq!(read["children"][0]["student"]["studentId"], student);
    ok(write(
        family,
        json!({"action":"revoke","phone":phone,"revision":issued["revision"]}),
    )
    .await)
    .await;
    assert_eq!(
        fetch("/api/me").await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
    db.execute(
        "UPDATE app_accounts SET active=true WHERE student_id=$1::text::uuid",
        &[&sibling],
    )
    .await
    .unwrap();
    let issued = ok(write(family, invite).await).await;
    db.execute(
        "UPDATE students SET whatsapp=NULL WHERE id=$1::text::uuid",
        &[&sibling],
    )
    .await
    .unwrap();
    assert!(matches!(
        redeem_invitation(&mut db, issued["code"].as_str().unwrap(), "", "", &[])
            .await
            .unwrap(),
        SignInOutcome::InvalidCredentials
    ));
}
