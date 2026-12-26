use axum::{
    Json,
    body::to_bytes,
    extract::Request,
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::{
    digest,
    rand::{SecureRandom, SystemRandom},
};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio_postgres::Transaction;

use crate::{auth_browser, ledger};

const PREFIX: &str = "wartaq:telegram:";

#[derive(Deserialize)]
#[serde(tag = "action", deny_unknown_fields)]
enum Input {
    #[serde(rename = "login")]
    Login { phone: String },
    #[serde(rename = "login-phone")]
    LoginPhone { phone: String },
    #[serde(rename = "attendance")]
    Attendance { token: String },
    #[serde(rename = "assistant-access")]
    AssistantAccess { token: String },
    #[serde(rename = "unlink")]
    Unlink { token: String },
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub(crate) fn hash(value: &[u8]) -> String {
    hex(digest::digest(&digest::SHA256, value).as_ref())
}

pub(crate) fn token_prefix(token: &str) -> String {
    format!("{PREFIX}{}:", hash(token.as_bytes()))
}

pub(crate) fn binding(fields: &[&str]) -> String {
    hash(
        serde_json::to_string(fields)
            .expect("strings serialize")
            .as_bytes(),
    )
}

fn reply(status: StatusCode, value: Value) -> Response {
    (
        status,
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::CONTENT_TYPE, "application/json;charset=utf-8"),
        ],
        Json(value),
    )
        .into_response()
}

fn unavailable() -> Response {
    reply(StatusCode::FORBIDDEN, json!({"error":"Unavailable"}))
}

// Check the credential after locking the account so revocations and phone changes
// cannot race an authorized operation.
pub(crate) async fn grant_is_live(
    tx: &Transaction<'_>,
    identifier: &str,
    binding: &str,
    subject: &str,
) -> Result<bool, tokio_postgres::Error> {
    Ok(tx
        .query_opt(
            r#"SELECT 1 FROM neon_auth.verification
               WHERE identifier = $1 AND value = $2 AND "expiresAt" > now()
                 AND EXISTS (SELECT 1 FROM neon_auth."user" WHERE id = $3::text::uuid)
               FOR SHARE"#,
            &[&identifier, &binding, &subject],
        )
        .await?
        .is_some())
}

async fn login(
    tx: &Transaction<'_>,
    value: &str,
    allow_teacher: bool,
) -> Result<Response, Box<dyn std::error::Error + Send + Sync>> {
    let Some(phone) = auth_browser::phone(value) else {
        return Ok(StatusCode::BAD_REQUEST.into_response());
    };
    // Roster phone matches must never override a missing or unavailable sign-in account.
    let Some(row) = tx
        .query_opt(
            r#"SELECT a.auth_user_id, a.role,
                      (CASE a.role WHEN 'student' THEN a.student_id ELSE a.teacher_id END)::text
               FROM app_accounts a JOIN neon_auth."user" u ON u.id::text = a.auth_user_id
               LEFT JOIN students s ON s.id = a.student_id LEFT JOIN teachers t ON t.id = a.teacher_id
               WHERE a.verified_phone = $1 AND a.active AND (a.expires_at IS NULL OR a.expires_at > now())
                 AND ((a.role = 'student' AND s.active AND s.deleted_at IS NULL)
                   OR ($2::boolean AND a.role = 'teacher' AND t.active AND t.archived_at IS NULL
                       AND (t.expires_at IS NULL OR t.expires_at > now())))
               FOR UPDATE OF a"#,
            &[&phone, &allow_teacher],
        )
        .await?
    else {
        return Ok(unavailable());
    };
    let subject: &str = row.get(0);
    let role: &str = row.get(1);
    let id: &str = row.get(2);
    if !ledger::valid_uuid(subject) || !ledger::valid_uuid(id) {
        return Ok(unavailable());
    }
    let grant_binding = if role == "student" {
        binding(&[subject, &phone, id])
    } else {
        binding(&["teacher", subject, &phone, id])
    };
    let mut random = [0u8; 32];
    SystemRandom::new()
        .fill(&mut random)
        .map_err(|_| "random generation failed")?;
    let token = URL_SAFE_NO_PAD.encode(random);
    let identifier = format!("{}{subject}", token_prefix(&token));
    tx.execute("DELETE FROM neon_auth.verification WHERE starts_with(identifier, $1) AND \"expiresAt\" <= now()", &[&PREFIX]).await?;
    tx.execute("INSERT INTO neon_auth.verification (id, identifier, value, \"expiresAt\") VALUES (gen_random_uuid(), $1, $2, now() + interval '30 days')", &[&identifier, &grant_binding]).await?;
    Ok(reply(
        StatusCode::OK,
        if allow_teacher {
            json!({"token":token,"role":role})
        } else {
            json!({"token":token})
        },
    ))
}

async fn student_request(
    tx: &Transaction<'_>,
    token: &str,
    include_attendance: bool,
) -> Result<Response, Box<dyn std::error::Error + Send + Sync>> {
    let prefix = token_prefix(token);
    let Some(credential) = tx.query_opt("SELECT identifier FROM neon_auth.verification WHERE starts_with(identifier, $1) AND \"expiresAt\" > now()", &[&prefix]).await? else { return Ok(unavailable()); };
    let identifier: &str = credential.get(0);
    let subject = &identifier[prefix.len()..];
    // Older roster-only grants have no account subject. Require a fresh contact.
    if !ledger::valid_uuid(subject) {
        return Ok(unavailable());
    }
    let Some(account) = tx
        .query_opt(
            "SELECT student_id::text, verified_phone FROM app_accounts
         WHERE auth_user_id = $1 AND role = 'student' AND active
           AND (expires_at IS NULL OR expires_at > now()) FOR UPDATE",
            &[&subject],
        )
        .await?
    else {
        return Ok(unavailable());
    };
    let id: &str = account.get(0);
    let Some(number) = account.get::<_, Option<&str>>(1).filter(|v| !v.is_empty()) else {
        return Ok(unavailable());
    };
    if !grant_is_live(tx, identifier, &binding(&[subject, number, id]), subject).await? {
        return Ok(unavailable());
    }
    let Some(student) = tx
        .query_opt(
            "SELECT id::text, name, group_name FROM students
         WHERE id = $1::text::uuid AND active AND deleted_at IS NULL FOR SHARE",
            &[&id],
        )
        .await?
    else {
        return Ok(unavailable());
    };
    let result = if include_attendance {
        ledger::student_attendance(tx, student.get(0), student.get(1), student.get(2)).await?
    } else {
        json!({"ok":true})
    };
    Ok(reply(StatusCode::OK, result))
}

pub(crate) async fn handle(
    pool: &deadpool_postgres::Pool,
    request: Request,
    secret: Option<&str>,
) -> Response {
    let expected = format!("Bearer {}", secret.unwrap_or_default());
    let supplied = request
        .headers()
        .get(header::AUTHORIZATION)
        .map(|h| h.as_bytes())
        .unwrap_or_default();
    #[allow(deprecated)]
    if secret.is_none_or(str::is_empty)
        || ring::constant_time::verify_slices_are_equal(supplied, expected.as_bytes()).is_err()
    {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if request.method() != Method::POST {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let Ok(body) = to_bytes(request.into_body(), 1024).await else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let Ok(input) = serde_json::from_slice::<Input>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let mut client = match pool.get().await {
        Ok(client) => client,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let tx = match client.transaction().await {
        Ok(tx) => tx,
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let result = match input {
        Input::Login { phone } => login(&tx, &phone, false).await,
        Input::LoginPhone { phone } => login(&tx, &phone, true).await,
        Input::Attendance { token }
        | Input::AssistantAccess { token }
        | Input::Unlink { token }
            if !valid_token(&token) =>
        {
            return StatusCode::BAD_REQUEST.into_response();
        }
        Input::Attendance { token } => student_request(&tx, &token, true).await,
        Input::AssistantAccess { token } => student_request(&tx, &token, false).await,
        Input::Unlink { token } => {
            let prefix = token_prefix(&token);
            tx.execute(
                "DELETE FROM neon_auth.verification WHERE starts_with(identifier, $1)",
                &[&prefix],
            )
            .await
            .map(|_| reply(StatusCode::OK, json!({"ok":true})))
            .map_err(Into::into)
        }
    };
    match result {
        Ok(response) => match tx.commit().await {
            Ok(()) => response,
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
        },
        Err(error) if error.is::<ledger::InvalidData>() => {
            reply(StatusCode::BAD_REQUEST, json!({"error":"Invalid request"}))
        }
        Err(_) => reply(
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({"error":"Server error"}),
        ),
    }
}

pub(crate) fn valid_token(token: &str) -> bool {
    token.len() == 43
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

#[cfg(test)]
mod tests {
    use super::{binding, handle, token_prefix, valid_token};
    use axum::{
        body::{Body, to_bytes},
        http::{Request, StatusCode},
    };
    use ring::rand::{SecureRandom, SystemRandom};
    use serde_json::{Value, json};

    #[test]
    fn validates_grant_tokens() {
        assert!(valid_token(&"A".repeat(43)));
        assert!(!valid_token(&"A".repeat(42)));
    }

    #[tokio::test]
    #[ignore = "requires TEST_RAILWAY_DATABASE_URL"]
    async fn student_phone_grants_require_a_current_account_in_disposable_database() {
        let database_url = crate::test_support::database_url();
        let config: tokio_postgres::Config = database_url.parse().unwrap();
        let pool = deadpool_postgres::Pool::builder(deadpool_postgres::Manager::new(
            config,
            tokio_postgres::NoTls,
        ))
        .runtime(deadpool_postgres::Runtime::Tokio1)
        .build()
        .unwrap();
        let db = pool.get().await.unwrap();
        let mut random = [0u8; 4];
        SystemRandom::new().fill(&mut random).unwrap();
        let suffix = u32::from_be_bytes(random) % 1_000_000_000;
        let phone = format!("+199{suffix:09}");
        let row = db.query_one("INSERT INTO students (id, name, whatsapp) VALUES (gen_random_uuid(), 'Synthetic telegram test', $1) RETURNING id::text", &[&phone]).await.unwrap();
        let student: String = row.get(0);
        let request = |value: Value| {
            Request::builder()
                .method("POST")
                .uri("/api/telegram/student")
                .header("authorization", "Bearer synthetic-secret")
                .header("content-type", "application/json")
                .body(Body::from(value.to_string()))
                .unwrap()
        };
        let call = |value| handle(&pool, request(value), Some("synthetic-secret"));
        let sign_in = |phone: &str| call(json!({"action":"login-phone", "phone":phone}));
        let attendance = |token: &str| call(json!({"action":"attendance", "token":token}));
        let assistant_access =
            |token: &str| call(json!({"action":"assistant-access", "token":token}));
        assert_eq!(sign_in(&phone).await.status(), StatusCode::FORBIDDEN);

        let legacy_token = format!("{suffix:09}{}", "R".repeat(34));
        let legacy_identifier = format!("{}roster:{student}", token_prefix(&legacy_token));
        let legacy_binding = binding(&["roster", &student, &phone]);
        db.execute(
            r#"INSERT INTO neon_auth.verification (identifier, value, "expiresAt")
               VALUES ($1, $2, now() + interval '1 day')"#,
            &[&legacy_identifier, &legacy_binding],
        )
        .await
        .unwrap();

        let teacher: String = db
            .query_one(
                "INSERT INTO teachers (id, auth_user_id, name, access_mode, phone)
                 SELECT id, id::text, 'Synthetic Telegram duplicate', 'read_write', $1
                 FROM (SELECT gen_random_uuid() id) v RETURNING id::text",
                &[&phone],
            )
            .await
            .unwrap()
            .get(0);
        let account: String = db
            .query_one(
                "SELECT ashbal_provision_roster_student($1::text::uuid)",
                &[&student],
            )
            .await
            .unwrap()
            .get(0);
        assert_eq!(sign_in(&phone).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            attendance(&legacy_token).await.status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            assistant_access(&legacy_token).await.status(),
            StatusCode::FORBIDDEN
        );
        db.execute(
            "DELETE FROM teachers WHERE id = $1::text::uuid",
            &[&teacher],
        )
        .await
        .unwrap();
        let response = sign_in(&phone).await;
        assert_eq!(response.status(), StatusCode::OK);
        let login: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(login["role"], "student");
        let unused: bool = db.query_one(
            "SELECT ashbal_unused_roster_student(a) FROM app_accounts a WHERE auth_user_id = $1",
            &[&account],
        ).await.unwrap().get(0);
        assert!(
            !unused,
            "a live Telegram grant must prevent identity adoption"
        );
        let token = login["token"].as_str().unwrap();
        let response = assistant_access(token).await;
        assert_eq!(response.status(), StatusCode::OK);
        let result: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(result, json!({"ok":true}));
        let response = attendance(token).await;
        assert_eq!(response.status(), StatusCode::OK);
        let result: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(result["student"]["studentId"], student);
        assert_eq!(result["attendance"], json!([]));
        assert_eq!(
            attendance(&legacy_token).await.status(),
            StatusCode::FORBIDDEN
        );

        let replacement = format!("+198{suffix:09}");
        db.execute(
            "UPDATE app_accounts SET verified_phone = $2 WHERE auth_user_id = $1",
            &[&account, &replacement],
        )
        .await
        .unwrap();
        assert_eq!(sign_in(&phone).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(attendance(token).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            assistant_access(token).await.status(),
            StatusCode::FORBIDDEN
        );
        let response = sign_in(&replacement).await;
        assert_eq!(response.status(), StatusCode::OK);
        let replacement_login: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        let replacement_token = replacement_login["token"].as_str().unwrap();
        db.execute(
            "UPDATE app_accounts SET active = false WHERE auth_user_id = $1",
            &[&account],
        )
        .await
        .unwrap();
        assert_eq!(sign_in(&replacement).await.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            attendance(replacement_token).await.status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(
            assistant_access(replacement_token).await.status(),
            StatusCode::FORBIDDEN
        );
        for token in [token, replacement_token, &legacy_token] {
            assert_eq!(
                call(json!({"action":"unlink", "token":token}))
                    .await
                    .status(),
                StatusCode::OK
            );
        }
        db.execute(
            "DELETE FROM app_accounts WHERE auth_user_id = $1",
            &[&account],
        )
        .await
        .unwrap();
        db.execute(
            r#"DELETE FROM neon_auth."user" WHERE id = $1::text::uuid"#,
            &[&account],
        )
        .await
        .unwrap();
        db.execute(
            "DELETE FROM students WHERE id = $1::text::uuid",
            &[&student],
        )
        .await
        .unwrap();
    }
}
