use std::{collections::HashMap, sync::LazyLock};

use serde::Deserialize;
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
struct Rules {
    replace: HashMap<char, char>,
    remove: String,
}

static RULES: LazyLock<Rules> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../student-name-rules.json"))
        .expect("valid student name rules")
});

pub fn normalize_name_key(name: &str) -> String {
    let folded: String = name
        .nfkc()
        .filter(|letter| {
            !letter.is_whitespace() && *letter != '\u{feff}' && !RULES.remove.contains(*letter)
        })
        .map(|letter| RULES.replace.get(&letter).copied().unwrap_or(letter))
        .collect();
    folded.to_lowercase()
}

pub fn student_name_keys(display: &str, first: Option<&str>, last: Option<&str>) -> Vec<String> {
    let mut keys = Vec::new();
    let display = normalize_name_key(display);
    if !display.is_empty() {
        keys.push(display);
    }
    if let (Some(first), Some(last)) = (first, last) {
        let first = normalize_name_key(first);
        let last = normalize_name_key(last);
        if !first.is_empty() && !last.is_empty() {
            keys.push(first + &last);
        }
    }
    keys.sort_unstable();
    keys.dedup();
    keys
}
