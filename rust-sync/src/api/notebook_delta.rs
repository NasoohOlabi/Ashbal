use axum::body::Bytes;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use ring::digest::{Context, SHA256};

pub(crate) const BASE_HEADER: &str = "x-notebook-base";
pub(crate) const DELTA_HEADER: &str = "x-notebook-delta";

const VERSION: &str = "v1";
const META_DOMAIN: &[u8] = b"ashbal-notebook-meta-v1\0";
const EVENTS_DOMAIN: &[u8] = b"ashbal-notebook-events-v1\0";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum BaseMode {
    Full,
    Focus,
}

impl BaseMode {
    fn as_str(self) -> &'static str {
        match self {
            Self::Full => "full",
            Self::Focus => "focus",
        }
    }

    fn parse(value: &str) -> Option<Self> {
        match value {
            "full" => Some(Self::Full),
            "focus" => Some(Self::Focus),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct NotebookBase {
    pub(crate) mode: BaseMode,
    pub(crate) meta_digest: [u8; 32],
    pub(crate) event_count: usize,
    pub(crate) events_digest: [u8; 32],
}

impl NotebookBase {
    pub(crate) fn parse(raw: &str) -> Option<Self> {
        let mut parts = raw.split(':');
        let version = parts.next()?;
        let mode = parts.next()?;
        let meta = parts.next()?;
        let count = parts.next()?;
        let events = parts.next()?;
        if version != VERSION || parts.next().is_some() {
            return None;
        }
        let mode = BaseMode::parse(mode)?;
        let meta_digest = decode_digest(meta)?;
        let event_count = parse_count(count)?;
        let events_digest = decode_digest(events)?;
        Some(Self {
            mode,
            meta_digest,
            event_count,
            events_digest,
        })
    }

    pub(crate) fn format(&self) -> String {
        format!(
            "{VERSION}:{}:{}:{}:{}",
            self.mode.as_str(),
            URL_SAFE_NO_PAD.encode(self.meta_digest),
            self.event_count,
            URL_SAFE_NO_PAD.encode(self.events_digest),
        )
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct EncodedNotebook {
    pub(crate) body: Bytes,
    pub(crate) base: String,
    pub(crate) delta: bool,
    pub(crate) gzip: bool,
}

pub(crate) fn hash_metadata(
    subject: &str,
    scope_flags: [u8; 3],
    teacher_json: &[u8],
    students_json: &[u8],
    enrollments_json: &[u8],
    courses_json: &[u8],
) -> [u8; 32] {
    let mut ctx = Context::new(&SHA256);
    ctx.update(META_DOMAIN);
    update_chunk(&mut ctx, subject.as_bytes());
    ctx.update(&scope_flags);
    update_chunk(&mut ctx, teacher_json);
    update_chunk(&mut ctx, students_json);
    update_chunk(&mut ctx, enrollments_json);
    update_chunk(&mut ctx, courses_json);
    digest_bytes(ctx)
}

pub(crate) struct EventsHasher {
    ctx: Context,
    count: usize,
}

impl EventsHasher {
    pub(crate) fn new() -> Self {
        let mut ctx = Context::new(&SHA256);
        ctx.update(EVENTS_DOMAIN);
        Self { ctx, count: 0 }
    }

    pub(crate) fn push(&mut self, event_json: &[u8]) {
        update_chunk(&mut self.ctx, event_json);
        self.count += 1;
    }

    pub(crate) fn count(&self) -> usize {
        self.count
    }

    pub(crate) fn matches_prefix(&self, expected: &[u8; 32]) -> bool {
        self.ctx.clone().finish().as_ref() == expected.as_slice()
    }

    pub(crate) fn finish(self) -> (usize, [u8; 32]) {
        (self.count, digest_bytes(self.ctx))
    }
}

fn decode_digest(encoded: &str) -> Option<[u8; 32]> {
    if encoded.len() != 43 {
        return None;
    }
    let decoded = URL_SAFE_NO_PAD.decode(encoded).ok()?;
    let bytes: [u8; 32] = decoded.try_into().ok()?;
    if URL_SAFE_NO_PAD.encode(bytes) != encoded {
        return None;
    }
    Some(bytes)
}

fn parse_count(raw: &str) -> Option<usize> {
    if raw.is_empty()
        || !raw.bytes().all(|byte| byte.is_ascii_digit())
        || (raw.len() > 1 && raw.starts_with('0'))
    {
        return None;
    }
    raw.parse::<usize>().ok()
}

fn update_chunk(ctx: &mut Context, bytes: &[u8]) {
    ctx.update(&(bytes.len() as u64).to_be_bytes());
    ctx.update(bytes);
}

fn digest_bytes(ctx: Context) -> [u8; 32] {
    let digest = ctx.finish();
    let mut out = [0u8; 32];
    out.copy_from_slice(digest.as_ref());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base_token_round_trips_and_rejects_malformed_inputs() {
        let full = NotebookBase {
            mode: BaseMode::Full,
            meta_digest: [0x11; 32],
            event_count: 121_529,
            events_digest: [0xab; 32],
        };
        let formatted = full.format();
        assert_eq!(NotebookBase::parse(&formatted), Some(full.clone()));

        let focus = NotebookBase {
            mode: BaseMode::Focus,
            meta_digest: [0x00; 32],
            event_count: 0,
            events_digest: [0xff; 32],
        };
        assert_eq!(NotebookBase::parse(&focus.format()), Some(focus));

        let valid_digest = URL_SAFE_NO_PAD.encode([0x22; 32]);
        // Non-canonical trailing bits in 43-char base64url (last char 'B' instead of 'A' for 0x00..00).
        let non_canonical = format!("{}B", "A".repeat(42));
        for bad in [
            String::new(),
            format!("v2:full:{valid_digest}:0:{valid_digest}"),
            format!("v1:partial:{valid_digest}:0:{valid_digest}"),
            format!("v1:full:{valid_digest}:01:{valid_digest}"),
            format!("v1:full:{valid_digest}:+1:{valid_digest}"),
            format!("v1:full:{valid_digest}:-1:{valid_digest}"),
            format!("v1:full:{valid_digest}:0:{valid_digest}:extra"),
            format!("v1:full:{valid_digest}:0"),
            format!("v1:full:short:0:{valid_digest}"),
            format!("v1:full:{non_canonical}:0:{valid_digest}"),
            format!("v1:full:{valid_digest}:0:{non_canonical}"),
        ] {
            assert_eq!(NotebookBase::parse(&bad), None, "should reject {bad}");
        }
    }

    #[test]
    fn metadata_digest_separates_subject_scope_and_boundaries() {
        let base = hash_metadata("user-1", [1, 1, 1], b"t", b"ab", b"c", b"d");
        assert_ne!(
            base,
            hash_metadata("user-2", [1, 1, 1], b"t", b"ab", b"c", b"d")
        );
        assert_ne!(
            base,
            hash_metadata("user-1", [0, 1, 1], b"t", b"ab", b"c", b"d")
        );
        assert_ne!(
            base,
            hash_metadata("user-1", [1, 0, 1], b"t", b"ab", b"c", b"d")
        );
        assert_ne!(
            base,
            hash_metadata("user-1", [1, 1, 0], b"t", b"ab", b"c", b"d")
        );
        assert_ne!(
            base,
            hash_metadata("user-1", [1, 1, 1], b"t2", b"ab", b"c", b"d")
        );
        // Boundary shift between students and enrollments must not collide.
        assert_ne!(
            base,
            hash_metadata("user-1", [1, 1, 1], b"t", b"a", b"bc", b"d")
        );
    }

    #[test]
    fn events_hasher_checks_exact_ordered_prefix_including_zero() {
        let (zero_count, zero_digest) = EventsHasher::new().finish();
        assert_eq!(zero_count, 0);
        let empty = EventsHasher::new();
        assert!(empty.matches_prefix(&zero_digest));

        let mut prefix_only = EventsHasher::new();
        prefix_only.push(b"{\"id\":\"1\"}");
        prefix_only.push(b"{\"id\":\"2\"}");
        let (prefix_count, prefix_digest) = prefix_only.finish();
        assert_eq!(prefix_count, 2);

        let mut full = EventsHasher::new();
        full.push(b"{\"id\":\"1\"}");
        full.push(b"{\"id\":\"2\"}");
        assert!(full.matches_prefix(&prefix_digest));
        assert!(!full.matches_prefix(&zero_digest));
        full.push(b"{\"id\":\"3\"}");
        let (full_count, full_digest) = full.finish();
        assert_eq!(full_count, 3);
        assert_ne!(full_digest, prefix_digest);

        let mut reordered = EventsHasher::new();
        reordered.push(b"{\"id\":\"2\"}");
        reordered.push(b"{\"id\":\"1\"}");
        assert!(!reordered.matches_prefix(&prefix_digest));

        let mut shifted = EventsHasher::new();
        shifted.push(b"{\"id\":\"1\"}{\"id\":\"2\"}");
        assert!(!shifted.matches_prefix(&prefix_digest));
    }
}
