pub(crate) use sanad_core::delta::{
    BaseMode, EncodedSnapshot as EncodedNotebook, EventsHasher, SnapshotBase as NotebookBase,
};

pub(crate) const BASE_HEADER: &str = "x-notebook-base";
pub(crate) const DELTA_HEADER: &str = "x-notebook-delta";

const META_DOMAIN: &[u8] = b"ashbal-notebook-meta-v1\0";
pub(crate) const EVENTS_DOMAIN: &[u8] = b"ashbal-notebook-events-v1\0";

pub(crate) fn hash_metadata(
    subject: &str,
    scope_flags: [u8; 3],
    teacher_json: &[u8],
    students_json: &[u8],
    enrollments_json: &[u8],
    courses_json: &[u8],
) -> [u8; 32] {
    sanad_core::delta::hash_metadata(
        META_DOMAIN,
        subject,
        scope_flags,
        [teacher_json, students_json, enrollments_json, courses_json],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};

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
    fn base_token_matches_the_existing_ashbal_protocol() {
        let mut events = EventsHasher::new(EVENTS_DOMAIN);
        events.push(br#"{"id":"1"}"#);
        let (event_count, events_digest) = events.finish();
        let base = NotebookBase {
            mode: BaseMode::Full,
            meta_digest: hash_metadata("teacher-1", [0, 1, 1], b"{}", b"[]", b"[]", b"[]"),
            event_count,
            events_digest,
        };
        let existing = concat!(
            "v1:full:_i4Jh00XWIhhyilDJHt5dGAVQSrjDA0jyJT1tw_G3a4:",
            "1:Hdh0YbqYfh_6StyFdAYFRU1UN7rygl6D7XRfkoyzW3w"
        );
        assert_eq!(base.format(), existing);
        assert_eq!(NotebookBase::parse(existing), Some(base));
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
        let (zero_count, zero_digest) = EventsHasher::new(EVENTS_DOMAIN).finish();
        assert_eq!(zero_count, 0);
        let empty = EventsHasher::new(EVENTS_DOMAIN);
        assert!(empty.matches_prefix(&zero_digest));

        let mut prefix_only = EventsHasher::new(EVENTS_DOMAIN);
        prefix_only.push(b"{\"id\":\"1\"}");
        prefix_only.push(b"{\"id\":\"2\"}");
        let (prefix_count, prefix_digest) = prefix_only.finish();
        assert_eq!(prefix_count, 2);

        let mut full = EventsHasher::new(EVENTS_DOMAIN);
        full.push(b"{\"id\":\"1\"}");
        full.push(b"{\"id\":\"2\"}");
        assert!(full.matches_prefix(&prefix_digest));
        assert!(!full.matches_prefix(&zero_digest));
        full.push(b"{\"id\":\"3\"}");
        let (full_count, full_digest) = full.finish();
        assert_eq!(full_count, 3);
        assert_ne!(full_digest, prefix_digest);

        let mut reordered = EventsHasher::new(EVENTS_DOMAIN);
        reordered.push(b"{\"id\":\"2\"}");
        reordered.push(b"{\"id\":\"1\"}");
        assert!(!reordered.matches_prefix(&prefix_digest));

        let mut shifted = EventsHasher::new(EVENTS_DOMAIN);
        shifted.push(b"{\"id\":\"1\"}{\"id\":\"2\"}");
        assert!(!shifted.matches_prefix(&prefix_digest));
    }
}
