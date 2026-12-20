use crate::schema;

pub(crate) const MAX_HTML_BYTES: usize = 32 * 1024;

/// Defense-in-depth server-side sanitizer for agent-generated inline HTML widgets.
/// The browser also renders every widget inside an opaque sandboxed iframe with a
/// strict nonced CSP (`default-src 'none'; script-src 'nonce-...'; connect-src 'none'`).
pub(crate) fn sanitize_html(input: &str) -> Option<String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut html = trimmed.to_owned();
    // Strip dangerous container elements and their contents.
    for tag in [
        "script", "iframe", "object", "embed", "applet", "noscript", "template",
    ] {
        let pattern = format!(r"(?is)<\s*{tag}\b[^>]*>.*?<\s*/\s*{tag}\s*>");
        if let Some(re) = schema::regex(&pattern) {
            html = re.replace_all(&html, "").into_owned();
        }
    }
    // Strip unclosed dangerous or document-level void tags.
    if let Some(re) = schema::regex(
        r"(?is)<\s*/?\s*(?:script|iframe|object|embed|applet|meta|link|base|form|input|textarea|select|button|html|head|body|title|!doctype)\b[^>]*>",
    ) {
        html = re.replace_all(&html, "").into_owned();
    }
    // Strip inline event handlers (onclick=, onload=, etc.).
    if let Some(re) = schema::regex(r#"(?is)\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)"#) {
        html = re.replace_all(&html, "").into_owned();
    }
    // Strip dangerous or external URLs in attributes.
    if let Some(re) = schema::regex(
        r#"(?is)\s+(?:href|xlink:href|src|srcdoc|action|formaction|poster|background)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)"#,
    ) {
        html = re.replace_all(&html, "").into_owned();
    }
    // Strip CSS @import and external url(...) references inside <style> blocks.
    if let Some(re) = schema::regex(r"(?is)@import\b[^;]*;?") {
        html = re.replace_all(&html, "").into_owned();
    }
    if let Some(re) =
        schema::regex(r#"(?is)url\s*\(\s*['"]?\s*(?:https?:|//|javascript:|vbscript:)[^)]*\)"#)
    {
        html = re.replace_all(&html, "none").into_owned();
    }
    // Remove control characters except tab/newline/carriage return and bidi overrides.
    let cleaned: String = html
        .chars()
        .filter(|ch| {
            (matches!(ch, '\n' | '\r' | '\t') || !ch.is_control())
                && !matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .collect();
    let cleaned = cleaned.trim();
    if cleaned.is_empty() || cleaned.len() > MAX_HTML_BYTES {
        return None;
    }
    Some(cleaned.to_owned())
}

/// Extract a fenced ```html ... ``` block if the model included one directly in text.
/// Returns `(remaining_text, Option<sanitized_html>)`.
pub(crate) fn extract_fenced_html(text: &str) -> (String, Option<String>) {
    let Some(re) = schema::regex(r"(?is)```(?:html|ashbal-html)\s*\r?\n(.*?)\r?\n?```") else {
        return (text.to_owned(), None);
    };
    let Some(captures) = re.captures(text) else {
        return (text.to_owned(), None);
    };
    let Some(raw_html) = captures.get(1).map(|m| m.as_str()) else {
        return (text.to_owned(), None);
    };
    let Some(clean) = sanitize_html(raw_html) else {
        return (text.to_owned(), None);
    };
    let remaining = re.replace(text, "").trim().to_owned();
    (remaining, Some(clean))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_scripts_handlers_and_external_urls_while_preserving_styles_and_svg() {
        let dirty = r#"<style>.card{color:var(--text)}@import url("https://evil.test/x.css");</style>
<div class="card" onclick="alert(1)"><script>alert(1)</script><img src="https://evil.test/p.png"><svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg><span>محمد شوقي</span></div>"#;
        let clean = sanitize_html(dirty).unwrap();
        assert!(clean.contains("<style>.card{color:var(--text)}"));
        assert!(clean.contains("<svg viewBox=\"0 0 10 10\">"));
        assert!(clean.contains("محمد شوقي"));
        assert!(!clean.contains("script"));
        assert!(!clean.contains("onclick"));
        assert!(!clean.contains("evil.test"));
        assert!(!clean.contains("@import"));
    }

    #[test]
    fn extracts_fenced_html_block_from_prose() {
        let text = "حضور محمد شوقي:\n```html\n<div class=\"card\">حاضر: 5</div>\n```";
        let (prose, html) = extract_fenced_html(text);
        assert_eq!(prose, "حضور محمد شوقي:");
        assert_eq!(html.as_deref(), Some("<div class=\"card\">حاضر: 5</div>"));
    }
}
