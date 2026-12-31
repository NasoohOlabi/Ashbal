use std::collections::{BTreeMap, BTreeSet};

use num_bigint::BigInt;
use num_rational::BigRational;
use num_traits::{ToPrimitive, Zero};
use serde::{Deserialize, Serialize};

/// Rubric weights are whole marks. Count responses can earn rational marks.
#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Label {
    ar: String,
    en: String,
}

impl Label {
    fn valid(&self) -> bool {
        [&self.ar, &self.en].into_iter().all(|text| {
            !text.trim().is_empty()
                && text.chars().count() <= 160
                && !text.chars().any(char::is_control)
                && !text.contains("://")
        })
    }

    fn valid_guidance(&self) -> bool {
        [&self.ar, &self.en].into_iter().all(|text| {
            !text.trim().is_empty()
                && text.chars().count() <= 500
                && !text.contains("://")
                && !text
                    .chars()
                    .any(|character| character.is_control() && character != '\n')
        })
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct OptionMark {
    id: String,
    label: Label,
    marks: Option<u16>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Task {
    Choice {
        id: String,
        label: Label,
        options: Vec<OptionMark>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        guidance: Option<Label>,
    },
    #[serde(rename_all = "camelCase")]
    Count {
        id: String,
        label: Label,
        max: u16,
        target: u16,
        max_marks: u16,
        unit: Label,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        guidance: Option<Label>,
    },
    #[serde(rename_all = "camelCase")]
    Rating {
        id: String,
        label: Label,
        min: u16,
        max: u16,
        step: u16,
        max_marks: u16,
        low_label: Label,
        high_label: Label,
        #[serde(default)]
        feedback: Option<RatingFeedback>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        guidance: Option<Label>,
    },
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum RatingFeedback {
    #[serde(alias = "cub")]
    Star,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Section {
    id: String,
    label: Label,
    items: Vec<Task>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Rubric {
    label: Label,
    sections: Vec<Section>,
    pub(super) cap: u32,
    #[serde(default)]
    hide_marks: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    note_guidance: Option<Label>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(untagged)]
pub(super) enum Answer {
    Choice(String),
    Count(u16),
}

pub(super) type Answers = BTreeMap<String, Answer>;

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ResponseItem {
    pub(super) key: String,
    pub(super) answer: Answer,
}

fn key_valid(key: &str) -> bool {
    (1..=48).contains(&key.len())
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

fn marks(value: u16) -> BigRational {
    BigRational::from_integer(BigInt::from(value))
}

impl Task {
    fn guidance(&self) -> Option<&Label> {
        match self {
            Self::Choice { guidance, .. }
            | Self::Count { guidance, .. }
            | Self::Rating { guidance, .. } => guidance.as_ref(),
        }
    }

    fn set_guidance(&mut self, updated: Option<Label>) {
        match self {
            Self::Choice { guidance, .. }
            | Self::Count { guidance, .. }
            | Self::Rating { guidance, .. } => {
                *guidance = updated;
            }
        }
    }

    pub(super) fn key(&self) -> &str {
        match self {
            Self::Choice { id, .. } | Self::Count { id, .. } | Self::Rating { id, .. } => id,
        }
    }

    fn maximum(&self) -> u16 {
        match self {
            Self::Choice { options, .. } => options
                .iter()
                .filter_map(|option| option.marks)
                .max()
                .unwrap_or_default(),
            Self::Count { max_marks, .. } | Self::Rating { max_marks, .. } => *max_marks,
        }
    }

    fn valid(&self) -> bool {
        key_valid(self.key())
            && self.guidance().is_none_or(Label::valid_guidance)
            && match self {
                Self::Choice { label, options, .. } => {
                    let mut keys = BTreeSet::new();
                    label.valid()
                        && (2..=12).contains(&options.len())
                        && options.iter().all(|option| {
                            key_valid(&option.id)
                                && keys.insert(&option.id)
                                && option.label.valid()
                                && option.marks.is_none_or(|value| value <= 1000)
                        })
                }
                Self::Count {
                    label,
                    max,
                    target,
                    max_marks,
                    unit,
                    ..
                } => {
                    label.valid()
                        && unit.valid()
                        && (1..=604).contains(max)
                        && (1..=*max).contains(target)
                        && *max_marks <= 1000
                }
                Self::Rating {
                    id,
                    label,
                    min,
                    max,
                    step,
                    max_marks,
                    low_label,
                    high_label,
                    feedback,
                    ..
                } => {
                    label.valid()
                        && low_label.valid()
                        && high_label.valid()
                        && *min >= 1
                        && *max <= 100
                        && (feedback.is_none()
                            || id == "kindness" && (*min, *max, *step) == (1, 10, 1))
                        && min < max
                        && *step > 0
                        && (max - min).is_multiple_of(*step)
                        && *max_marks <= 1000
                }
            }
    }

    /// Outer None is invalid, inner None is an explicitly excused response.
    fn score(&self, answer: &Answer) -> Option<Option<BigRational>> {
        match (self, answer) {
            (Self::Choice { options, .. }, Answer::Choice(key)) => options
                .iter()
                .find(|option| &option.id == key)
                .map(|option| option.marks.map(marks)),
            (
                Self::Count {
                    max,
                    target,
                    max_marks,
                    ..
                },
                Answer::Count(value),
            ) if value <= max => Some(Some(
                marks(*max_marks) * marks(*value.min(target)) / marks(*target),
            )),
            (
                Self::Rating {
                    min,
                    max,
                    step,
                    max_marks,
                    ..
                },
                Answer::Count(value),
            ) if (min..=max).contains(&value) && (value - min).is_multiple_of(*step) => {
                Some(Some(marks(*max_marks) * marks(*value) / marks(*max)))
            }
            _ => None,
        }
    }

    fn example(&self, complete: bool) -> Answer {
        match self {
            Self::Choice { options, .. } => {
                let scored = options.iter().filter(|option| option.marks.is_some());
                let option = if complete {
                    scored.max_by_key(|option| option.marks)
                } else {
                    scored.min_by_key(|option| option.marks)
                };
                Answer::Choice(option.unwrap_or(&options[0]).id.clone())
            }
            Self::Count { target, .. } => {
                Answer::Count(if complete { *target } else { target / 2 })
            }
            Self::Rating { min, max, .. } => Answer::Count(if complete { *max } else { *min }),
        }
    }
}

impl Rubric {
    pub(super) fn set_guidance(&mut self, changes: &BTreeMap<String, Option<Label>>) -> bool {
        if changes.is_empty()
            || changes
                .keys()
                .any(|key| key != "__note" && !self.tasks().any(|task| task.key() == key))
            || changes
                .values()
                .flatten()
                .any(|label| !label.valid_guidance())
        {
            return false;
        }
        for task in self
            .sections
            .iter_mut()
            .flat_map(|section| &mut section.items)
        {
            if let Some(updated) = changes.get(task.key()) {
                task.set_guidance(updated.clone());
            }
        }
        if let Some(updated) = changes.get("__note") {
            self.note_guidance = updated.clone();
        }
        true
    }

    pub(super) fn tasks(&self) -> impl Iterator<Item = &Task> {
        self.sections.iter().flat_map(|section| &section.items)
    }

    pub(super) fn issues(&self) -> Vec<String> {
        let mut errors = Vec::new();
        if !self.label.valid() {
            errors.push("label".into());
        }
        if self.cap > 10_000 {
            errors.push("cap".into());
        }
        if self
            .note_guidance
            .as_ref()
            .is_some_and(|guidance| !guidance.valid_guidance())
        {
            errors.push("noteGuidance".into());
        }
        if !(1..=12).contains(&self.sections.len()) || !(1..=64).contains(&self.tasks().count()) {
            errors.push("sections".into());
        }
        let mut sections = BTreeSet::new();
        let mut tasks = BTreeSet::new();
        for (index, section) in self.sections.iter().enumerate() {
            if !key_valid(&section.id)
                || !sections.insert(&section.id)
                || !section.label.valid()
                || section.items.is_empty()
            {
                errors.push(format!("sections.{index}"));
            }
            for (item_index, task) in section.items.iter().enumerate() {
                if !task.valid() || !tasks.insert(task.key()) {
                    errors.push(format!("sections.{index}.items.{item_index}"));
                }
            }
        }
        if self.tasks().all(|task| task.maximum() == 0) {
            errors.push("sections".into());
        }
        errors
    }

    pub(super) fn changes(&self, entries: Vec<ResponseItem>) -> Option<Answers> {
        if entries.len() > self.tasks().count() {
            return None;
        }
        let mut answers = Answers::new();
        for entry in entries {
            self.tasks()
                .find(|task| task.key() == entry.key)?
                .score(&entry.answer)?;
            if answers.insert(entry.key, entry.answer).is_some() {
                return None;
            }
        }
        Some(answers)
    }

    pub(super) fn form(&self) -> serde_json::Value {
        let mut form = serde_json::to_value(self).expect("serializable rubric");
        if !self.hide_marks {
            return form;
        }
        for section in form["sections"].as_array_mut().expect("sections") {
            for item in section["items"].as_array_mut().expect("items") {
                if let Some(options) = item
                    .get_mut("options")
                    .and_then(serde_json::Value::as_array_mut)
                {
                    for option in options {
                        option.as_object_mut().expect("option").remove("marks");
                    }
                }
                if matches!(item["type"].as_str(), Some("count" | "rating")) {
                    item.as_object_mut().expect("item").remove("maxMarks");
                }
            }
        }
        form
    }

    pub(super) fn example(&self, complete: bool) -> Score {
        let answers = self
            .tasks()
            .enumerate()
            .map(|(index, task)| {
                (
                    task.key().to_owned(),
                    task.example(complete || index % 2 == 0),
                )
            })
            .collect();
        self.score(&answers)
    }

    pub(super) fn score(&self, answers: &Answers) -> Score {
        let mut earned = BigRational::zero();
        let mut available = 0;
        if !answers.is_empty() {
            for task in self.tasks() {
                match answers
                    .get(task.key())
                    .and_then(|answer| task.score(answer))
                {
                    Some(None) => continue,
                    Some(Some(value)) => earned += value,
                    None => (),
                }
                available += u32::from(task.maximum());
            }
        }
        let ratio = (available != 0).then(|| earned.clone() / BigInt::from(available));
        let round = |ratio: &BigRational, scale| {
            let weighted = ratio * BigInt::from(scale);
            ((weighted + BigRational::new(1.into(), 2.into())).to_integer())
                .to_u32()
                .expect("bounded points")
        };
        let points = ratio.as_ref().map_or(0, |ratio| round(ratio, self.cap));
        Score {
            earned: earned.to_f64().expect("bounded marks"),
            exact_earned: earned,
            available,
            grade: ratio.map(|ratio| ratio.to_f64().expect("grade ratio") * 100.0),
            points,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Score {
    pub(super) earned: f64,
    pub(super) available: u32,
    pub(super) grade: Option<f64>,
    pub(super) points: u32,
    #[serde(skip)]
    exact_earned: BigRational,
}

#[derive(Default)]
pub(super) struct Totals {
    earned: BigRational,
    available: u32,
    pub(super) points: u64,
}

impl Totals {
    pub(super) fn include(&mut self, score: Score) {
        self.earned += score.exact_earned;
        self.available += score.available;
        self.points += u64::from(score.points);
    }

    pub(super) fn grade(&self) -> Option<f64> {
        (self.available > 0).then(|| {
            ((&self.earned * BigInt::from(100)) / BigInt::from(self.available))
                .to_f64()
                .expect("bounded range grade")
        })
    }
}
