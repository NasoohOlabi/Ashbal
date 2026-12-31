use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use super::model::{Answers, Rubric};
use crate::writes::Error;

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Report {
    pub(super) answers: Answers,
    pub(super) official: Answers,
    pub(super) pending: BTreeSet<String>,
    #[serde(default)]
    pub(super) family_note: String,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Operation {
    Approve,
    ApproveSelected,
    RemoveSelected,
    RemoveSelectedAndApproveRest,
    RemoveReport,
    Undo,
}

impl Report {
    pub(super) fn submit(&mut self, rubric: &Rubric, changes: Answers) -> Result<bool, Error> {
        if self.answers.is_empty() && changes.len() != rubric.tasks().count() {
            return Err(Error::Invalid);
        }
        let mut changed = false;
        for (key, answer) in changes {
            if self.answers.get(&key) != Some(&answer) {
                self.pending.insert(key.clone());
                self.answers.insert(key, answer);
                changed = true;
            }
        }
        Ok(changed)
    }

    pub(super) fn note(&mut self, text: Option<String>) -> Result<bool, Error> {
        let Some(text) = text else {
            return Ok(false);
        };
        let text = text.trim();
        if text.chars().count() > 500
            || text
                .chars()
                .any(|character| character.is_control() && character != '\n')
        {
            return Err(Error::Invalid);
        }
        let changed = self.family_note != text;
        if changed {
            self.family_note = text.to_owned();
        }
        Ok(changed)
    }

    pub(super) fn decide(
        &mut self,
        operation: Operation,
        selected: &[String],
    ) -> Result<(), Error> {
        let keys: BTreeSet<_> = selected.iter().cloned().collect();
        if keys.len() != selected.len() || keys.iter().any(|key| !self.answers.contains_key(key)) {
            return Err(Error::Conflict);
        }
        match operation {
            Operation::Approve if keys.is_empty() && !self.pending.is_empty() => {
                self.approve(self.pending.clone());
            }
            Operation::ApproveSelected if !keys.is_empty() && keys.is_subset(&self.pending) => {
                self.approve(keys);
            }
            Operation::RemoveReport if keys.is_empty() && !self.answers.is_empty() => {
                *self = Self::default();
            }
            Operation::RemoveSelected | Operation::RemoveSelectedAndApproveRest
                if !keys.is_empty() =>
            {
                for key in keys {
                    self.answers.remove(&key);
                    self.official.remove(&key);
                    self.pending.remove(&key);
                }
                if self.answers.is_empty() {
                    self.family_note.clear();
                }
                if matches!(operation, Operation::RemoveSelectedAndApproveRest) {
                    self.approve(self.pending.clone());
                }
            }
            _ => return Err(Error::Conflict),
        }
        Ok(())
    }

    fn approve(&mut self, keys: BTreeSet<String>) {
        for key in keys {
            let answer = self.answers[&key].clone();
            self.official.insert(key.clone(), answer);
            self.pending.remove(&key);
        }
    }
}
