use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use axum::{
    Router,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, StatusCode, header},
    response::{IntoResponse, Response},
    routing::get,
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use deadpool_postgres::Pool;
use ring::rand::{SecureRandom, SystemRandom};

use crate::{access, oauth, session_identity};

pub(crate) const FILENAME: &str = "ashbal-qr-cards.pdf";
const DOWNLOAD_PATH: &str = "/mcp/qr-cards";
const LIFETIME: Duration = Duration::from_secs(5 * 60);
const MAX_RECEIPTS: usize = 32;
const MAX_BYTES: usize = 32 * 1024 * 1024;
static RECEIPTS: Mutex<VecDeque<Receipt>> = Mutex::new(VecDeque::new());

#[derive(Clone)]
struct Receipt {
    id: String,
    expires: Instant,
    grant: oauth::Grant,
    pdf: Bytes,
}

fn prune(receipts: &mut VecDeque<Receipt>, now: Instant) {
    receipts.retain(|receipt| receipt.expires > now);
}

pub(crate) async fn maintain() {
    let mut timer = tokio::time::interval(Duration::from_secs(30));
    loop {
        timer.tick().await;
        if let Ok(mut receipts) = RECEIPTS.lock() {
            prune(&mut receipts, Instant::now());
        }
    }
}

pub(crate) fn keep(origin: &str, grant: &oauth::Grant, pdf: Bytes) -> Option<String> {
    if pdf.len() > MAX_BYTES {
        return None;
    }
    let mut random = [0; 16];
    SystemRandom::new().fill(&mut random).ok()?;
    let id = URL_SAFE_NO_PAD.encode(random);
    let url = format!("{origin}{DOWNLOAD_PATH}/{id}");
    let mut receipts = RECEIPTS.lock().ok()?;
    let now = Instant::now();
    prune(&mut receipts, now);
    let mut total_bytes = pdf.len()
        + receipts
            .iter()
            .map(|receipt| receipt.pdf.len())
            .sum::<usize>();
    while receipts.len() >= MAX_RECEIPTS || total_bytes > MAX_BYTES {
        total_bytes -= receipts.pop_front()?.pdf.len();
    }
    receipts.push_back(Receipt {
        id,
        expires: now + LIFETIME,
        grant: grant.clone(),
        pdf,
    });
    Some(url)
}

#[derive(Clone)]
struct Download {
    pool: Pool,
    secret: Arc<str>,
    secure: bool,
}

pub(crate) fn router(pool: Pool, secret: Arc<str>, secure: bool) -> Router {
    Router::new()
        .route(&format!("{DOWNLOAD_PATH}/{{id}}"), get(download))
        .with_state(Download {
            pool,
            secret,
            secure,
        })
}

async fn download(
    State(state): State<Download>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Response {
    let response = match find(&state, &id, &headers).await {
        Ok(Some(pdf)) => (
            [
                (header::CONTENT_TYPE, "application/pdf"),
                (
                    header::CONTENT_DISPOSITION,
                    "attachment; filename=\"ashbal-qr-cards.pdf\"",
                ),
            ],
            pdf,
        )
            .into_response(),
        Ok(None) => (
            StatusCode::NOT_FOUND,
            "This download is unavailable. Export the cards again in Ashbal MCP.",
        )
            .into_response(),
        Err(StatusCode::UNAUTHORIZED) => (
            StatusCode::UNAUTHORIZED,
            "Sign in to Ashbal as the administrator who exported the cards, then reopen this link.",
        )
            .into_response(),
        Err(status) => status.into_response(),
    };
    (
        [
            (header::CACHE_CONTROL, "private, no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::REFERRER_POLICY, "no-referrer"),
        ],
        response,
    )
        .into_response()
}

async fn find(
    state: &Download,
    id: &str,
    headers: &HeaderMap,
) -> Result<Option<Bytes>, StatusCode> {
    const UNAVAILABLE: StatusCode = StatusCode::SERVICE_UNAVAILABLE;
    if id.len() != 22
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return Ok(None);
    }
    let token = session_identity::token(headers, &state.secret, state.secure)
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let mut db = state.pool.get().await.map_err(|_| UNAVAILABLE)?;
    let tx = db.transaction().await.map_err(|_| UNAVAILABLE)?;
    let subject = session_identity::user_id(&*tx, &token)
        .await
        .map_err(|_| UNAVAILABLE)?
        .ok_or(StatusCode::UNAUTHORIZED)?;
    let receipt = {
        let mut receipts = RECEIPTS.lock().map_err(|_| UNAVAILABLE)?;
        prune(&mut receipts, Instant::now());
        receipts
            .iter()
            .find(|receipt| receipt.id == id && receipt.grant.user_id == subject)
            .cloned()
    };
    let Some(receipt) = receipt else {
        return Ok(None);
    };
    let admin = access::load(&tx, &subject)
        .await
        .map_err(|_| UNAVAILABLE)?
        .is_some_and(|grant| {
            grant.is_admin() && grant.can_read() && grant.can_write() && !grant.requires_setup()
        });
    if !admin {
        return Err(StatusCode::FORBIDDEN);
    }
    let active = receipt
        .grant
        .still_active(&*tx)
        .await
        .map_err(|_| UNAVAILABLE)?;
    tx.commit().await.map_err(|_| UNAVAILABLE)?;
    Ok((active && receipt.expires > Instant::now()).then_some(receipt.pdf))
}
