# Student quick edit

A teacher with write access opens Students, chooses a student and selects Edit student. The name stays visible above paired personal fields. Phone numbers follow in a separate section. One populated number shows a primary badge. Adding a second number allows switching the primary, and removing it restores the remaining number as primary. Cancel returns to the unchanged profile. Save changes uses the existing profile sync and duplicate review.

Run `bun run verify:ui e2e/quick-edit.spec.ts e2e/student-names.spec.ts --grep "quick edit|teacher rename|before teacher saves"` for both languages and the narrow phone layout.
