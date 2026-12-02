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

pub fn father_names_compatible(left_key: &str, right_key: &str) -> bool {
    left_key.is_empty() || right_key.is_empty() || left_key == right_key
}

pub fn is_one_letter_apart(left: &str, right: &str) -> bool {
    let left_length = left.chars().count();
    let right_length = right.chars().count();
    if left_length.abs_diff(right_length) > 1 {
        return false;
    }
    let same_length = left_length == right_length;
    let (short, long) = if left_length <= right_length {
        (left, right)
    } else {
        (right, left)
    };
    let mut short = short.chars();
    let mut long = long.chars();
    while let Some(letter) = short.next() {
        let next = long.next();
        if next != Some(letter) {
            return next.is_some_and(char::is_alphabetic)
                && (if same_length {
                    letter.is_alphabetic()
                } else {
                    long.next() == Some(letter)
                })
                && short.eq(long);
        }
    }
    long.next().is_some_and(char::is_alphabetic)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_single_unicode_insertion_deletion_or_substitution_is_a_near_match() {
        for (one, other) in [
            ("محمد التجريبي", "محمد السجريبي"),
            ("محود خيالي", "محمود خيالي"),
            ("أنس اختباري", "أنس ختباري"),
            ("موس نهري", "موسى نهري"),
            ("محمد عمر التجري", "محمد عمر التجربي"),
            ("اختباري", "اختباريب"),
        ] {
            let one = normalize_name_key(one);
            let other = normalize_name_key(other);
            assert!(is_one_letter_apart(&one, &other));
            assert!(is_one_letter_apart(&other, &one));
        }
        assert!(!is_one_letter_apart("عبدالله", "عبدالله"));
        assert!(!is_one_letter_apart("محمد", "عمر"));
        assert!(!is_one_letter_apart("محمد", "محمودا"));
        assert!(!is_one_letter_apart("محمد2", "محمد3"));
    }
}
