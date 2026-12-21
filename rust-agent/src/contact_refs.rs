use regex::{Captures, Regex};
use std::{collections::HashMap, sync::LazyLock};

// References live only for one authorized turn. IDs and dates stay usable as
// tool arguments. Equal contacts have the same reference throughout the turn.
#[derive(Default)]
pub(super) struct ContactRefs {
    index: HashMap<String, usize>,
    values: Vec<String>,
}

impl ContactRefs {
    pub(super) fn encode(&mut self, text: &str) -> String {
        static CONTACT: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(concat!(
                r"(?i)\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|\b\p{Nd}{4}-\p{Nd}{2}-\p{Nd}{2}\b|",
                r"(?P<value>[\w.+-]+@[\w.-]+\.[a-z]{2,}|\+?\p{Nd}(?:[ ().-]*\p{Nd}){6,})"
            )).expect("contact pattern")
        });
        CONTACT
            .replace_all(text, |c: &Captures| {
                let Some(value) = c.name("value") else {
                    return c[0].to_owned();
                };
                let value = value.as_str();
                let index = self.index.entry(value.into()).or_insert_with(|| {
                    self.values.push(value.into());
                    self.values.len()
                });
                format!("[contact_{index}]")
            })
            .into_owned()
    }

    pub(super) fn resolve(&self, text: &str) -> String {
        static REF: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r"\[contact_([0-9]+)\]").expect("contact reference"));
        REF.replace_all(text, |c: &Captures| {
            c[1].parse::<usize>()
                .ok()
                .and_then(|n| n.checked_sub(1))
                .and_then(|i| self.values.get(i))
                .cloned()
                .unwrap_or_else(|| c[0].to_owned())
        })
        .into_owned()
    }
}

#[test]
fn references_preserve_ids_and_dates_and_expire_between_turns() {
    let mut refs = ContactRefs::default();
    let text = "demo@example.invalid +1 (555) 012-3456, ٢٠٢٦٠١٠١";
    let encoded = refs.encode(text);
    assert_eq!(encoded, "[contact_1] [contact_2], [contact_3]");
    assert_eq!(refs.resolve(&encoded), text);
    assert_eq!(ContactRefs::default().resolve(&encoded), encoded);
    let id = "10000000-0000-4000-8000-000000000002 2026-12-21 ٢٠٢٦-١١-٢٤";
    assert_eq!(refs.encode(id), id);
}
