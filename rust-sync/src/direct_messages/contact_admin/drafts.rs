//! Generate wording only for a finite set of anonymous templates. A model
//! outage leaves the literal template and manual reply available immediately.
//! Substitutions happen locally and are never cached with the wording.
use std::sync::{LazyLock, OnceLock};

type Wording = OnceLock<Option<String>>;
static TEMPLATES: LazyLock<[(Wording, Wording); 4]> = LazyLock::new(Default::default);

#[derive(Clone, Copy)]
pub(super) enum Kind {
    Recorded,
    Progress,
    Empty,
    Clarify,
}

impl Kind {
    pub(super) fn recorded_claim(text: &str, page: i32, date: &str) -> bool {
        let page = page.to_string();
        [false, true].into_iter().any(|ar| {
            let kind = Self::Recorded;
            let original = kind.source(ar);
            let wording = kind.wording(ar).get().and_then(Option::as_deref);
            [Some(original), wording]
                .into_iter()
                .flatten()
                .any(|template| template.replace("{date}", date).replace("{page}", &page) == text)
        })
    }

    fn source(self, arabic: bool) -> &'static str {
        match (self, arabic) {
            (Self::Recorded, true) => "بارك الله فيه. سجّلنا حفظ الصفحة {page} بتاريخ {date}.",
            (Self::Recorded, false) => "Well done! We recorded page {page} on {date}.",
            (Self::Progress, true) => "سُجّل في هذه الدورة بين {start} و{end} ما يلي\n{records}",
            (Self::Progress, false) => {
                "Here is the memorization recorded in this course from {start} to {end}.\n{records}"
            }
            (Self::Empty, true) => "لم نجد سجلات حفظ في هذه الدورة بين {start} و{end}.",
            (Self::Empty, false) => {
                "There are no saved memorization records in this course from {start} to {end}."
            }
            (Self::Clarify, true) => "ما رقم الصفحة التي تمّ حفظها، وفي أي يوم؟",
            (Self::Clarify, false) => "Which page was memorized, and on what date?",
        }
    }

    fn wording(self, ar: bool) -> &'static Wording {
        let pair = &TEMPLATES[self as usize];
        if ar { &pair.0 } else { &pair.1 }
    }

    pub(super) fn render(self, ar: bool, facts: &[(&str, &str)]) -> (String, bool) {
        let original = self.source(ar);
        let suggestion = self.wording(ar).get().and_then(Option::as_deref);
        let mut text = suggestion.unwrap_or(original).to_owned();
        for (placeholder, fact) in facts {
            text = text.replace(placeholder, fact);
        }
        (text, suggestion.is_some())
    }
}

fn valid(source: &str, text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 1000
        && !text.contains(['<', '>', '\0'])
        && !text.chars().any(char::is_numeric)
        && text.matches('{').count() == source.matches('{').count()
        && text.matches('}').count() == source.matches('}').count()
        && ["{page}", "{date}", "{start}", "{end}", "{records}"]
            .iter()
            .all(|p| text.matches(p).count() == source.matches(p).count())
}

// Lazy, bounded to one call per language and intent per process. No session,
// message or database handle crosses the task boundary.
pub(super) fn prepare(kind: Kind, ar: bool) {
    static STARTED: LazyLock<[[OnceLock<()>; 2]; 4]> = LazyLock::new(Default::default);
    STARTED[kind as usize][usize::from(ar)].get_or_init(|| {
        tokio::spawn(async move {
            let Ok(agent) = ashbal_agent::Agent::from_env() else {
                return;
            };
            let source = kind.source(ar);
            let result = agent
                .family_reply_template(source)
                .await
                .filter(|s| valid(source, s));
            let _ = kind.wording(ar).set(result);
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_complete_anonymous_templates_can_be_used() {
        let source = Kind::Recorded.source(false);
        assert!(valid(source, "Recorded on {date}, page {page}."));
        for invalid in [
            "Page 42 on {date}",
            "{date} {date}",
            "{date} {page} {name}",
            "<p>{date}{page}</p>",
        ] {
            assert!(!valid(source, invalid));
        }
    }
}
