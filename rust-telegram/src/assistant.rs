use std::collections::HashSet;

use crate::auth::Result;

pub(crate) struct ActiveQuestions(std::sync::Mutex<HashSet<i64>>);

impl Default for ActiveQuestions {
    fn default() -> Self {
        Self(std::sync::Mutex::new(HashSet::new()))
    }
}

impl ActiveQuestions {
    pub(crate) fn claim(self: &std::sync::Arc<Self>, chat: i64) -> Result<Option<ActiveQuestion>> {
        let mut active = self
            .0
            .lock()
            .map_err(|_| "assistant activity lock failed")?;
        if active.len() >= 3 || !active.insert(chat) {
            return Ok(None);
        }
        Ok(Some(ActiveQuestion {
            active: self.clone(),
            chat,
        }))
    }
}

pub(crate) struct ActiveQuestion {
    active: std::sync::Arc<ActiveQuestions>,
    chat: i64,
}

impl Drop for ActiveQuestion {
    fn drop(&mut self) {
        if let Ok(mut active) = self.active.0.lock() {
            active.remove(&self.chat);
        }
    }
}
