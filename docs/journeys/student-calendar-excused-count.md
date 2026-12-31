# Excused totals on My attendance

As a student, open **My attendance** for a course with recorded attendance and zero excused marks. The Present and Absent tiles fill the row and display zero when applicable. Switch to a course with an excused mark to see its Excused total. In Arabic, the tile, legend, and accessible text for marked dates use «غياب مبرر».

Run `bun run verify:ui e2e/roles.spec.ts -g "student calendar totals"` in English and Arabic on desktop, phone portrait, and 800 × 360 Android landscape.

Run `bun run verify:offline e2e/roles.spec.ts -g "student calendar totals"` to check the same counts and course switching after reloading the prepared student calendar offline.
