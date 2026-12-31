# Memorization suggestions

- Student → Overview. With no history expect 604. Completing Juz 30 and 29 suggests 542. Partial pages stay unfinished. Within Juz 30 continue toward 604, then work backward. Elsewhere fill the earliest gap first.
- Teacher → Points → Add pages. Select a student to use the same suggested page. Three adjacent completed pages in a row in another Juz switch tracks, even on one day. Juz 1 starts ascending and Juz 30 starts descending. For another unexpected switch, choose the next Juz after saving or when selecting the student again online. The choice applies to that switch and skips completed Ajzaa.
- Check with `cargo test --locked --manifest-path rust-sync/Cargo.toml memorization::plan` and `bun run verify:ui e2e/points.spec.ts e2e/mobile-landscape.spec.ts --grep "previews and saves pages|Add pages fits"`. The migrated PostgreSQL memorization coverage test verifies persisted choices and retries.
