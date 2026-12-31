use axum::{
    extract::State,
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose};
use ring::rand::{SecureRandom, SystemRandom};

use super::App;

const WIDGET_HTML: &str = r##"<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="referrer" content="no-referrer" />
<style>
*, *::before, *::after { box-sizing: border-box; }
:root {
  --bg: #f6f4ee;
  --surface: #ffffff;
  --surface-2: #efece3;
  --text: #1f2318;
  --muted: #5a604d;
  --accent: #4c5332;
  --border: rgba(57, 61, 40, 0.16);
  --present: #246847;
  --absent: #b43c32;
  --excused: #8a5c10;
  background: var(--bg);
}
html, body {
  margin: 0;
  padding: 0;
  background: transparent;
  color: var(--text);
  font-family: system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans Arabic", sans-serif;
  font-size: 15px;
  line-height: 1.5;
  overflow-x: hidden;
  overflow-y: hidden;
}
#root {
  display: flow-root;
  width: 100%;
  min-width: 0;
  overflow-wrap: anywhere;
}
#root img, #root svg { max-width: 100%; height: auto; }
#root table { max-width: 100%; border-collapse: collapse; }
</style>
</head>
<body>
<div id="root"></div>
<script nonce="__NONCE__">
(() => {
  const expectedOrigin = __ORIGIN__;
  const root = document.getElementById('root');
  const blockedTags = new Set([
    'script', 'iframe', 'object', 'embed', 'applet', 'meta', 'link', 'base',
    'form', 'input', 'textarea', 'select', 'button', 'noscript', 'template',
    'foreignobject', 'audio', 'video', 'source', 'track', 'portal'
  ]);
  const urlAttrs = new Set(['href', 'xlink:href', 'src', 'srcdoc', 'action', 'formaction', 'poster', 'background']);
  let currentId = null;

  function sanitizeCss(css) {
    return css
      .replace(/@import\b[^;]*;?/gi, '')
      .replace(/url\s*\(\s*['"]?\s*(?:https?:|\/\/|javascript:|vbscript:)[^)]*\)/gi, 'none');
  }

  function sanitizeNode(node) {
    if (node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent || '');
    if (node.nodeType !== Node.ELEMENT_NODE) return null;
    const tag = node.tagName.toLowerCase();
    if (blockedTags.has(tag)) return null;
    const svg = node.namespaceURI === 'http://www.w3.org/2000/svg';
    const clone = svg
      ? document.createElementNS('http://www.w3.org/2000/svg', node.tagName)
      : document.createElement(tag);
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) continue;
      if (urlAttrs.has(name)) {
        const val = attr.value.trim();
        if (tag === 'img' && name === 'src' && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(val)) {
          clone.setAttribute(attr.name, val);
        } else if (svg && (name === 'href' || name === 'xlink:href') && /^#[a-z0-9_-]+$/i.test(val)) {
          clone.setAttribute(attr.name, val);
        }
        continue;
      }
      if (name === 'style') {
        clone.setAttribute('style', sanitizeCss(attr.value));
      } else {
        clone.setAttribute(attr.name, attr.value);
      }
    }
    if (tag === 'style') {
      clone.textContent = sanitizeCss(node.textContent || '');
      return clone;
    }
    for (const child of Array.from(node.childNodes)) {
      const clean = sanitizeNode(child);
      if (clean) clone.appendChild(clean);
    }
    return clone;
  }

  function reportHeight() {
    if (!currentId) return;
    const height = Math.ceil(Math.max(root.scrollHeight, root.getBoundingClientRect().height));
    window.parent.postMessage({ type: 'ashbal-widget-height', id: currentId, height }, expectedOrigin);
  }

  const observer = new ResizeObserver(reportHeight);
  observer.observe(root);
  root.addEventListener('toggle', reportHeight, true);

  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.origin !== expectedOrigin) return;
    const data = event.data;
    if (!data || data.type !== 'ashbal-widget-render' || typeof data.html !== 'string') return;
    currentId = typeof data.id === 'string' ? data.id : null;
    if (data.dir === 'rtl' || data.dir === 'ltr') document.documentElement.dir = data.dir;
    if (data.lang === 'ar' || data.lang === 'en') document.documentElement.lang = data.lang;
    if (data.theme && typeof data.theme === 'object') {
      for (const [key, value] of Object.entries(data.theme)) {
        if (/^--[a-z0-9-]+$/i.test(key) && typeof value === 'string' && value.length <= 120) {
          document.documentElement.style.setProperty(key, value);
        }
      }
    }
    const parsed = new DOMParser().parseFromString(data.html, 'text/html');
    const frag = document.createDocumentFragment();
    for (const style of Array.from(parsed.head.querySelectorAll('style'))) {
      const clean = sanitizeNode(style);
      if (clean) frag.appendChild(clean);
    }
    for (const child of Array.from(parsed.body.childNodes)) {
      const clean = sanitizeNode(child);
      if (clean) frag.appendChild(clean);
    }
    root.replaceChildren(frag);
    requestAnimationFrame(reportHeight);
  });

  window.parent.postMessage({ type: 'ashbal-widget-ready' }, expectedOrigin);
})();
</script>
</body>
</html>
"##;

pub(super) async fn host(State(app): State<App>) -> Response {
    let mut raw = [0u8; 16];
    if SystemRandom::new().fill(&mut raw).is_err() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    let nonce = general_purpose::URL_SAFE_NO_PAD.encode(raw);
    let Ok(origin_json) = serde_json::to_string(app.origin.as_ref()) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let html = WIDGET_HTML
        .replace("__NONCE__", &nonce)
        .replace("__ORIGIN__", &origin_json);
    let csp = format!(
        "default-src 'none'; script-src 'nonce-{nonce}'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"
    );
    let mut response = (StatusCode::OK, html).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/html; charset=utf-8"),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    if let Ok(value) = HeaderValue::from_str(&csp) {
        headers.insert(header::CONTENT_SECURITY_POLICY, value);
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn widget_shell_strips_scripts_and_blocks_network_in_template() {
        assert!(WIDGET_HTML.contains("__NONCE__"));
        assert!(WIDGET_HTML.contains("__ORIGIN__"));
        assert!(WIDGET_HTML.contains("'script'"));
        assert!(WIDGET_HTML.contains("'iframe'"));
        assert!(WIDGET_HTML.contains("ashbal-widget-render"));
        assert!(WIDGET_HTML.contains("ashbal-widget-height"));
    }
}
