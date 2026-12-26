use axum::{Router, body::Body, http::Request};
use serde_json::Value;
use tower::{ServiceExt, util::Oneshot};

pub(crate) fn database_url() -> String {
    std::env::var("TEST_RAILWAY_DATABASE_URL")
        .expect("set TEST_RAILWAY_DATABASE_URL to a migrated disposable database")
}

pub(crate) fn signed_requests(
    router: Router,
    origin: &'static str,
    secret: &'static str,
) -> impl Fn(&str, &str, Option<Value>) -> Oneshot<Router, Request<Body>> {
    move |path: &str, actor: &str, change: Option<Value>| {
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
    }
}
