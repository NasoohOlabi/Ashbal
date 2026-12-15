use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
};

use tokio::sync::OnceCell;

use super::notebook_delta::EncodedNotebook;

#[derive(Eq, Hash, PartialEq)]
struct Key {
    subject: String,
    validator: String,
    gzip: bool,
    base: Option<String>,
}

#[derive(Default)]
pub(super) struct NotebookReads {
    active: Mutex<HashMap<Key, Weak<OnceCell<EncodedNotebook>>>>,
}

impl NotebookReads {
    pub(super) fn active(
        &self,
        subject: &str,
        validator: &str,
        gzip: bool,
        base: Option<&str>,
    ) -> Arc<OnceCell<EncodedNotebook>> {
        let key = Key {
            subject: subject.to_owned(),
            validator: validator.to_owned(),
            gzip,
            base: base.map(str::to_owned),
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
    use axum::body::Bytes;
    use std::future::pending;

    #[tokio::test]
    async fn only_overlapping_matching_reads_share_and_can_retry_after_cancellation() {
        let reads = NotebookReads::default();
        let first = reads.active("teacher-1", "snapshot-1", true, None);
        let second = reads.active("teacher-1", "snapshot-1", true, None);
        assert!(Arc::ptr_eq(&first, &second));
        let delta_a = reads.active("teacher-1", "snapshot-1", true, Some("v1:full:a:1:b"));
        let delta_a_dup = reads.active("teacher-1", "snapshot-1", true, Some("v1:full:a:1:b"));
        assert!(Arc::ptr_eq(&delta_a, &delta_a_dup));
        for separate in [
            reads.active("teacher-2", "snapshot-1", true, None),
            reads.active("teacher-1", "snapshot-2", true, None),
            reads.active("teacher-1", "snapshot-1", false, None),
            reads.active("teacher-1", "snapshot-1", true, Some("v1:full:a:1:b")),
            reads.active("teacher-1", "snapshot-1", true, Some("v1:full:a:2:c")),
        ] {
            assert!(!Arc::ptr_eq(&first, &separate));
        }
        assert!(!Arc::ptr_eq(
            &delta_a,
            &reads.active("teacher-1", "snapshot-1", true, Some("v1:full:a:2:c"))
        ));
        {
            let cancelled = first.get_or_try_init(|| pending::<Result<EncodedNotebook, ()>>());
            tokio::pin!(cancelled);
            assert!(futures_util::poll!(cancelled).is_pending());
        }
        let expected = EncodedNotebook {
            body: Bytes::from_static(b"notebook"),
            base: "v1:full:a:0:b".to_owned(),
            delta: false,
            gzip: true,
        };
        let encoded = second
            .get_or_try_init(|| async { Ok::<_, ()>(expected.clone()) })
            .await
            .unwrap();
        assert_eq!(first.get(), Some(encoded));
        drop(first);
        drop(second);
        assert!(
            reads
                .active("teacher-1", "snapshot-1", true, None)
                .get()
                .is_none()
        );
    }
}
