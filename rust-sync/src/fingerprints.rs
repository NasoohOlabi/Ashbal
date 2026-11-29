use crate::ledger::valid_uuid;
use axum::{
    Json,
    body::to_bytes,
    extract::Request,
    http::{HeaderValue, Method, StatusCode, header},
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

fn authorized(headers: &axum::http::HeaderMap, token: &str) -> bool {
    if headers.get_all(header::AUTHORIZATION).iter().count() != 1 {
        return false;
    }
    let Some(provided) = headers
        .get(header::AUTHORIZATION)
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
    else {
        return false;
    };
    #[allow(deprecated)]
    ring::constant_time::verify_slices_are_equal(token.as_bytes(), provided.as_bytes()).is_ok()
}

pub(crate) async fn handle(pool: &Pool, request: Request) -> Response {
    let mut response = serve(pool, request).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn serve(pool: &Pool, request: Request) -> Response {
    let (Ok(token), Ok(secret)) = (
        std::env::var("FINGERPRINT_API_TOKEN"),
        std::env::var("FINGERPRINT_ENCRYPTION_KEY"),
    ) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    if token.len() < 43 || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let Some(key) = key(&secret) else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    if !authorized(request.headers(), &token) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let method = request.method().clone();
    if method != Method::GET && method != Method::POST {
        return StatusCode::METHOD_NOT_ALLOWED.into_response();
    }
    if method == Method::GET {
        let Ok(db) = pool.get().await else {
            return StatusCode::SERVICE_UNAVAILABLE.into_response();
        };
        let Ok(rows) = db.query("SELECT source_id, student_id::text, nonce, ciphertext FROM fingerprint_templates ORDER BY source_id", &[]).await else { return StatusCode::INTERNAL_SERVER_ERROR.into_response(); };
        let mut result = Vec::with_capacity(rows.len());
        for row in rows {
            let source: String = row.get(0);
            let student: String = row.get(1);
            let nonce: Vec<u8> = row.get(2);
            let ciphertext: Vec<u8> = row.get(3);
            let Some(value) = decrypt(&key, &source, &student, &nonce, &ciphertext) else {
                return StatusCode::INTERNAL_SERVER_ERROR.into_response();
            };
            result.push(json!({"sourceId": source, "studentId": student, "template": STANDARD.encode(value)}));
        }
        return Json(json!({"templates": result})).into_response();
    }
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
        || !valid_uuid(&input.student_id)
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
    let student = input.student_id;
    match tx
        .query_opt(
            "SELECT 1 FROM students WHERE id = $1::text::uuid AND id::text = $1 FOR SHARE",
            &[&student],
        )
        .await
    {
        Ok(Some(_)) => {}
        Ok(None) => return StatusCode::BAD_REQUEST.into_response(),
        Err(_) => return StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
    let Some((nonce, ciphertext)) = encrypt(&key, &input.source_id, &student, &plain) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let Ok(inserted) = tx.execute("INSERT INTO fingerprint_templates (source_id, student_id, nonce, ciphertext) VALUES ($1, $2::text::uuid, $3, $4) ON CONFLICT (source_id) DO NOTHING", &[&input.source_id, &student, &&nonce[..], &ciphertext]).await else { return StatusCode::INTERNAL_SERVER_ERROR.into_response(); };
    if inserted == 0 {
        let Ok(Some(row)) = tx.query_opt("SELECT student_id::text, nonce, ciphertext FROM fingerprint_templates WHERE source_id = $1", &[&input.source_id]).await else { return StatusCode::INTERNAL_SERVER_ERROR.into_response(); };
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
    }
    if tx.commit().await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    StatusCode::NO_CONTENT.into_response()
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
    #[test]
    fn bearer_requires_exact_long_token() {
        let mut headers = axum::http::HeaderMap::new();
        let token = "a".repeat(43);
        headers.insert(
            header::AUTHORIZATION,
            format!("Bearer {token}").parse().unwrap(),
        );
        assert!(authorized(&headers, &token));
        assert!(!authorized(&headers, &"b".repeat(43)));
        headers.append(header::AUTHORIZATION, "Bearer other".parse().unwrap());
        assert!(!authorized(&headers, &token));
    }
}
