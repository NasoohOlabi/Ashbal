# Review possible duplicate students

As an administrator, open Add student and enter a synthetic compound name with a different space or Arabic spelling. Review the matching records, their groups and recent attendance. Follow a name to inspect its record, or confirm a separate student. A rejected save must leave the draft intact and create no enrollment or attendance. Two records with different known fathers can save normally.

As a teacher, rename a student on a prepared device. When the server reports a duplicate after the editor closes, open My changes and review the pending name. Confirming it must keep later profile edits. Neither action combines students or moves their existing attendance.

Run `bun run verify:ui e2e/student-names.spec.ts e2e/quick-attendance.spec.ts e2e/invitations.spec.ts e2e/offline-attendance.spec.ts`. Check the English and Arabic conflict cards at desktop, 320px and 800×360. Run `bun run test tests/student-name-key.test.ts` with a disposable migrated database to compare browser and PostgreSQL keys.
