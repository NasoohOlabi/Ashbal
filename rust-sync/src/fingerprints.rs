use axum::{
    Json,
    body::to_bytes,
    extract::Request,
    http::{Method, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use deadpool_postgres::Pool;
use ring::{
    aead,
    rand::{SecureRandom, SystemRandom},
};
use serde::Deserialize;
use serde_json::json;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Input {
    source_id: String,
    student_id: String,
    template: String,
    #[serde(default)]
    dry_run: bool,
}

fn key(value: &str) -> Option<aead::LessSafeKey> {
    let bytes = STANDARD.decode(value).ok()?;
    Some(aead::LessSafeKey::new(
        aead::UnboundKey::new(&aead::AES_256_GCM, &bytes).ok()?,
    ))
}

fn aad(source: &str, student: &str) -> Vec<u8> {
    format!("ashbal:fingerprint:v1\0{source}\0{student}").into_bytes()
}

fn encrypt(
    key: &aead::LessSafeKey,
    source: &str,
    student: &str,
    plaintext: &[u8],
) -> Option<([u8; 12], Vec<u8>)> {
    let mut nonce = [0; 12];
    SystemRandom::new().fill(&mut nonce).ok()?;
    let mut ciphertext = plaintext.to_vec();
    key.seal_in_place_append_tag(
        aead::Nonce::assume_unique_for_key(nonce),
        aead::Aad::from(aad(source, student)),
        &mut ciphertext,
    )
    .ok()?;
    Some((nonce, ciphertext))
}

fn decrypt(
    key: &aead::LessSafeKey,
    source: &str,
    student: &str,
    nonce: &[u8],
    ciphertext: &[u8],
) -> Option<Vec<u8>> {
    let nonce: [u8; 12] = nonce.try_into().ok()?;
    let mut value = ciphertext.to_vec();
    let plaintext = key
        .open_in_place(
            aead::Nonce::assume_unique_for_key(nonce),
            aead::Aad::from(aad(source, student)),
            &mut value,
        )
        .ok()?;
    Some(plaintext.to_vec())
}

pub(crate) async fn handle(pool: &Pool, origin: &str, request: Request) -> Response {
    let mut response = serve(pool, origin, request).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}

async fn serve(pool: &Pool, origin: &str, request: Request) -> Response {
    if request.method() != Method::POST {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    let Ok(Some(value)) = crate::oauth_dpop::one_header(request.headers(), "authorization", 4096)
    else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Some((scheme, token)) = crate::oauth_dpop::authorization(value) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if !scheme.eq_ignore_ascii_case("Bearer") {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let hash = crate::oauth::hash(token.as_bytes());
    let Ok(secret) = std::env::var("FINGERPRINT_ENCRYPTION_KEY") else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let Some(key) = key(&secret) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let Ok(body) = to_bytes(request.into_body(), 100_000).await else {
        return StatusCode::PAYLOAD_TOO_LARGE.into_response();
    };
    let Ok(input) = serde_json::from_slice::<Input>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let Ok(plain) = STANDARD.decode(&input.template) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if input.source_id.is_empty()
        || input.source_id.len() > 200
        || input.source_id.chars().any(char::is_control)
        || !crate::ledger::valid_uuid(&input.student_id)
        || plain.is_empty()
        || plain.len() > 65536
    {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let Ok(mut db) = pool.get().await else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let Ok(tx) = db.transaction().await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let resource = format!("{origin}/api/auth/oauth2/userinfo");
    let row = match crate::oauth_grant::access_row(&*tx, &hash, Some(&resource)).await {
        Ok(Some(row)) => row,
        Ok(None) => return StatusCode::UNAUTHORIZED.into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let Ok(scopes) = serde_json::from_value::<Vec<String>>(row.get("scopes")) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let Ok(resources) = serde_json::from_value::<Vec<String>>(row.get("resources")) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if row.get::<_, String>("client") != crate::oauth_client::ATTENDANCE
        || !crate::oauth_client::attendance_scopes(&scopes)
        || !scopes.iter().any(|s| s == "attendance:fingerprints")
        || resources != [resource.as_str()]
        || row
            .get::<_, Option<serde_json::Value>>("confirmation")
            .is_some()
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Ok(available) = tx.query_one(r#"SELECT EXISTS (SELECT 1 FROM neon_auth."oauthResource" r JOIN neon_auth."oauthClientResource" cr ON cr."resourceId"=r.identifier WHERE r.identifier=$1 AND cr."clientId"=$2 AND NOT COALESCE(r.disabled,false))"#, &[&resource, &crate::oauth_client::ATTENDANCE]).await else { return StatusCode::INTERNAL_SERVER_ERROR.into_response(); };
    if !available.get::<_, bool>(0) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let user: String = row.get("user");
    let grant = match crate::access::load(&tx, &user).await {
        Ok(Some(grant)) => grant,
        Ok(None) => return StatusCode::FORBIDDEN.into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    if grant.requires_setup() || !grant.can_write_desktop() {
        return StatusCode::FORBIDDEN.into_response();
    }
    let row = match tx.query_opt("SELECT id::text, active, teacher_id::text FROM students WHERE id = $1::text::uuid AND id::text = $1 FOR SHARE", &[&input.student_id]).await {
        Ok(Some(row)) => row,
        Ok(None) => return StatusCode::BAD_REQUEST.into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    let student: String = row.get(0);
    if !grant.is_admin()
        && (!row.get::<_, bool>(1)
            || row.get::<_, Option<String>>(2).as_deref() != Some(grant.id()))
    {
        return StatusCode::FORBIDDEN.into_response();
    }
    if !input.dry_run {
        let Some((nonce, ciphertext)) = encrypt(&key, &input.source_id, &student, &plain) else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        if tx.execute("INSERT INTO fingerprint_templates (source_id, student_id, nonce, ciphertext) VALUES ($1, $2::text::uuid, $3, $4) ON CONFLICT (source_id) DO NOTHING", &[&input.source_id, &student, &&nonce[..], &ciphertext]).await.is_err() { return StatusCode::INTERNAL_SERVER_ERROR.into_response(); }
    }
    let Ok(row) = tx.query_opt(
        "SELECT student_id::text, nonce, ciphertext FROM fingerprint_templates WHERE source_id = $1",
        &[&input.source_id],
    ).await else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let Some(row) = row else {
        return Json(json!({"status":"missing"})).into_response();
    };
    let old_student: String = row.get(0);
    let old_nonce: Vec<u8> = row.get(1);
    let old_ciphertext: Vec<u8> = row.get(2);
    if old_student != student {
        return StatusCode::CONFLICT.into_response();
    }
    let Some(old_value) = decrypt(
        &key,
        &input.source_id,
        &old_student,
        &old_nonce,
        &old_ciphertext,
    ) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    if old_value != plain {
        return StatusCode::CONFLICT.into_response();
    }
    if tx.commit().await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    Json(json!({"status":"matched"})).into_response()
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn encryption_binds_identity_and_detects_tampering() {
        let key = key(&STANDARD.encode([7; 32])).unwrap();
        let (nonce, ciphertext) =
            encrypt(&key, "source", "student", b"synthetic template").unwrap();
        assert_eq!(
            decrypt(&key, "source", "student", &nonce, &ciphertext).unwrap(),
            b"synthetic template"
        );
        assert!(decrypt(&key, "other", "student", &nonce, &ciphertext).is_none());
        let mut changed = ciphertext;
        changed[0] ^= 1;
        assert!(decrypt(&key, "source", "student", &nonce, &changed).is_none());
    }
}
