# Ashbal Coding Standards

Review-time standards for judgement calls that static linters cannot enforce automatically. Mechanical rules (formatting, unused locals, React hooks, `jsx-a11y`, Rust `rustfmt`/`clippy`, secret scans, artifact boundaries) belong in `.oxlintrc.json`, CI, and tests—not here.

## Data boundaries and search

- **External payloads:** Parse every external boundary (HTTP responses, IndexedDB snapshots, URL params, MCP/OAuth inputs) with Zod using named payload variants and schema-derived types. Avoid unvalidated `as` casts in application code.
- **View filters:** Keep shareable screen state and filters in `src/queryState.ts` so links, reloads, and Back navigation stay deterministic.
- **Search matching:** Use shared Fuse.js helpers for free-text name/note search; use literal matching for structured values (dates, numbers, phone numbers).
- **Roster integrity:** Preserve the full student register including inactive unassigned students; ignore the unmaintained legacy old/former flag.

## UI flow and navigation

- **One destination per task.** Check the page, tabs, menus and persistent navigation together before adding a control. Reuse an existing entry point. A shortcut must save a distinct step in context, such as opening today’s assignment for a named course. Document that step. A second generic My homework button above My points fails review.
- **Placement.** Group actions with the record, selection or section they affect. Use the existing page header for page actions. Reject isolated controls before the title, redundant routes, unbalanced rows and unexplained gaps. Check conditional item counts, long labels, and reading order in both directions.
- **Review the rendered journey.** Compare full screens at each supported size, including navigation, with the feature enabled and relevant empty or disabled states. Add browser assertions for measurable risks such as duplicate destinations, alignment or overlap. Follow the [visual review gate](CONTRIBUTING.md#visual-review).

- **Page-oriented navigation:** Keep flows mobile-first and page-oriented. Lists open on saved records; add/edit, course editing, membership, and grading live on dedicated screens rather than inline forms crammed into list headers.
- **Course membership:** Use a searchable list with toggle switches; course-context Add student creates the student and enrollment atomically; toggling off preserves attendance history and grades.
- **Copy economy:** Omit generic intro copy and repeated role labels; let headings, counts, and direct controls carry the screen.
- **PWA update safety:** Apply [major repaint criteria](docs/pwa.md#major-repaint-criteria) to every page, navigation, and save-and-return transition. Never reload a ready PWA build mid-draft, mid-scan, during pending writes, or during in-place filter/dialog interactions.

## Responsive layout and bilingual RTL

- **Desktop vs. phone:** Give distinct values labelled columns on desktop. On phones (320–430 px portrait and 800 × 360 Android landscape), eliminate horizontal table scroll using compact shared-header tables or scannable label-free list rows, keeping primary actions and course row actions visible.
- **Horizontal density:** Share rows horizontally where controls fit, then wrap narrowly rather than stacking every control full-width.
- **Student selectors & roster group:** Show names only in student selectors, and always show the student's assigned roster group—even inside a course context.
- **RTL & mixed scripts:** Mirror directional icons in Arabic RTL and avoid `dir="auto"` on containers where Latin names would flip alignment away from sibling Arabic items.

## Controls and component reuse

- **Reuse existing primitives:** Build on `@base-ui/react`, `src/WorkspaceSections.tsx`, `WorkspacePageHeader`, shared table toolbar/header components, and existing panel/action patterns instead of introducing bespoke one-off chrome.
- **Numeric inputs:** Prefer text inputs with numeric `inputMode` plus explicit validation over `<input type="number">`.
- **Single-destination rows and cards:** Use one native link or button across the full surface with visible keyboard focus. The existing heading names the destination. Reject redundant detail buttons, icons or tooltips. Keep independent actions outside the target and unavailable summaries static.
- **Buttons vs. links:** Default to icon-only buttons (including Back and Export) with a localized accessible name, localized tooltip, ≥44 × 44 px touch target, and RTL-mirrored directional icons. Keep visible text labels on record and destination links.
