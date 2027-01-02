use futures_util::future::join_all;
use sanad_core::{
    delivery::{Batch, WorkerMode, run_worker},
    messaging::push::{
        Channel, Delivery as Outcome, Locale, PROVIDER_TIMEOUT, PROVIDER_TTL, classify_response,
        private_payload,
    },
};
use url::Url;
use webpush::{Keys, Subscription, VapidKey};

use super::*;

const LEASE: Duration = Duration::from_secs(60);
const CONTACT_CLAIM: &str = include_str!("push/contact.sql");

#[derive(Clone, Copy)]
enum Queue {
    Direct,
    Contact,
}

pub(super) struct Delivery {
    signer: webpush::Client,
    http: reqwest::Client,
}

impl Delivery {
    pub(super) fn new(key: VapidKey, origin: &str) -> Option<Self> {
        Some(Self {
            signer: webpush::Client::new(key, origin)
                .ok()?
                .with_ttl(PROVIDER_TTL)
                .with_topic("ashbal-direct-message"),
            http: reqwest::Client::builder()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(PROVIDER_TIMEOUT)
                .build()
                .ok()?,
        })
    }

    pub(super) fn request(
        &self,
        subscription: &Subscription,
        language: &str,
    ) -> Option<reqwest::Request> {
        if !allowed_endpoint(&subscription.endpoint) {
            return None;
        }
        let language = match language {
            "ar" => Locale::Ar,
            "en" => Locale::En,
            _ => return None,
        };
        let payload = private_payload(language).to_string();
        self.signer
            .request(subscription, payload.as_bytes())
            .ok()?
            .try_into()
            .ok()
    }

    fn contact_request(
        &self,
        subscription: &Subscription,
        language: &str,
        review: bool,
    ) -> Option<reqwest::Request> {
        if !allowed_endpoint(&subscription.endpoint) || !matches!(language, "ar" | "en") {
            return None;
        }
        let kind = if review {
            "ashbal-contact-review"
        } else {
            "ashbal-contact-reply"
        };
        let payload = json!({"kind": kind, "language": language}).to_string();
        self.signer
            .clone()
            .with_topic(kind)
            .request(subscription, payload.as_bytes())
            .ok()?
            .try_into()
            .ok()
    }
}

pub(super) fn start(pool: &Pool, origin: &str) -> Option<Arc<Delivery>> {
    let value = std::env::var("WEB_PUSH_VAPID_KEY").ok()?;
    let Some(delivery) = value
        .parse()
        .ok()
        .and_then(|key| Delivery::new(key, origin))
        .map(Arc::new)
    else {
        eprintln!("Direct message push configuration is invalid");
        return None;
    };
    tokio::spawn(run(pool.clone(), Arc::clone(&delivery)));
    tokio::spawn(reminders(pool.clone(), Arc::clone(&delivery)));
    Some(delivery)
}

// Subscription URLs come from the client. Only the supported providers may
// receive requests, including when a previously stored subscription is sent.
fn allowed_endpoint(endpoint: &str) -> bool {
    if endpoint.len() > 2000 {
        return false;
    }
    let Ok(url) = Url::parse(endpoint) else {
        return false;
    };
    url.as_str() == endpoint
        && url.scheme() == "https"
        && url.port().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && match url.host_str() {
            Some("fcm.googleapis.com") => url.path().starts_with("/fcm/send/"),
            Some("updates.push.services.mozilla.com") => url.path().starts_with("/wpush/"),
            Some("web.push.apple.com") => url.path().len() > 1,
            Some(host) => host.ends_with(".notify.windows.com") && url.query().is_some(),
            None => false,
        }
}

pub(super) async fn config(
    State(app): State<AppState>,
    headers: HeaderMap,
) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, &headers, false)?;
    let mut client = app.pool.get().await?;
    let tx = snapshot(&mut client).await?;
    auth.authorize(&tx).await?;
    tx.commit().await?;
    Ok(Json(json!({
        "publicKey": app.push.as_ref().map(|push| push.signer.public_key())
    })))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Status {
        endpoint: String,
    },
    Enable {
        subscription: Subscription,
        language: String,
    },
    Disable {
        endpoint: String,
    },
}

pub(super) async fn subscription(
    State(app): State<AppState>,
    request: Request,
) -> Result<Json<Value>, Problem> {
    let auth = Auth::from_headers(&app, request.headers(), true)?;
    let action: Action = json_body(request).await?;
    let endpoint = match &action {
        Action::Enable { subscription, .. } => &subscription.endpoint,
        Action::Status { endpoint } | Action::Disable { endpoint } => endpoint,
    };
    if !allowed_endpoint(endpoint) {
        return Err(Problem::Invalid);
    }
    let mut client = app.pool.get().await?;
    let tx = client.transaction().await?;
    auth.authorize(&tx).await?;
    // Lock the session through registration and serialize its subscription limit.
    let session_id: String = tx
        .query_opt(
            r#"SELECT id::text FROM neon_auth.session
               WHERE token = $1 AND "userId" = $2::text::uuid
                 AND "expiresAt" > statement_timestamp() FOR UPDATE"#,
            &[&auth.token, &auth.subject],
        )
        .await?
        .ok_or(Problem::Unauthorized)?
        .get(0);
    let enabled = match action {
        Action::Status { endpoint } => {
            tx.query_one(
                r#"SELECT EXISTS (SELECT 1 FROM public.direct_message_push_subscriptions
               WHERE endpoint = $1 AND session_id = $2::text::uuid)"#,
                &[&endpoint, &session_id],
            )
            .await?
            .get::<_, bool>(0)
                && app.push.is_some()
        }
        Action::Enable {
            subscription,
            language,
        } => {
            if app.push.is_none() {
                return Err(Problem::Unavailable);
            }
            if !matches!(language.as_str(), "en" | "ar") || subscription.validate().is_err() {
                return Err(Problem::Invalid);
            }
            let inserted = tx
                .execute(
                    r#"INSERT INTO public.direct_message_push_subscriptions AS p
                       (endpoint, session_id, p256dh, auth, language)
                   SELECT $1, $2::text::uuid, $3, $4, $5
                   WHERE (SELECT count(*) FROM public.direct_message_push_subscriptions
                          WHERE session_id = $2::text::uuid AND endpoint <> $1) < 8
                   ON CONFLICT (endpoint) DO UPDATE SET
                       session_id = excluded.session_id, p256dh = excluded.p256dh,
                       auth = excluded.auth, language = excluded.language,
                       pending_message_id = CASE WHEN p.session_id = excluded.session_id
                         THEN p.pending_message_id END,
                       pending_contact_id = CASE WHEN p.session_id = excluded.session_id
                         THEN p.pending_contact_id END
                   WHERE (p.p256dh, p.auth) = (excluded.p256dh, excluded.auth)"#,
                    &[
                        &subscription.endpoint,
                        &session_id,
                        &subscription.keys.p256dh,
                        &subscription.keys.auth,
                        &language,
                    ],
                )
                .await?;
            if inserted != 1 {
                return Err(Problem::Conflict);
            }
            true
        }
        Action::Disable { endpoint } => {
            tx.execute(
                "DELETE FROM public.direct_message_push_subscriptions
                 WHERE endpoint = $1 AND session_id = $2::text::uuid",
                &[&endpoint, &session_id],
            )
            .await?;
            false
        }
    };
    tx.commit().await?;
    Ok(Json(json!({ "enabled": enabled })))
}

// Claim once per subscribed browser across replicas, independently of message delivery.
async fn reminders(pool: Pool, delivery: Arc<Delivery>) {
    loop {
        match reminder_batch(&pool, &delivery).await {
            Ok(8) => continue,
            Ok(_) => (),
            Err(_) => eprintln!("Homework reminder queue unavailable"),
        }
        sleep(Duration::from_secs(60)).await;
    }
}

async fn reminder_batch(pool: &Pool, delivery: &Delivery) -> Result<usize, Problem> {
    let rows = pool
        .get()
        .await?
        .query(include_str!("reminders.sql"), &[])
        .await?;
    let count = rows.len();
    let signer = delivery
        .signer
        .clone()
        .with_topic("ashbal-homework")
        .with_ttl(Duration::from_secs(300));
    let signer = &signer;
    join_all(rows.into_iter().map(|row| async move {
        let subscription = Subscription {
            endpoint: row.get("endpoint"),
            keys: Keys {
                p256dh: row.get("p256dh"),
                auth: row.get("auth"),
            },
        };
        if !allowed_endpoint(&subscription.endpoint) {
            return;
        }
        let payload = json!({"kind":"ashbal-homework","language":row.get::<_,String>("language")})
            .to_string();
        let Some(request) = signer
            .request(&subscription, payload.as_bytes())
            .ok()
            .and_then(|req| req.try_into().ok())
        else {
            return;
        };
        if !delivery
            .http
            .execute(request)
            .await
            .is_ok_and(|r| r.status().is_success())
        {
            eprintln!("Homework reminder delivery failed");
        }
    }))
    .await;
    Ok(count)
}

async fn run(pool: Pool, delivery: Arc<Delivery>) {
    let (_stop, shutdown) = tokio::sync::watch::channel(false);
    let pool = &pool;
    let delivery = &delivery;
    run_worker(WorkerMode::Direct, shutdown, |sweep| async move {
        match dispatch(pool, delivery, sweep).await {
            Ok(0) => Batch::Idle(None),
            Ok(_) => Batch::More,
            Err(_) => {
                eprintln!("Direct message push queue unavailable");
                Batch::Unavailable
            }
        }
    })
    .await;
}

pub(super) async fn claim(pool: &Pool) -> Result<Vec<Row>, Problem> {
    let db = pool.get().await?;
    Ok(db
        .query(
            r#"WITH next AS (
             SELECT endpoint FROM public.direct_message_push_subscriptions
             WHERE pending_message_id IS NOT NULL AND attempt_at <= statement_timestamp()
             ORDER BY attempt_at LIMIT 8 FOR UPDATE SKIP LOCKED
           ), claimed AS (
             UPDATE public.direct_message_push_subscriptions p
             SET attempt_at = statement_timestamp() + make_interval(secs => $1)
             FROM next WHERE p.endpoint = next.endpoint RETURNING p.*
           )
           SELECT p.endpoint, p.session_id::text, p.pending_message_id::text, p.p256dh,
             p.auth, p.language,
             s."expiresAt" > statement_timestamp()
             AND m.created_at > statement_timestamp() - interval '30 minutes'
             AND EXISTS (SELECT 1 FROM public.ashbal_direct_message_accounts() a
                         WHERE a.subject = s."userId" AND a.setup_complete)
             AND EXISTS (
               SELECT 1 FROM public.ashbal_direct_message_peers(s."userId", m.author_subject) r
               WHERE (r.staff_subject, r.peer_subject, r.peer_is_student) =
                     (m.staff_subject, m.peer_subject, m.peer_is_student)
             ) AS eligible
           FROM claimed p JOIN neon_auth.session s ON s.id = p.session_id
           JOIN public.direct_messages m ON m.id = p.pending_message_id"#,
            &[&(LEASE.as_secs_f64())],
        )
        .await?)
}

async fn dispatch(pool: &Pool, delivery: &Delivery, sweep: bool) -> Result<usize, Problem> {
    if sweep {
        pool.get()
            .await?
            .execute(
                r#"DELETE FROM public.direct_message_push_subscriptions p USING neon_auth.session s
               WHERE p.session_id = s.id AND s."expiresAt" <= statement_timestamp()"#,
                &[],
            )
            .await?;
    }
    let mut count = 0;
    for queue in [Queue::Direct, Queue::Contact] {
        let batch = match queue {
            Queue::Direct => claim(pool).await?,
            Queue::Contact => {
                pool.get()
                    .await?
                    .query(CONTACT_CLAIM, &[&LEASE.as_secs_f64()])
                    .await?
            }
        };
        count += batch.len();
        for result in join_all(
            batch
                .into_iter()
                .map(|row| deliver(pool, delivery, queue, row)),
        )
        .await
        {
            result?;
        }
    }
    Ok(count)
}

async fn deliver(pool: &Pool, delivery: &Delivery, queue: Queue, row: Row) -> Result<(), Problem> {
    let subscription = Subscription {
        endpoint: row.get("endpoint"),
        keys: Keys {
            p256dh: row.get("p256dh"),
            auth: row.get("auth"),
        },
    };
    let remove = if row.get::<_, bool>("eligible") {
        let request = match queue {
            Queue::Direct => delivery.request(&subscription, row.get("language")),
            Queue::Contact => {
                delivery.contact_request(&subscription, row.get("language"), row.get("review"))
            }
        };
        match request {
            Some(request) => {
                let Ok(response) = delivery.http.execute(request).await else {
                    eprintln!("Direct message push request failed");
                    return Ok(());
                };
                let status = response.status().as_u16();
                match classify_response(Channel::Direct, Some(status), None) {
                    Outcome::Unsubscribe => true,
                    Outcome::Complete => false,
                    Outcome::Retry(_) => {
                        eprintln!("Direct message push provider returned HTTP {status}");
                        return Ok(());
                    }
                }
            }
            None => true,
        }
    } else {
        false
    };
    let session: &str = row.get("session_id");
    let slot = match queue {
        Queue::Direct => "pending_message_id",
        Queue::Contact => "pending_contact_id",
    };
    let message: &str = row.get(slot);
    let sql = if remove {
        "DELETE FROM public.direct_message_push_subscriptions".to_owned()
    } else {
        format!("UPDATE public.direct_message_push_subscriptions SET {slot} = NULL")
    };
    pool.get()
        .await?
        .execute(
            &format!(
                "{sql} WHERE endpoint = $1 AND session_id = $2::text::uuid
                  AND {slot} = $3::text::uuid"
            ),
            &[&subscription.endpoint, &session, &message],
        )
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests;

#[cfg(test)]
#[test]
fn endpoints_are_restricted_to_provider_routes() {
    for endpoint in [
        "https://fcm.googleapis.com/fcm/send/fixture",
        "https://updates.push.services.mozilla.com/wpush/v2/fixture",
        "https://web.push.apple.com/fixture",
        "https://wns2.notify.windows.com/?token=fixture",
    ] {
        assert!(allowed_endpoint(endpoint));
    }
    for endpoint in [
        "http://fcm.googleapis.com/fcm/send/fixture",
        "https://fcm.googleapis.com:444/fcm/send/fixture",
        "https://fcm.googleapis.com/unrelated",
        "https://fcm.googleapis.com@127.0.0.1/fcm/send/fixture",
        "https://private.railway.internal/fixture",
        "https://web.push.apple.com.example.test/fixture",
    ] {
        assert!(!allowed_endpoint(endpoint));
    }
}
