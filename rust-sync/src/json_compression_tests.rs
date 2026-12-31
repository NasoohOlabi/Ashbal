use super::*;
use axum::{
    body::to_bytes,
    http::{HeaderMap, Method},
};
use flate2::{Compression, read::GzDecoder, write::GzEncoder};
use std::io::{Read, Write};

fn json(bytes: impl Into<Body>) -> Response {
    Response::builder()
        .header(header::CONTENT_TYPE, "application/json;charset=utf-8")
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(header::VARY, "Origin")
        .body(bytes.into())
        .unwrap()
}

async fn request(
    method: Method,
    path: &str,
    encoding: Option<&str>,
    response: Response,
) -> (StatusCode, HeaderMap, Vec<u8>) {
    let (parts, body) = response.into_parts();
    let body = to_bytes(body, 1024 * 1024).await.unwrap();
    let app = compress_json(
        Router::new()
            .fallback(move || async move { Response::from_parts(parts, Body::from(body)) }),
    );
    let mut req = Request::builder().method(method).uri(path);
    if let Some(value) = encoding {
        req = req.header(header::ACCEPT_ENCODING, value);
    }
    let (mut parts, body) = app
        .oneshot(req.body(Body::empty()).unwrap())
        .await
        .unwrap()
        .into_parts();
    // Axum adds a content length to fixed-size responses.
    parts.headers.remove(header::CONTENT_LENGTH);
    (
        parts.status,
        parts.headers,
        to_bytes(body, 1024 * 1024).await.unwrap().to_vec(),
    )
}

#[tokio::test]
async fn large_json_gets_negotiate_gzip_and_keep_cache_headers() {
    let raw = serde_json::to_string(&"س".repeat(511)).unwrap();
    assert_eq!(raw.len(), 1024);
    for path in [
        "/api/points/options",
        "/api/points/records?kind=manual",
        "/api/admin/courses/points?courseId=1",
        "/api/groups",
        "/api/memorization?studentId=1",
        "/api/memorization?courseId=1",
        "/api/messages/direct/contacts",
        "/api/messages/direct/rooms",
        "/api/dawn-attendance",
        "/api/dawn-report",
        "/api/admin/dawn-attendance-journey",
        "/api/public/dawn-attendance",
        "/api/public/dawn-attendance-trend",
        "/api/public/dawn-attendance-journey",
        "/api/public/dawn-milestones?periods=1",
        "/api/admin",
        "/api/student/attendance",
    ] {
        for encoding in [
            Some("br, gzip"),
            Some("identity"),
            Some("gzip;q=0, *;q=1"),
            Some("br"),
            None,
        ] {
            let mut response = json(raw.clone());
            let cache = if path.starts_with("/api/public/") {
                "public, max-age=30"
            } else {
                "private, no-store"
            };
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, cache.parse().unwrap());
            let (status, headers, body) = request(Method::GET, path, encoding, response).await;
            assert_eq!(status, StatusCode::OK);
            assert_eq!(headers[header::CACHE_CONTROL], cache);
            let vary: Vec<_> = headers
                .get_all(header::VARY)
                .iter()
                .map(|h| h.to_str().unwrap())
                .collect();
            assert_eq!(vary, ["Origin", "accept-encoding"], "{path}");
            if encoding == Some("br, gzip") {
                assert_eq!(headers[header::CONTENT_ENCODING], "gzip");
                let mut decoded = Vec::new();
                GzDecoder::new(&body[..]).read_to_end(&mut decoded).unwrap();
                assert_eq!(decoded, raw.as_bytes());
            } else {
                assert!(!headers.contains_key(header::CONTENT_ENCODING));
                assert_eq!(body, raw.as_bytes());
            }
        }
    }
}

#[tokio::test]
async fn sensitive_and_unknown_routes_never_opt_in_even_for_large_json() {
    let raw = serde_json::to_string(&"x".repeat(2048)).unwrap();
    for path in [
        "/api/auth/get-session",
        "/api/device-accounts",
        "/api/me",
        "/api/auth/oauth2/authorize",
        "/api/auth/oauth2/token",
        "/mcp",
        "/api/admin/accounts/invite",
        "/api/admin/accounts/invite-message",
        "/api/admin/accounts/reset-password",
        "/api/auth/sign-in/invitation",
        "/api/attendance/qr/sessions",
        "/api/attendance/qr/sessions/1",
        "/api/admin/qr-cards/export",
        "/attendance-station/status",
        "/attendance-station/pair",
        "/api/messages/direct/history",
        "/api/points/options/secret",
    ] {
        let (_, headers, body) = request(Method::GET, path, Some("gzip"), json(raw.clone())).await;
        assert!(!headers.contains_key(header::CONTENT_ENCODING), "{path}");
        assert_eq!(body, raw.as_bytes());
    }
}

#[tokio::test]
async fn only_successful_large_json_reads_without_cookies_are_eligible() {
    let raw = "x".repeat(2048);
    let mut error = json(raw.clone());
    *error.status_mut() = StatusCode::FORBIDDEN;
    let mut cookie = json(raw.clone());
    cookie
        .headers_mut()
        .insert(header::SET_COOKIE, "example=1".parse().unwrap());
    for (method, response) in [
        (Method::POST, json(raw.clone())),
        (Method::HEAD, json(raw.clone())),
        (Method::GET, json("x".repeat(1023))),
        (Method::GET, raw.into_response()),
        (Method::GET, error),
        (Method::GET, cookie),
    ] {
        let (_, headers, _) = request(method, "/api/points/options", Some("gzip"), response).await;
        assert!(!headers.contains_key(header::CONTENT_ENCODING));
    }
}

#[tokio::test]
async fn notebook_encoding_and_conditional_responses_pass_through_once() {
    let raw = serde_json::to_vec(&(0..2000).collect::<Vec<_>>()).unwrap();
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(&raw).unwrap();
    let encoded = encoder.finish().unwrap();
    assert!(encoded.len() > 1024);
    let mut response = json(encoded.clone());
    response
        .headers_mut()
        .insert(header::CONTENT_ENCODING, "gzip".parse().unwrap());
    response.headers_mut().insert(
        header::VARY,
        "accept-encoding, x-notebook-base".parse().unwrap(),
    );
    response
        .headers_mut()
        .insert(header::ETAG, r#"W/"snapshot""#.parse().unwrap());
    let expected = response.headers().clone();
    let (_, headers, body) = request(Method::GET, "/api/notebook", Some("gzip"), response).await;
    assert_eq!(headers, expected);
    assert_eq!(body, encoded);

    let mut response = Response::new(Body::empty());
    *response.status_mut() = StatusCode::NOT_MODIFIED;
    *response.headers_mut() = expected;
    response.headers_mut().remove(header::CONTENT_ENCODING);
    let expected = response.headers().clone();
    let (status, headers, body) =
        request(Method::GET, "/api/notebook", Some("gzip"), response).await;
    assert_eq!(status, StatusCode::NOT_MODIFIED);
    assert_eq!(headers, expected);
    assert!(body.is_empty());
}
