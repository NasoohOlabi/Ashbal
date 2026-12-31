# Assistant attendance reversals and homework previews

- **Role:** Administrator or authorized teacher (reversals); administrator with write access (homework previews).
- **Path:** Website **Messages → Site assistant** (and shared Telegram assistant for attendance reversals), in Arabic and English.
- **Expected result:**
  1. Asking to delete, remove, clear, or undo a mistakenly recorded attendance mark (for example in Arabic: «أزله حذف الحضور» or «حذف الحضور هذا اليوم») is recognized as a write request (`attendance_write`). Reading a large course session (`get_course_attendance_view(view="session")`) keeps marked rows visible ahead of unmarked rows under the 24 KiB model limit and labels each `eventId` even when prior conversation context already held 100 labels. Calling `append_events` with a `reversal` payload builds a bilingual confirmation preview naming the student and date instead of failing with `proposal_invalid`. If a write references an unread ID, the agent receives a recoverable hint to read the record first.
  2. Previewing homework `retire`, `pause`, `resume`, `moveOnce`, or `updateGuidance` displays the homework title and distinguishes draft-only programs from programs with active course assignments (and warns when retiring a program also archives active assignments).
  3. Arabic plural course requests such as «اعرض الدورات» classify under the `courses` intent.
- **Executable checks:**
  - `rust-agent`: `large_session_reversal_survives_truncation_and_full_context_labels`, `arabic_write_intent_and_course_listing_intent`, `homework_previews_identify_retire_pause_move_and_guidance_targets`.
  - `rust-sync`: homework integration test covering `pause` `programLabel` and `retire` `courses` context for both assigned and draft-only programs against PostgreSQL.
