use crate::{Context, has_private_input, intent, matches, requests_write};

impl Context {
    /// A host may route a bare name to its attendance menu. Questions and
    /// replies to a pending lookup always belong to the shared conversation.
    pub fn allows_name_shortcut(&self, text: &str) -> bool {
        if self.clarifying
            || self.model_question.is_some()
            || text.trim().chars().count() > 80
            || has_private_input(text)
        {
            return false;
        }
        let subject = intent::words(text);
        if requests_write(text)
            || intent::is_attendance(&subject)
            || intent::guidance(&subject)
            || intent::file_requested(&subject)
            || intent::range(&subject)
            || matches(
                r"\b(?:help|hello|hi|show|list|find|please|what|how|who|when|where|why|can|is|my|course|courses|grade|grades|score|scores|note|notes|details|detail|profile|account|report|export|enroll|enrollment|membership|widget|html|chart|table|summary|مرحبا|اعرض|ارني|ورجيني|فرجيني|كيف|ماذا|من|هل|اريد|بدي|مين|كم|شو|قديش|دورة|دورات|علامة|علامات|درجة|درجات|ملاحظة|ملاحظات|تفاصيل|معلومات|تقرير|حساب)\b",
                &subject,
            )
        {
            return false;
        }
        let today = intent::damascus_date(chrono::Utc::now());
        !intent::date_followup(text, today)
            && !self
                .attendance
                .as_ref()
                .is_some_and(|attendance| intent::lookup(text, Some(attendance), today).is_some())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_standalone_names_may_open_a_menu() {
        let mut context = Context::default();
        for text in ["Demo Lina", "سامي تجريبي", "Example Student"] {
            assert!(context.allows_name_shortcut(text));
        }
        for text in [
            "مين غاب",
            "حضور اليوم",
            "أرني الدورات",
            "Course grades",
            "علامات الطلاب",
            "Student details",
            "Yesterday",
            "Mark Lina present",
        ] {
            assert!(!context.allows_name_shortcut(text), "{text}");
        }
        context.clarifying = true;
        assert!(!context.allows_name_shortcut("Demo Lina"));
    }
}
