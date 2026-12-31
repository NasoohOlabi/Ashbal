use std::{
    future::Future,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use serde_json::json;
use teloxide_core::types::{Update, UpdateKind};

use crate::{
    Telegram,
    storage::{Storage, now},
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const RECEIPT_TTL_MS: i64 = 6 * 24 * 60 * 60 * 1_000;

/// A poller persists each new update's receipt before invoking its handler.
/// Run only one poller against a given Telegram bot and state database.
pub struct Poller<'a> {
    telegram: &'a Telegram,
    storage: &'a Storage,
    ready: Arc<AtomicBool>,
    last_prune: Option<Instant>,
}

impl<'a> Poller<'a> {
    pub fn new(telegram: &'a Telegram, storage: &'a Storage) -> Self {
        Self {
            telegram,
            storage,
            ready: Arc::default(),
            last_prune: None,
        }
    }

    pub fn ready(&self) -> bool {
        self.ready.load(Ordering::Relaxed)
    }

    pub(crate) fn readiness(&self) -> Arc<AtomicBool> {
        self.ready.clone()
    }

    /// Processes a single provider batch. Updates below the saved offset are skipped.
    /// Rejected updates are recorded as received, and receipt failures stop the batch.
    pub async fn poll_once<V, H, F, N, NF>(
        &mut self,
        validate: &mut V,
        handle: &mut H,
        notify_failure: &mut N,
    ) -> Result<()>
    where
        V: FnMut(&Update) -> bool,
        H: FnMut(Update) -> F,
        F: Future<Output = Result<()>>,
        N: FnMut(Update) -> NF,
        NF: Future<Output = ()>,
    {
        if self
            .last_prune
            .is_none_or(|last| last.elapsed() > Duration::from_secs(300))
        {
            self.storage.prune()?;
            self.last_prune = Some(Instant::now());
        }
        let mut offset = read_offset(self.storage)?;
        let updates = match self.telegram.updates(offset, self.ready()).await {
            Ok(updates) => updates,
            Err(error) => {
                self.ready.store(false, Ordering::Relaxed);
                return Err(error.into());
            }
        };
        self.ready.store(true, Ordering::Relaxed);
        for update in updates {
            if i64::from(update.id.0) < i64::from(offset) {
                continue;
            }
            let accepted = !matches!(update.kind, UpdateKind::Error(_)) && validate(&update);
            // Teloxide accepts i32 offsets. Refuse to acknowledge an unrepresentable
            // offset so a later poll cannot silently discard the update.
            let next = i32::try_from(u64::from(update.id.0) + 1)?;
            let expires = now()? + RECEIPT_TTL_MS;
            if let Err(error) = self.storage.set("offset", &json!(next), expires) {
                self.ready.store(false, Ordering::Relaxed);
                notify_failure(update).await;
                return Err(error);
            }
            offset = next;
            if !accepted || handle(update.clone()).await.is_err() {
                notify_failure(update).await;
            }
        }
        Ok(())
    }

    /// Retries provider or state failures after the worker's existing three-second delay.
    pub async fn run<V, H, F, N, NF>(
        &mut self,
        mut validate: V,
        mut handle: H,
        mut notify_failure: N,
    ) -> !
    where
        V: FnMut(&Update) -> bool,
        H: FnMut(Update) -> F,
        F: Future<Output = Result<()>>,
        N: FnMut(Update) -> NF,
        NF: Future<Output = ()>,
    {
        loop {
            if self
                .poll_once(&mut validate, &mut handle, &mut notify_failure)
                .await
                .is_err()
            {
                self.ready.store(false, Ordering::Relaxed);
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
        }
    }
}

fn read_offset(storage: &Storage) -> Result<i32> {
    match storage.get("offset")? {
        None => Ok(0),
        Some(value) => Ok(value.as_i64().ok_or("invalid stored offset")?.try_into()?),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, extract::State, routing::post};
    use base64::{Engine, engine::general_purpose::STANDARD};
    use rusqlite::Connection;
    use serde_json::Value;
    use std::{
        path::PathBuf,
        sync::Mutex,
        time::{SystemTime, UNIX_EPOCH},
    };
    use tokio::task::JoinHandle;

    async fn provider(
        updates: Value,
    ) -> Result<(Telegram, Arc<Mutex<Vec<Value>>>, JoinHandle<()>)> {
        let requests = Arc::new(Mutex::new(Vec::<Value>::new()));
        let app = Router::new()
            .route(
                "/bottest/GetUpdates",
                post(
                    move |State(requests): State<Arc<Mutex<Vec<Value>>>>,
                          Json(body): Json<Value>| async move {
                        requests.lock().unwrap().push(body);
                        Json(json!({"ok": true, "result": updates}))
                    },
                ),
            )
            .with_state(requests.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
        let address = listener.local_addr()?;
        let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let telegram = Telegram::new("test", format!("http://{address}/").parse()?)?;
        Ok((telegram, requests, task))
    }

    fn database_path(test: &str) -> Result<PathBuf> {
        Ok(std::env::temp_dir().join(format!(
            "ashbal-poll-{test}-{}-{}.sqlite",
            std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_nanos()
        )))
    }

    fn message(id: u32) -> Value {
        json!({"update_id": id, "message": {"message_id": 7, "date": 1, "chat": {"id": 2, "type": "private"}, "text": "hello"}})
    }

    #[tokio::test]
    async fn receipt_survives_failure_restart_and_duplicate_delivery() -> Result<()> {
        let (telegram, requests, task) = provider(json!([message(42)])).await?;
        let path = database_path("restart")?;
        let key = STANDARD.encode([37; 32]);
        let calls = Arc::new(Mutex::new(Vec::new()));
        let failures = Arc::new(Mutex::new(Vec::new()));
        let mut validate = |_: &Update| true;
        let mut handler = {
            let calls = calls.clone();
            move |update: Update| {
                calls.lock().unwrap().push(update.id.0);
                async { Err("synthetic handler failure".into()) }
            }
        };
        let mut notify = {
            let failures = failures.clone();
            move |update: Update| {
                failures.lock().unwrap().push(update.id.0);
                async {}
            }
        };
        {
            let storage = Storage::open(&path, &key)?;
            let mut poller = Poller::new(&telegram, &storage);
            poller
                .poll_once(&mut validate, &mut handler, &mut notify)
                .await?;
            assert!(poller.ready());
            assert_eq!(storage.get("offset")?, Some(json!(43)));
        }
        {
            let storage = Storage::open(&path, &key)?;
            let mut restarted = Poller::new(&telegram, &storage);
            restarted
                .poll_once(&mut validate, &mut handler, &mut notify)
                .await?;
        }
        assert_eq!(*calls.lock().unwrap(), vec![42]);
        assert_eq!(*failures.lock().unwrap(), vec![42]);
        let sent = requests.lock().unwrap();
        assert_eq!(sent[0]["offset"], 0);
        assert_eq!(sent[1]["offset"], 43);
        assert_eq!(sent[1]["timeout"], 1);
        task.abort();
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[tokio::test]
    async fn acknowledges_trailing_unsupported_and_invalid_updates() -> Result<()> {
        let (telegram, requests, task) = provider(json!([
            {"update_id": 42, "unrecognized_kind": {}},
            message(45),
            {"update_id": 47, "callback_query": {"id": "missing-sender"}},
        ]))
        .await?;
        let storage = Storage::open(":memory:", &STANDARD.encode([37; 32]))?;
        let mut poller = Poller::new(&telegram, &storage);
        let mut validated = Vec::new();
        let mut failed = Vec::new();
        let mut validate = |update: &Update| {
            validated.push(update.id.0);
            false
        };
        let mut handle = |_: Update| async { panic!("rejected update reached the handler") };
        let mut notify = |update: Update| {
            failed.push(update.id.0);
            async {}
        };
        poller
            .poll_once(&mut validate, &mut handle, &mut notify)
            .await?;
        assert_eq!(storage.get("offset")?, Some(json!(48)));
        poller
            .poll_once(&mut validate, &mut handle, &mut notify)
            .await?;
        assert_eq!(requests.lock().unwrap()[1]["offset"], 48);
        assert_eq!(validated, [45]);
        assert_eq!(failed, [42, 45, 47]);
        task.abort();
        Ok(())
    }

    #[tokio::test]
    async fn retries_a_failed_receipt_before_handling_later_updates() -> Result<()> {
        let (telegram, requests, task) = provider(json!([message(42), message(44)])).await?;
        let path = database_path("receipt-error")?;
        let storage = Storage::open(&path, &STANDARD.encode([37; 32]))?;
        let db = Connection::open(&path)?;
        db.execute_batch(
            "CREATE TRIGGER reject_receipt BEFORE INSERT ON state WHEN NEW.key = 'offset'
             BEGIN SELECT RAISE(FAIL, 'synthetic receipt failure'); END;",
        )?;
        let mut poller = Poller::new(&telegram, &storage);
        let mut handled = Vec::new();
        let mut handle = |update: Update| {
            handled.push(update.id.0);
            async { Ok(()) }
        };
        let mut notify = |update: Update| {
            assert_eq!(update.id.0, 42);
            db.execute_batch("DROP TRIGGER reject_receipt").unwrap();
            async {}
        };
        let result = poller
            .poll_once(&mut |_| true, &mut handle, &mut notify)
            .await;
        assert_eq!(storage.get("offset")?, None);
        assert_eq!(result.unwrap_err().to_string(), "synthetic receipt failure");
        assert!(!poller.ready());
        poller
            .poll_once(&mut |_| true, &mut handle, &mut notify)
            .await?;
        assert_eq!(handled, [42, 44]);
        assert_eq!(storage.get("offset")?, Some(json!(45)));
        assert_eq!(requests.lock().unwrap()[1]["offset"], 0);
        task.abort();
        drop(db);
        drop(storage);
        std::fs::remove_file(path)?;
        Ok(())
    }

    #[tokio::test]
    async fn skips_replayed_callbacks_before_validation_or_notification() -> Result<()> {
        let (telegram, requests, task) = provider(json!([{
            "update_id": 42,
            "callback_query": {
                "id": "synthetic-callback", "chat_instance": "test", "data": "menu",
                "from": {"id": 2, "is_bot": false, "first_name": "Test"},
                "message": message(42)["message"],
            },
        }]))
        .await?;
        let storage = Storage::open(":memory:", &STANDARD.encode([37; 32]))?;
        let mut handle = |update: Update| async move {
            let UpdateKind::CallbackQuery(callback) = update.kind else {
                panic!("expected a callback query")
            };
            assert_eq!(callback.data.as_deref(), Some("menu"));
            assert_eq!(callback.message.unwrap().id().0, 7);
            Ok(())
        };
        let mut notify = |_: Update| async { panic!("callback replay triggered a notification") };
        Poller::new(&telegram, &storage)
            .poll_once(&mut |_| true, &mut handle, &mut notify)
            .await?;
        let mut validations = 0;
        Poller::new(&telegram, &storage)
            .poll_once(
                &mut |_| {
                    validations += 1;
                    false
                },
                &mut |_: Update| async { panic!("callback replay reached the handler") },
                &mut notify,
            )
            .await?;
        assert_eq!(validations, 0);
        assert_eq!(requests.lock().unwrap()[1]["offset"], 43);
        task.abort();
        Ok(())
    }
}
