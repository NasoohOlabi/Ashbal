# Student achievements

As a student, open Profile settings. Between the photo form and personal details, expand Pages memorized to see complete pages grouped by juz across all courses. Expand Awqaf assessments to see each assessment, date and optional mark. Neither action should submit a profile edit. Zero totals are static.

Run `bun run verify:ui e2e/roles.spec.ts -g "student lifetime achievements"` for English and Arabic on desktop, mobile and landscape. The Rust PostgreSQL test `guardian_invites_are_explicit_scoped_and_revocable` checks student isolation, corrections and guardian denial.

After the verification build, run `bun x --no-install playwright test --config playwright.offline.config.ts e2e/roles.spec.ts -g "student lifetime achievements"`. Reloading the invited student’s profile while disconnected shows a connection prompt and hides the records. Reconnecting restores the totals and allows the student to reopen assessment history.
