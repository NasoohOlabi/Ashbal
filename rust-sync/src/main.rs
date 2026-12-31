mod access;
mod admin_accounts;
mod api;
mod assets;
mod assistant;
mod auth_browser;
mod auth_get_session;
mod auth_invitation_profile;
mod auth_invite_link;
mod auth_profile;
mod auth_sign_in;
mod auth_telegram;
mod automatic_enrollment;
mod catalog;
mod catalog_legacy;
mod credentials;
mod desktop_checkins;
mod device_sessions;
mod direct_messages;
mod domain_string;
mod fingerprints;
mod google_contacts;
mod grade_sync;
mod guardian;
mod homework;
#[cfg(test)]
mod json_compression_tests;
mod ledger;
mod ledger_writes;
mod mcp_consent;
mod mcp_courses;
mod mcp_discovery;
mod mcp_http;
mod mcp_notebook;
mod mcp_operations;
mod mcp_tools;
mod mcp_workbook;
mod memorization;
mod notebook_focus;
mod notebook_history;
mod notebook_student;
mod notebook_summary;
mod oauth;
mod oauth_client;
mod oauth_dpop;
mod oauth_grant;
mod oauth_private_jwt;
mod production_db;
mod public_attendance;
mod qr_card_download;
mod qr_card_pdf;
mod qr_cards;
mod qr_scan;
mod qr_sessions;
mod roster_admin;
mod roster_photos;
mod session_identity;
mod staff_reads;
mod student_duplicates;
mod student_flags;
mod student_names;
mod student_search;
mod student_trash;
mod student_writes;
mod telegram_conversations;
mod telegram_student;
mod telegram_teacher;
#[cfg(test)]
mod test_support;
mod whatsapp;
mod writes;

use std::{env, path::PathBuf, sync::Arc, time::Duration};

use axum::{
    Router,
    body::Body,
    extract::Request,
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{any, get},
};
use futures_util::StreamExt;
use sanad_core::{
    database,
    http::CompressibleJson,
    notifications::PostgresListener,
    runtime::{Backoff, shutdown_signal},
    transport::{self, SocketAuth, SocketGrant, SocketPolicy},
};
use socketioxide::SocketIo;
use tower::ServiceExt;

async fn mark_json_projection(req: Request, next: Next) -> Response {
    // Opt in exact read projections only. In particular, keep credentials, pairing
    // codes, invitation links and message bodies out of the compression context.
    let projection = req.method() == axum::http::Method::GET
        && matches!(
            req.uri().path(),
            "/api/notebook"
                | "/api/admin"
                | "/api/student/attendance"
                | "/api/groups"
                | "/api/memorization"
                | "/api/points/options"
                | "/api/points/records"
                | "/api/admin/courses/points"
                | "/api/messages/direct/contacts"
                | "/api/messages/direct/rooms"
                | "/api/dawn-attendance"
                | "/api/dawn-report"
                | "/api/admin/dawn-attendance-journey"
                | "/api/public/dawn-attendance"
                | "/api/public/dawn-attendance-trend"
                | "/api/public/dawn-attendance-journey"
                | "/api/public/dawn-milestones"
        );
    let mut response = next.run(req).await;
    if projection {
        response.extensions_mut().insert(CompressibleJson);
    }
    response
}

fn compress_json(app: Router) -> Router {
    sanad_core::http::compress_json(app.layer(middleware::from_fn(mark_json_projection)))
}

fn workspace_listener(database_url: &str) -> Result<PostgresListener, Box<dyn std::error::Error>> {
    let mut config: tokio_postgres::Config = database_url.parse()?;
    if config.get_application_name().is_none() {
        config.application_name("ashbal-rust-workspace-listener");
    }
    Ok(PostgresListener::new(
        config,
        &["wartaq_workspace_changed"],
    )?)
}

async fn listen(listener: PostgresListener, io: SocketIo) {
    let mut delay = Backoff::default();
    loop {
        if let Ok(mut notifications) = listener.subscribe_no_tls().await {
            delay.reset();
            // Always repair changes missed during a disconnect before forwarding new hints.
            let _ = io.emit("workspace:changed", &[(); 0]).await;
            while let Some(Ok(notice)) = notifications.next().await {
                if notice.payload() == "ledger" {
                    let _ = io.emit("workspace:changed", &"ledger").await;
                } else {
                    let _ = io.emit("workspace:changed", &[(); 0]).await;
                }
            }
        }
        eprintln!("Workspace notification listener disconnected");
        tokio::time::sleep(delay.next_delay()).await;
    }
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let port: u16 = env::var("PORT").unwrap_or_else(|_| "3001".into()).parse()?;
    let public_url = env::var("BETTER_AUTH_URL").ok();
    let production = public_url.is_some();
    let origin = match public_url {
        Some(url) => url::Url::parse(&url)?.origin().ascii_serialization(),
        None => env::var("WORKSPACE_ORIGIN")?,
    };
    let database_url = env::var("DATABASE_URL")?;
    let secret = Arc::<str>::from(env::var("BETTER_AUTH_SECRET")?);
    let telegram_secret = env::var("TELEGRAM_WORKER_SECRET").ok();
    let api = api::create(
        &database_url,
        &origin,
        secret.clone(),
        telegram_secret.clone(),
    )?;
    let routes = api.router();
    let pool = api.pool().clone();
    let assistant_agent = ashbal_agent::Agent::from_env().unwrap_or_else(|_| {
        eprintln!("Assistant provider configuration unavailable; using built-in responses");
        ashbal_agent::Agent::without_model()
    });
    let assistant_build = env::var("RAILWAY_GIT_COMMIT_SHA")
        .ok()
        .filter(|value| {
            value.len() == 40
                && value
                    .bytes()
                    .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        })
        .map(Arc::<str>::from);
    let assistant_routes = assistant::router(
        pool.clone(),
        &origin,
        secret.clone(),
        assistant_agent,
        assistant_build,
    );
    let (stop_polls, shutdown) = tokio::sync::watch::channel(false);
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port)).await?;
    let address = listener.local_addr()?;
    let notifications = workspace_listener(&database_url)?;
    tokio::spawn(assistant::expire(pool.clone()));
    let mut app = Router::new()
        .merge(routes)
        .merge(assistant_routes)
        .merge(direct_messages::router(
            pool.clone(),
            origin.clone(),
            secret.clone(),
        ))
        .merge(qr_card_download::router(
            pool.clone(),
            secret.clone(),
            origin.starts_with("https://"),
        ))
        .merge(qr_sessions::router(
            pool.clone(),
            origin.clone(),
            secret.clone(),
        ));
    tokio::spawn(qr_card_download::maintain());
    let oauth_routes = oauth::router(
        pool.clone(),
        origin.parse()?,
        secret.clone(),
        origin.starts_with("https://"),
    );
    let tg_secret = telegram_secret.map(Arc::<str>::from);
    let public_mcp = {
        let pool = pool.clone();
        let origin = origin.clone();
        let secret = secret.clone();
        let worker_secret = tg_secret.clone();
        move |request: Request| {
            let (pool, origin, secret) = (pool.clone(), origin.clone(), secret.clone());
            let worker_secret = worker_secret.clone();
            async move {
                mcp_http::public(
                    &pool,
                    &origin,
                    Some(&secret),
                    worker_secret.as_deref(),
                    request,
                )
                .await
            }
        }
    };
    let page = move |request: Request| {
        let secret = secret.clone();
        async move { mcp_consent::page(request, &secret).await }
    };
    app = app
        .merge(oauth_routes.clone())
        .route("/mcp", any(public_mcp))
        .route("/mcp/login", any(page.clone()))
        .route("/mcp/consent", any(page));
    let discovery = Arc::new(mcp_discovery::Discovery::new(&origin)?);
    for path in [
        "/.well-known/oauth-protected-resource",
        "/.well-known/oauth-protected-resource/mcp",
        "/.well-known/oauth-authorization-server",
        "/.well-known/oauth-authorization-server/api/auth",
    ] {
        let discovery = discovery.clone();
        app = app.route(
            path,
            any(move |request: Request| async move {
                discovery
                    .handle(request.uri().path(), request.method())
                    .unwrap_or_else(|| StatusCode::NOT_FOUND.into_response())
            }),
        );
    }
    let tg_pool = pool.clone();
    let tg_origin = origin.clone();
    app = app.route(
        "/api/telegram/teacher-mcp",
        any(move |request: Request| {
            let (pool, origin, secret) = (tg_pool.clone(), tg_origin.clone(), tg_secret.clone());
            async move { mcp_http::telegram(&pool, &origin, secret.as_deref(), request).await }
        }),
    );
    let fingerprint_pool = pool.clone();
    let fingerprint_origin = origin.clone();
    app = app.route(
        "/api/desktop/fingerprints",
        any(move |request: Request| {
            let pool = fingerprint_pool.clone();
            let origin = fingerprint_origin.clone();
            async move { fingerprints::handle(&pool, &origin, request).await }
        }),
    );
    if production {
        tokio::spawn(database::maintain_pool(
            pool.clone(),
            Duration::from_secs(120),
            Duration::from_secs(15),
            true,
            shutdown.clone(),
        ));
        tokio::spawn(production_db::maintain(pool.clone()));
        app = app.route(
            "/health",
            get(move || async move { production_db::health(&pool).await }),
        );
    } else {
        app = app.route(
            "/health",
            get(|| async { axum::Json(serde_json::json!({"ok": true})) }),
        );
    }
    if let Some(root) = env::var_os("ASSET_DIR") {
        let root = Arc::new(PathBuf::from(root).canonicalize()?);
        if !root.is_dir() {
            return Err("ASSET_DIR must be a directory".into());
        }
        let static_files = Router::new().fallback(move |request: Request| {
            let root = root.clone();
            async move {
                let path = request.uri().path();
                if path.starts_with("/api/")
                    || path.starts_with("/.well-known/")
                    || path == "/mcp"
                    || path.starts_with("/mcp/")
                {
                    return StatusCode::NOT_FOUND.into_response();
                }
                let path = if path == "/attendance-station" {
                    "/"
                } else {
                    path
                }
                .to_owned();
                let method = request.method().clone();
                let headers = request.into_parts().0.headers;
                tokio::task::spawn_blocking(move || assets::serve(&root, &method, &path, &headers))
                    .await
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
            }
        });
        app = app.merge(static_files.layer(tower_http::compression::CompressionLayer::new()));
    }
    app = app.layer(middleware::from_fn(move |request: Request, next: Next| {
        let routes = oauth_routes.clone();
        async move {
            let mut response = next.run(request).await;
            let Some(continuation) = response
                .extensions_mut()
                .remove::<auth_browser::OAuthContinuation>()
            else {
                return response;
            };
            let mut authorize = Request::new(Body::empty());
            *authorize.uri_mut() = continuation.uri;
            authorize
                .headers_mut()
                .insert(header::COOKIE, continuation.cookie);
            authorize.headers_mut().insert(
                header::ACCEPT,
                axum::http::HeaderValue::from_static("application/json"),
            );
            let Ok(mut result) = routes.oneshot(authorize).await;
            if result.status().is_success() {
                for cookie in response.headers().get_all(header::SET_COOKIE) {
                    result
                        .headers_mut()
                        .append(header::SET_COOKIE, cookie.clone());
                }
            }
            result
        }
    }));
    app = compress_json(app);
    let issuer = format!("{origin}/api/auth");
    let (app, io) = transport::attach(
        app,
        SocketPolicy::BrowserOrBearer,
        &origin,
        None,
        shutdown,
        move |auth, headers| {
            let api = api.clone();
            let issuer = issuer.clone();
            async move {
                match auth {
                    SocketAuth::Browser { user_id } => api
                        .authorize_socket(&headers, &user_id)
                        .await
                        .then(SocketGrant::default),
                    SocketAuth::Desktop { .. } => {
                        // Sanad binds the handshake token to Authorization. Recheck the
                        // attendance grant and use its absolute expiration for disconnect.
                        let (_, expires) =
                            oauth_grant::attendance_courses(api.pool(), &issuer, &headers, false)
                                .await
                                .ok()??;
                        let expiry = std::time::UNIX_EPOCH
                            .checked_add(Duration::from_secs(expires.try_into().ok()?))?;
                        Some(SocketGrant {
                            expires_at: Some(expiry),
                            ..Default::default()
                        })
                    }
                }
            }
        },
    )?;
    let task = tokio::spawn(listen(notifications, io.clone()));
    #[expect(clippy::print_stdout, reason = "Report the bound address at startup")]
    {
        println!("Listening on http://127.0.0.1:{}", address.port());
    }
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown_signal()
            .await
            .expect("install shutdown signal handler");
        task.abort();
        // Let pending polls consume their Engine.IO close packets before canceling them.
        let _ = tokio::time::timeout(Duration::from_secs(2), io.close()).await;
        stop_polls.send_replace(true);
    })
    .await?;
    Ok(())
}
