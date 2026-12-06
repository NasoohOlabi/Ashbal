use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
};

use axum::body::Bytes;
use tokio::sync::OnceCell;

#[derive(Eq, Hash, PartialEq)]
struct Key {
    subject: String,
    validator: String,
    gzip: bool,
}

#[derive(Default)]
pub(super) struct NotebookReads {
    active: Mutex<HashMap<Key, Weak<OnceCell<Bytes>>>>,
}

impl NotebookReads {
    pub(super) fn active(
        &self,
        subject: &str,
        validator: &str,
        gzip: bool,
    ) -> Arc<OnceCell<Bytes>> {
        let key = Key {
            subject: subject.to_owned(),
            validator: validator.to_owned(),
            gzip,
        };
        let mut active = self.active.lock().expect("lock active notebook reads");
        active.retain(|_, flight| flight.strong_count() > 0);
        if let Some(flight) = active.get(&key).and_then(Weak::upgrade) {
            return flight;
        }
        let flight = Arc::new(OnceCell::new());
        active.insert(key, Arc::downgrade(&flight));
        flight
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::future::pending;

    #[tokio::test]
    async fn only_overlapping_matching_reads_share_and_can_retry_after_cancellation() {
        let reads = NotebookReads::default();
        let first = reads.active("teacher-1", "snapshot-1", true);
        let second = reads.active("teacher-1", "snapshot-1", true);
        assert!(Arc::ptr_eq(&first, &second));
        for separate in [
            reads.active("teacher-2", "snapshot-1", true),
            reads.active("teacher-1", "snapshot-2", true),
            reads.active("teacher-1", "snapshot-1", false),
        ] {
            assert!(!Arc::ptr_eq(&first, &separate));
        }
        {
            let cancelled = first.get_or_try_init(|| pending::<Result<Bytes, ()>>());
            tokio::pin!(cancelled);
            assert!(futures_util::poll!(cancelled).is_pending());
        }
        let bytes = second
            .get_or_try_init(|| async { Ok::<_, ()>(Bytes::from_static(b"notebook")) })
            .await
            .unwrap();
        assert_eq!(first.get(), Some(bytes));
        drop(first);
        drop(second);
        assert!(
            reads
                .active("teacher-1", "snapshot-1", true)
                .get()
                .is_none()
        );
    }
}
