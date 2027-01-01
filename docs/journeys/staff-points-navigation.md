# Staff Points navigation

Teachers and administrators selecting a course with Points off see no Points tab. Opening a saved Points link returns to attendance in the same course. Messages and Students keep the same remaining tabs. Selecting an enabled course restores Points.

Run `bun run verify:ui e2e/course-points-visibility.spec.ts e2e/mobile-landscape.spec.ts -g "course Points visibility"` and `bun run verify:offline e2e/offline-contracts.spec.ts -g "course administration"`. Compare teacher and course-without-points screenshots in English and Arabic on desktop, portrait and landscape.
