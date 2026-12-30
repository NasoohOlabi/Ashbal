# Work log

## 2026-12-30 Asia/Damascus - Compact staff activity (J46)

Staff requested a single list of updates with a dot on unread reports, quieter read rows and no inline decisions. Each row opens the matching report and acknowledges its observed revision. Outside clicks and taps dismiss the popup. Escape and Close restore focus to the bell.

- UI placement — The header bell keeps its count. The popup contains the close control and one button per update. Filters, approval and undo stay on homework pages.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in .artifacts/verification/bell (original and compact, English light and Arabic dark, 320px portrait). All six e2e/homework.spec.ts activity cases passed including keyboard focus, touch dismissal, opening via padding, read acknowledgement, Back, approval and undo. Synthetic Chromium only.
- UI approved — Independent visual_review agent inspected all twelve full screens and confirmed readable muted rows, mirrored controls, visible navigation and no clipped reports at any size.

## 2026-12-30 Asia/Damascus - Guardian access for siblings (J10)

Families sharing a primary WhatsApp number can receive one private invitation after administrator confirmation. The new browser identity can only read the attendance projection for approved children and manage its profile. Existing student accounts stay separate. A prerequisite commit applies the two Zod checks from b2c9b4da for the newly merged lint rules.

- UI placement — Review students appears under Account access for shared numbers. Each child card opens history. The name selector changes children in place and the existing profile menu still switches logins.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in .artifacts/verification/family-before and family-after. The family-ui3 run passed 23 checks across roles, mobile-landscape and table-pages, including the shared rosterAccountJourney.
- UI approved — Independent visual_review agent inspected 40 complete screens and rechecked seven changed captures. All six single-student pairs were identical. The reviewer confirmed readable labels, mirrored chevrons, administrator confirmation controls and reachable landscape history.

Migrated PostgreSQL passed 161 web tests and seven shared tests. Browser evidence uses synthetic records and emulated phones. No real invitations were sent. The guardian projection requires a connection. Selective transfers omit these links.

## 2026-12-30 Asia/Damascus - Edit published homework wording (J47)

Administrators can correct bilingual text without changing grading or creating another assignment. The existing schedule operation preserves submitted reports and follows the latest text in the saved form only when it has no independent changes. The card shows the upcoming title when a rename is scheduled.

- UI placement — The published assignment still opens one preview, with the pencil beside Close. Pause remains separate. Templates and archived records stay read-only.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in .artifacts/verification/wording-before and wording-final, published-homework preview, edit and hint attachments in e2e/homework.spec.ts. All six administrator cases passed.
- UI approved — Independent visual_review agent inspected 24 full screenshots and confirmed clear pencil focus, mirrored bilingual fields, accessible final hints and visible save and cancel controls.

The migrated PostgreSQL web suite passed 159 tests including stale revision and grading rejection and retention of submitted marks. Browser checks used synthetic accounts and emulated phones.

## 2026-12-30 Asia/Damascus - Match the Homework action to the other Points tabs

The advisory Oxlint pass flags common Lucide actions with visible labels or missing naming and tooltip attributes. Its regression test checks warning severity and a successful exit. The existing strict lint pass still rejects warnings.

- UI placement — The administrator's Homework plus uses the same header position and icon style as the other Points tabs. Its localized name and tooltip identify the action.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in .artifacts/verification/plus-before and .artifacts/verification/plus-final. All six administrator cases in e2e/homework.spec.ts passed with the icon, target size, title and course navigation checks.
- UI approved — Independent reviewer visual_review inspected all six pairs and confirmed mirrored placement without clipping, overlap or changes to tabs, filters and navigation.

## 2026-12-30 Asia/Damascus - Keep points within one course

J10, J23, J28, J30 and J45. Students and teachers enter an available course or see an empty state. A saved catalog can display immediately while the server confirms the default. Administrators can enter previous memorization from student records. The points endpoint requires a course, and new awards require eligible enrollment. No existing records were rewritten.

- UI placement — On narrow teacher rosters, search occupies the first row above the filters. The header selector controls all Points forms and the homework review queues. Pinning a course sets the personal default without opening it. Historical entry stays on the administrator’s student record. Refresh stays available when no course is available. If the first read fails, teachers retain navigation and can retry the requested course.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in local .artifacts/before.png, after.png and integrated0.png through integrated2.png. The integrated run covers roles, homework and page ranges. The scoped run covers teacher switching and offline Points forms. The startup recovery and landscape tests cover the interrupted first read in .artifacts/verification/cibefore and ciafter. The merge351 run passed 15 cases, including six attendance-after-homework captures in e2e/homework.spec.ts. Compare .artifacts/integrated-course-picker-* with .artifacts/merge352-course-picker-* for the default pin. The merge352fix run passed all 13 cases after distinguishing the pin from the course name. Compare .artifacts/rstbefore-_.png with .artifacts/verification/rstfinal/results/_/cached-roster-_.png for stalled teacher links in e2e/startup-recovery.spec.ts. After #355, .artifacts/hw355-before-_, hw355-pending-* and hw355-done-* show the staff review flow in e2e/homework.spec.ts.
- UI approved — Independent visual_review agent compared the full screens and confirmed that neither picker offers aggregate points. The empty state, disabled navigation and homework shortcut remain legible with no blocking overlap, clipping or RTL issues. The same reviewer approved all six recovery screens with Attendance selected and Retry visible. After merging #351, visual_review confirmed that the selected course persists and unavailable activities remain muted in all six return screens. The reviewer also approved all six pin comparisons after #352, with correct RTL placement and only the enrolled course visible. After a narrow-screen correction, visual_review approved all six cached roster screens, including the full search hint in both languages. The reviewer verified all six homework comparisons, including the move to Reviewed, points and Undo.

The 480-student audit passed all three modes on the selected course, including a 230 ms stalled search. Legacy all-course links recovered in the six browser cases but exceeded the one-second target in some local large-fixture runs.

Local verification included bun run verify, 159 Rust web tests on disposable PostgreSQL and four Node/Rust backend parity cases. Earlier browser runs exposed stale cached course selection and fixtures expecting aggregate data. The integrated run passed all 19 cases after incorporating #349, including teacher and administrator saves for pages 582–604. Browser checks use synthetic users. Production verification follows merge.

## 2026-12-30 Asia/Damascus - Save daily homework incrementally

J45 lets families save Fajr and continue later. Student-only drafts use a separate revision and stay outside staff reports and scores. The first complete submission clears the draft. The existing push service attempts one generic reminder per subscribed browser from 21:00 Damascus time for unfinished drafts. Delivery is best effort. No physical device or live provider notification was tested. Applied additive migration 066 to Ashbal production after disposable rehearsal. Local verify passed (526 tests, 20 skipped), Docker Clippy passed and all 159 Rust web tests passed against migrated PostgreSQL. Six browser scenarios passed again in prayer-regression.

- UI placement — Save draft replaces Save day beside the remaining count while the form is incomplete. Saving shows a private draft confirmation and reminder instructions below the note.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in .artifacts/verification/prayer-before and prayer-final. e2e/homework.spec.ts checks two saves and reloads, no early submission, final retry and correction.
- UI approved — Independent visual_review agent compared the full screens and rechecked all 18 final images. Confirmation clears navigation, Cancel wraps cleanly and RTL mirrors correctly. Existing narrow English prayer labels wrap mid-word in both versions.

## 2026-12-30 Asia/Damascus - Simplify homework management

J47 keeps the assignment preview and pause confirmation separate. Archived schedules and saved forms move into a collapsed section below Templates. All 18 synthetic homework browser cases passed, including card activation from the icon, text, padding and keyboard, cancelling and confirming pause, and opening both archive item types. No live records or physical devices were used.

- UI placement — The assistant icon shares the Manage page title row. The published card opens the form and the pause icon sits beside the description. Arabic places both icons on the left and English mirrors them.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in `.artifacts/verification/hw-before` and `hw-reviewed`, with final report attachments in `hw-verified` from `e2e/homework.spec.ts`. A width regression on archive expansion was fixed and covered.
- UI approved — Independent visual_review agent inspected all 42 screenshots and confirmed mirrored controls, a single preview target and an unclipped archive. The existing floating copy link can cross a badge at the portrait viewport edge while scrolling.

## 2026-12-30 Asia/Damascus - Set a personal default from each course row

J23 replaces the separate default rows with one icon per eligible course. Saving another course leaves the current selection intact. Clearing the current default restores the shared choice. Local verification passed with 525 tests and 20 skips. All eight focused student and course preference cases passed on the updated base. The browser checks used synthetic data.

- UI placement — Course names still switch courses. A separate 44px icon sits at the left of each Arabic row and the right of each English row. Its fill shows the personal choice independently of the current row highlight.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in `.artifacts/verification/course-icon/` (baseline and updated). `e2e/homework.spec.ts` checks icon-only content, keyboard activation, position, target size, selection and reset.
- UI approved — Independent reviewer screen_check confirmed all six pairs show correctly mirrored controls, a distinct filled default and current highlight, no clipping and unchanged navigation.

CI exposed ambiguous course and default button queries. The courses and Points tests now match the intended accessible name exactly. All ten affected desktop and mobile cases passed locally.

## 2026-12-30 Asia/Damascus - Review homework from Points

J46 moves staff review out of assignment management. The bell opens both queues across courses. Each queue pages separately under the existing reviewer permissions. Approval and undo refresh the bell and both lists. The student points view is unchanged. All 159 Rust web tests passed against disposable PostgreSQL, including reviewed membership before and after approval. All 18 synthetic homework cases passed. Physical phones and live accounts were not exercised.

- UI placement — Points → Homework shows Awaiting review above Reviewed. The row opens details and its checkmark confirms directly. Create homework still opens assignment management.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots (320px portrait) in .artifacts/verification/beforehw and hwsecond, plus e2e/homework.spec.ts attachments for empty, management, pending and completed states.
- UI approved — Independent visual_review agent inspected 36 full screens and confirmed readable counts, approval, Undo and points, three management links on one row and no obstructed controls.

## 2026-12-30 Asia/Damascus - Keep the course when returning from Homework

J45 builds on #349. Switching from an assignment to a third course left the old assignment in the URL, then My attendance reopened the default course. Both failures reproduced on main in all six configurations. The fix clears the assignment on a course change and carries the current selection back to Attendance. All 17 focused synthetic browser cases passed, followed by six successful captures checking the active tab. Physical phones and live accounts were not exercised.

- UI placement — The existing course picker and My attendance tab retain the selection. Unavailable activities keep the static explanations and disabled navigation from #349.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in `.artifacts/verification/return/` (main and final pairs). The regression in `e2e/homework.spec.ts` checks the URL, active tab and disabled activities.
- UI approved — Independent reviewer visual_review confirmed the final six pairs show Attendance active, Homework and Points muted and the new course retained. Recapturing after navigation settled resolved the ambiguous Arabic highlight. The existing narrow English label wraps as before.

## 2026-12-30 Asia/Damascus - Keep memorization saves in place

J29 uses the shared six-second toast for successful saves. Quick recording no longer scrolls to the top. Confirmed records offer Undo until dismissal, navigation away or another write. Errors and pending retries stay inline. All six synthetic recording journeys passed, including Undo, automatic dismissal and stable summary position. No live student data or physical devices were used.

- UI placement — The toast floats above phone navigation and keeps Record, search, totals and tabs in place.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in .artifacts/verification/{before,after} from memo-before and memo-after. e2e/memorizationJourney.ts checks the summary position and toast lifecycle.
- UI approved — Independent visual_review agent inspected all six pairs and confirmed mirrored placement, visible Undo and Close, clear navigation and removal of the 54px banner gap. The toast briefly covers lower content.

## 2026-12-30 Asia/Damascus - Keep student activities scoped to the selected course

- UI placement — My attendance keeps the three existing overview positions. Unavailable activities show static explanations. My homework and My points stay in navigation with native disabled states.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in `.artifacts/verification/before` and `.artifacts/verification/after`. All 15 focused cases passed in `e2e/roles.spec.ts` and `e2e/homework.spec.ts`, including switching to a course with homework.
- UI approved — Independent reviewer visual_review inspected all six pairs. Disabled tabs remained visible, labels fit in both directions and the unrelated assignment and page suggestion were gone. The English portrait attendance message continues below the fold.

## 2026-12-30 Asia/Damascus - Keep homework reports visible on phones

- UI placement — Points → Homework keeps student search and separate sort and filter buttons above Awaiting review and Reviewed. The same toolbar serves Course summary. Select-all stays beside its label.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in `.artifacts/verification/{before355,after355,filters355,sort355}`. All 24 synthetic homework browser cases passed, including filtering to Reviewed and sorting in `e2e/homework.spec.ts`.
- UI approved — Independent points_review reviewer checked all six comparisons and both popups. Arabic mirrored correctly, the reset control fit in landscape and no controls overlapped.
- Sorting applies to the current page of each section. The offline coverage audit passed for 447 cases. No live records were used.

## 2026-12-29 Asia/Damascus - Follow the student's memorization direction

J10 now suggests one uncompleted page. Start backward at 604, continue backward after consecutive descending pages, and start forward in a new section such as 582. Same-day entries use database sequence. Only the student summary changed. All 159 Rust web tests passed with disposable PostgreSQL, including the direction examples. The HTTP regression runs in CI. No live student records were used.

## 2026-12-29 Asia/Damascus - Open My points from the entire row

Students can open their breakdown from the star, total or padding without a duplicate details button. Disabled courses keep a static summary. The agent instructions, coding standards and verification skill now cover single-destination rows and cards.

After integrating the homework shortcut, the compact suggestion note uses a slightly tighter line height to keep the homework button fully visible at 800 × 360. All 15 focused student and homework browser cases passed across desktop, portrait and landscape. The synthetic checks cover zero points, keyboard navigation with a positive total and disabled courses. Physical devices and live accounts were not exercised.

## 2026-12-29 Asia/Damascus - Compact student homework navigation

The week now stays on one row in Day and Last 7 days. All 18 homework cases passed alongside six screenshot comparisons. The first review caught an ambiguous hover state and a floating link covering the landscape summary. The selected date now has an outline and the week leaves room for the link.

- UI placement — The course picker already identifies the course. Removed the repeated identity line and moved date navigation beside the title. The shared workspace tabs switch between the existing views.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in .artifacts/verification/week-before and week-final for Day and Last 7 days. The student flow in e2e/homework.spec.ts checks the single row, date selection and tab state.
- UI approved — Independent Codex visual_review agent reviewed all 12 revised pairs and confirmed the selected date stands out from hover, the landscape link clears the week, and navigation fits in both languages.

## 2026-12-29 Asia/Damascus - Keep the My points summary above the tabs

Students saw the same summary disappear and reload when changing lists. The browser test reproduced four loading messages in four switches. Attendance and My points now share the initial pages response. My points keeps the four lists in memory for the current student and course. No new browser storage is used.

Checked J10 with synthetic accounts in English and Arabic on desktop, phone and Android landscape, including empty courses, switching during disconnection and saved attendance after reload. Physical devices and production student accounts were not exercised.

- UI placement — My homework remains in student navigation. The Homework tab shows earned credit. The four detail tabs sit between one shared total and the selected records.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in `.artifacts/verification/points-before348` and `.artifacts/verification/points-after348`. All three projects passed the student access journey in `e2e/roles.spec.ts`, including navigation uniqueness, tile alignment, and switching without loading flashes.
- UI approved — Codex reviewer `visual_review` inspected all ten pairs and confirmed aligned two-column tiles, mirrored Arabic navigation, one homework destination and readable details after scrolling in landscape.

## 2026-12-29 Asia/Damascus - Explain missing student homework

Students now see only active enrollments in the picker. Each assignment due today opens from a tappable row between memorization and points in the student overview. The same row opens My homework on days without assignments. Course publication and published cards specify active enrollment. Refresh retries a failed homework lookup. Existing history and authorization rules are unchanged.

All 158 web crate tests passed with disposable PostgreSQL. The 18 homework browser cases passed in English and Arabic across desktop, portrait and landscape. Production checks used aggregate counts only. The individual account’s enrollment remains unconfirmed.

## 2026-12-29 Asia/Damascus - Make the homework rating easier to find

The dark theme now leaves the track visible. A one-time gesture demonstrates sliding without choosing a score. Reduced motion keeps the grip still. All 18 homework browser cases passed after integrating the student navigation changes.

- UI placement — The grip, gesture and endpoint stars sit inside the existing rating between the question and scale labels. Students can tap or drag there without another navigation action.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in .artifacts/verification/rating-pairs from the rating-before and rating-after runs of e2e/homework.spec.ts. The student test covers the transparent track, unset state, drag, keyboard and reduced motion.
- UI approved — Gemini 4 Neon independently inspected all six pairs and confirmed a visible dark track, correctly mirrored endpoints and no new clipping or navigation issues.

## 2026-12-29 Asia/Damascus - Student points and visual review

Removed the duplicate homework shortcut reported above My points. Keep three tiles in one row when homework credit is unavailable. The student access test previously hid homework navigation with a 404 and cropped screenshots to the total. It now enables homework and checks navigation uniqueness and tile positions across all three browser projects. All three passed with synthetic data. Core checks now require a visual review record for UI files. Reviewers remain responsible for inspecting images.

- UI placement — My homework already opens from student navigation. The points tabs filter records. The course-specific due action on Attendance stays in context.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots in .artifacts/verification/points-before and points-final from e2e/roles.spec.ts, including separate landscape grid attachments in the final HTML report.
- UI approved — Independent Codex visual_review agent inspected six pairs and confirmed title hierarchy, single navigation destination and mirrored layout. The author also checked both landscape grid rows below the fold.

## 2026-12-29 Asia/Damascus - Adopt Sanad Core 0.1.0

The browser uses the [compiled release](architecture.md#sanad-core-integration) for account-scoped reads, edit identities, revisions, replay, projections, offline storage, messaging, realtime updates, peer sessions and browser recovery. Ashbal keeps its permission checks, notebook deltas, Arabic and English interfaces and private inbox notification rules. The new [version 3 migration](sync-design.md#upgrade-and-rollback) isolates a writer's attendance and student edits on a shared login. Ambiguous rows stay on the device for authorized reconciliation.

The release archive matched its SHA-256 and a clean frozen install succeeded with Bun 1.4.5. A synthetic Chromium session saved a mark in the previous browser, delivered it once after the upgrade, then saved a correction offline and delivered that once in the [compatibility build](railway-setup.md#rolling-back-the-browser-storage-upgrade). Both deliveries retained the original IDs and predecessor relationship. This exercise switched built assets at one origin with workers disabled. Separate browser checks covered the service worker and the bilingual blocked-tab recovery flow. The unmodified version 2 client cannot open an upgraded database.

WebKit originally sent a null Origin for a session write on the no-referrer page. The browser now verifies the exact destination and uses `cors` mode for same-origin POSTs without following redirects. The server keeps its origin checks. A held-response test reproduced a stalled roster during a profile or queue metadata update. The fix keeps reads alive when the login and grant authority are unchanged.

A second tab's first grant can become readable before its storage event arrives. If that event cancels an access check, the browser checks again. A cancelled check with no successor offers a manual retry. A late creation notice for the same verified grant previously closed a private message editor during a send. The editor now stays open when the notice matches both the live grant and the one this tab verified. English and Arabic tests cover retrying the same message ID and body after the failed send.

Linux checks used Rust 1.95 and the locked Sanad revision `8b509055c84469503d89f9e25ae9ad2435277a58`. Formatting, strict Clippy, workflow checks and Compose configuration passed. Disposable PostgreSQL runs passed all 158 web tests twice, one shared test, 60 agent tests, 28 Telegram tests, two WhatsApp tests and 535 Node checks. All four Rust lock audits passed with existing maintenance warnings for `chrono` and `proc-macro-error2`. The two servers returned matching results on all 24 large-database comparisons. Six rolling Chromium exercises covered a cold reopen, a worker update in an open tab and a lost acknowledgement in both deployment directions. WebKit also passed all three upgrade scenarios. Separate checks covered live private messages, conflicting retries, withdrawn access and a pending peer preview that appeared for an authorized administrator before the single committed event became visible to the student.

The final Linux build reproduced all 119 packaged assets byte for byte. Its web service passed sign-in, reload, OAuth, live sync and saved-account switching checks. Chromium and WebKit passed the three upgrade scenarios again. The compatibility build passed the open-tab and lost-reply rollback checks. Bilingual direct messages passed in both directions. A separate two-tab assistant check used a loopback HTTP server with the worker enabled. All six desktop and phone or touch profiles across Chromium, WebKit and Firefox hid the old workspace before navigation and kept the late reply out of the new account.

The [startup recovery test](../e2e/startup-recovery.spec.ts) once attempted two offline taps before the worker's reload had restored either row. The test now checks the restored marks and controls before injecting the second transaction failure. Eight desktop and eight phone repetitions passed. All 30 repeated mobile account cases and all 24 recovery checks passed, including socket loss and public cache eviction.

Local verification passed 525 unit tests. Twenty checks required separate services or opt-in settings. The release run passed 1,043 browser cases across desktop, phone portrait and Android landscape, then 427 offline cases. Ten browser cases and five offline cases were conditional on the viewport or a running Rust service. The offline audit accounted for all 445 cases.

The history scan stopped the release run on six snapshots of one synthetic DPoP replay digest. Recomputing it from the test key thumbprint, method, example URL and proof ID reproduced the public fixture. The [scanner policy](../.gitleaks.toml) now limits the exception to the generic key detector, the specific Rust test file and the exact assertion. Nine controls confirmed that the scanner still reads the file and flags changes to the digest, statement or path and separate findings in the same file. The history scan passed. Only scanner configuration and documentation changed after the browser suites. Provider delivery, physical devices and authenticated production writes were outside the tests.

## 2026-12-29 Asia/Damascus - Surface homework due in other courses

The attendance screen filtered out today's homework when a student opened a different course. It now shows one named shortcut per course with work due from the student's own assignments. The regression check failed on the previous build across all three screen sizes. The 18 synthetic homework cases then passed in both languages, including the shortcut, Back to the original course, and direct links. The offline coverage audit passed.

## 2026-12-29 Asia/Damascus - Clarify homework publication

The homework workspace now uses shared navigation and card styles to distinguish saved forms, templates and published assignments. Administrators can review the course, audience and dates and publish an assistant-saved form from its card. The server requires the saved rubric and revision and checks the audience again at confirmation. The browser fixtures use synthetic data. The disposable PostgreSQL suite checks the transition from a private draft to a form available to an eligible student and verifies confirmation retries.

The visual review led to draft-first ordering, compact phone navigation, explicit start dates and theme-aware status colors. The landscape and homework browser run passed 96 cases before these refinements. The final 18 homework browser checks passed on desktop, phone portrait and Android landscape in both languages. `bun run verify`, Rust Clippy, all 142 Rust web tests and the shared crate test passed. The database and browser checks use disposable fixtures.

## 2026-12-29 Asia/Damascus - Group the last two days in attendance hints

The attendance list now says “آخر يومين” or “the last two days” when both previous calendar days need checking. Other pairs retain individual labels. Five focused unit checks and six synthetic English and Arabic browser cases passed across desktop, phone portrait and Android landscape.

## 2026-12-29 Asia/Damascus - Shorten attendance reminders

Session reminders now use yesterday, the day before yesterday, recent weekday names and relative day counts in English and Arabic. Labels follow the current day in Damascus. `bun run verify` passed (436 tests, 20 skipped). Six synthetic browser checks passed on desktop, phone portrait and Android landscape, and four offline checks passed on desktop and phone portrait. The offline coverage audit passed.

## 2026-12-29 Asia/Damascus - Credit excused days in the Dawn PDF

The J14 attendance PDF now breaks ties in days present by counting effective Excused days, highest first. Earlier average recorded arrival breaks the remaining ties. The public ranking still uses attendance and arrival.

The regression test reproduced the old order before the fix. All 142 Rust web tests passed against disposable PostgreSQL, along with the shared crate test. Six synthetic browser checks passed in English and Arabic, covering desktop and phone PDF downloads and Android landscape notebook controls. The browser checks used mocked report rows. The database test verified the ranks.

## 2026-12-29 Asia/Damascus - Illustrate My attendance

Added book and star illustrations to distinguish memorization and points, with icons for identity, attendance totals and the empty course. The student data and navigation are unchanged. Added bilingual synthetic coverage for the empty course with points off. All nine focused Playwright cases passed on desktop, phone and Android landscape after correcting the Arabic fixture encoding. Browser checks used emulated devices. After CI flagged the missing offline mappings, linked both empty states to the student portal coverage. The audit passed for 432 cases and all four mapped offline checks passed.

## 2026-12-28 Asia/Damascus - Show student memorization suggestion and points

My attendance now shows a suggested next page from the student's latest complete memorization and the selected course's personal points total. The suggestion spans courses, skips completed pages and is identified as a suggestion rather than a teacher assignment. Points-disabled courses hide their total; offline and failed reads have explicit states.

`bun run verify` passed (435 tests, 20 skipped). The student journey passed in English and Arabic on desktop, phone and Android landscape after correcting a numeral expectation. The Rust web suite passed 141 tests against migrated disposable PostgreSQL in Docker. The additional Rust HTTP parity assertion requires the production web-image harness and remains for CI. Live deployment and behavior checks follow merge.

## 2026-12-28 Asia/Damascus - Keep homework assistant clear of navigation

The Homework → Programs assistant now uses the same workspace layout as the Messages assistant. The homework browser test checks dialog placement and composer access after both launch actions. The desktop assertions reproduced the overlap in English and Arabic before the fix. After the fix, 48 focused checks passed with synthetic accounts, including desktop, phone portrait and 800 × 360 Android landscape.

## 2026-12-28 Asia/Damascus - Remove assistant chat notices

Removed the ratings notice below the assistant header and the saved-chats notice below the composer. The chat history still shows its saved-chats notice.

All 16 focused browser checks passed using synthetic sessions in English and Arabic across desktop, 320px phone portrait, and 800 × 360 Android landscape.

## 2026-12-28 Asia/Damascus - Start homework from Points

For J47, administrators could see an empty Homework tab in Points without a way to create an assignment. Online administrators with write access can now open Programs from that tab. Starting from a template or the assistant puts the selected course name in an editable draft when available. Publishing still requires confirmation.

The missing button reproduced in both languages on a 320px phone. All 26 focused browser cases passed across desktop, portrait and 800 × 360 landscape, including Arabic dark mode, teacher visibility and return navigation. The offline coverage audit passed. These checks used synthetic accounts and stopped before sending a prompt or publishing an assignment.

## 2026-12-28 Asia/Damascus - Fix My Points in dark mode

The four breakdown tiles in J10 now use the selected palette's raised dark surface. The light theme retains its existing background.

Playwright reproduced the light tiles in dark mode before the fix. The regression check covers pages, assessments, manual points and homework in English and Arabic on desktop, phone portrait and emulated Android landscape. It also checks the switch back to Light.

## 2026-12-28 Asia/Damascus - Add course homework

J45–J47 add Student homework, staff activity and review, course standings, and administrator programs. Homework is opt-in. Reports and notes use separate private storage, and confirmed credit appears in the existing points tally. The latest family design uses four prayer choices, a kindness slider with a star character, per-question guidance, and a static daily grade.

The migration has been applied repeatedly to disposable PostgreSQL. The Rust web suite passed 141 cases, including publishing, corrections, item removal, note privacy, standings, guidance updates and version pinning. Al-Bouti browser verification passed 22 selected cases in English and Arabic across desktop, 320px portrait and 800 × 360 Android landscape. Verification uses synthetic records.

## 2026-12-28 Asia/Damascus - Restore homework previews in the assistant

The Al-Bouti website assistant found Winter 2026 but rejected the prayer program candidate before calling the preview dispatcher. The agent now honors the preview schema's explicit permission for candidate fields. Homework turns can also save quality feedback using the existing database allowlist, which omits individual homework tool names.

The preview regression failed before the fix and passed afterward. All 60 agent tests and 141 web tests passed locally, including disposable PostgreSQL for the web suite.

## 2026-12-28 Asia/Damascus - Simplify direct messages

For J41, Enter sends a valid draft and Shift+Enter adds a line break. Enter during text composition leaves the draft in the composer. The chat header identifies the contact and bubbles show only message text. Selecting a bubble reveals its Damascus timestamp underneath. A failed send keeps the existing retry and message ID.

`bun run verify` passed with 435 tests and 20 skipped. Six focused Playwright cases passed in English and Arabic across desktop, 320px phone portrait and 800 × 360 Android landscape. They cover keyboard and touch timestamp disclosure, draft validation, line breaks, composition events, retry and offline cleanup using synthetic accounts. Native phone keyboards were emulated.

## 2026-12-28 Asia/Damascus - Display student names in Syrian order

J11, J12, J14, J15, J17 and J24 now display the father's name between the given and family names whenever it is used for disambiguation. This includes the Dashboard list of students to follow up, attendance reports and QR labels. Older names with a parenthesized father name display in the same order, and saved searches still recognize the old label. The change formats names at display time and keeps the original values for roster edits and matching.

`bun run verify` passed with 434 tests and 20 skipped. The browser suite passed all 110 selected cases. A final run of six name cases checked Dashboard, Attendance, Summary, profiles, roster and course membership in English and Arabic on desktop, 320px portrait and 800 × 360 Android landscape. All 133 Rust tests and four Rust HTTP parity cases passed against disposable PostgreSQL. Browser evidence uses synthetic records and emulated devices.

After merging the message notifications change from main, all 12 name and notification browser cases passed, as did `bun run verify` and 135 Rust tests. The offline coverage map now points both bilingual name cases to the existing cached roster check.

CI exposed tests that looked for the given name by itself in the compact roster. The export and contact test now selects the student by ID and still checks the displayed name at each width. The offline student creation benchmark checks the profile button by its accessible name after restart and reconnect. Eight focused browser checks and both offline contact cases passed.

## 2026-12-28 Asia/Damascus - Deliver private message notifications from Railway

The deployed service worker had no push handler. Conversations could fetch incoming messages while open, with no path to alert users after closing Ashbal. The web service now registers opted-in browser subscriptions, queues alerts with committed messages and delivers them through standard Web Push. The alert opens the inbox and omits message content and sender identity.

The missing handler was reproduced in a worker test. The notification and existing Messages browser checks passed 20 cases, including English and Arabic on desktop, phone portrait and Android landscape. Seven focused Rust checks passed on disposable PostgreSQL 17, including a committed message, duplicate retry, revoked access, session deletion and the encrypted alert payload. Physical device delivery still needs verification.

The browser audit caught that the new notification tests lacked offline coverage. They now verify that disconnecting closes the settings, leaves the saved preference intact and allows users to disable notifications after reconnecting.

## 2026-12-27 Asia/Damascus - Mount roster tables on expansion

For 10WH-03, keep the course group names and filtered counts in native disclosures and render rows only for the open group. A new search opens the first matching group without moving focus. Added J17 coverage for keyboard toggles, nested course details, changing groups, search, cancelling a move and returning from a profile.

Compared production builds with 2,000 synthetic students in 20 groups. With every group closed, the document shrank from 73,465 elements on desktop and 99,465 on mobile to 305 on both. Opening a group now includes rendering its 100 rows. Chromium emulation on a shared host does not establish physical device latency.

All 35 selected Playwright cases passed across desktop, portrait and landscape, including six timeouts that passed on a separate run with tracing off and a longer timeout. All eight grouped roster offline cases and the offline coverage audit passed. Switching between 100-row groups revealed that collapsing a tall table above the next summary could leave focus off screen. Keep the focused summary in view after expansion and check this with two long groups. Pause the test clock during the mocked conflict to exercise a fast rejection even when the host is busy.

## 2026-12-27 Asia/Damascus - Index reversal targets, memorization and points Migration 062 speeds up QR eligibility, memorization and points reads without changing the queries. PostgreSQL 17.12 used the new indexes on both packed and unpacked fixtures of 613,170 events. All six result digests matched before and after in each layout. Reapplying the migration preserved both indexes, and dropping and rebuilding them succeeded. The third QR execution fell from 6,227 to 488 ms packed and 4,716 to 417 ms unpacked. These synthetic database timings exclude application latency and production lock contention. Schedule the builds during low traffic because they block event writes until commit.

## 2026-12-27 Asia/Damascus - Keep the first PWA download out of startup

10WH-10 defers registration on uncontrolled pages until the initial screen has a chance to paint. A 16-second fallback covers stalled requests and suspended frames. Controlled pages still register immediately. The deployment benchmark and browser tests now poll the resolved activation state before treating a reload as warm.

On a shared synthetic 400 kbps link with 600 ms latency and 4× CPU slowdown, two alternating Chromium trials per build averaged 25.63 → 19.26 seconds for Attendance and 25.10 → 18.81 seconds for My attendance. Homepage differences were small and mixed. The candidate transferred zero worker bytes before the controls appeared. All 57 public entries installed, and both attendance screens reopened offline. Installation finished about four seconds later on those routes. The public homepage still requires a connection for fresh navigation.

Local verification passed 411 unit tests with 20 skipped. After the full offline run exposed a missing signal on the verification gallery, I added it and ran the affected suites. All 76 focused desktop and phone offline cases passed, four on retry after timeouts. Another 16 online and four Android landscape checks passed. Both builds recovered all three simulated deployments with no HTTP requests in any 35-second idle window. Warm timings varied on the shared machine. These checks use synthetic data and emulated devices.

## 2026-12-27 Asia/Damascus - Keep agent instructions and Awqaf dates consistent

For J42 and J44, the provider received instructions for unavailable tools. An Arabic reply giving one date for everyone also exposed course grades and failed the Awqaf date check. The web and Telegram agents now build instructions from the tools available on that turn. Awqaf proposals and their advertised date choices use the same interpretation of the reply and the previous batch's month and year.

Local checks passed for `bun run verify`, 58 agent tests, 125 web tests on disposable PostgreSQL 17, one shared test and 28 Telegram tests. Synthetic provider requests cover restricted tools, Arabic ordinal months, a shared date, conflicting years and rejection of incorrect dates and enrollments before confirmation. No live student records were changed. Live model selection and deployment remain separate checks.

## 2026-12-27 Asia/Damascus - Look up correction targets by event ID 10WH-01 removes two full event scans from J18 corrections. Both queries probe the existing UUID primary key and require the original text to match. The lock query checks both student references in name and ID order, including inactive students. No migrations or new indexes. On PostgreSQL 17.12 with 613,170 synthetic events per layout, all eight plans switched from sequential scans to primary-key scans. Ordered locks, target data, replies and reversal contents matched. Median Rust handler time over five runs after warmup fell from 169.6 to 5.6 ms for one target and 359.5 to 19.8 ms for ten packed targets. Unpacked times fell from 220.3 to 6.4 ms and 401.2 to 16.5 ms. The local test rolled back each batch and excluded HTTP, authentication, commit and concurrent writers. All 183 Rust tests passed, including the PostgreSQL checks for exact target spelling, duplicate targets, mismatched student references and lock order. Rustfmt, Clippy and the attendance packing and rollback test passed.

## 2026-12-27 Asia/Damascus - Correct student names and record Awqaf marks in chat

J42 and J44 addressed an Arabic follow-up that lost the name correction and suggested course grades for Awqaf marks. The assistant uses current profile values for corrections and recognizes a successful website receipt after contact details are removed. A single confirmation can now record several course-linked Awqaf assessments in Points. Missing days require clarification. The server checks every assignment and enrollment in the same transaction.

Local checks passed for 57 agent tests, 125 web tests on disposable PostgreSQL 17, one shared test and 28 Telegram tests, including synthetic Arabic turns, rollback and exact retries. Model responses were simulated. No live student data was changed.

## 2026-12-27 Asia/Damascus - Keep Dawn attendance within query timeouts 10WH-06 replaces the arrival self-join with a filtered window over surviving marks. Dawn queries read reversals with each roster member's marks, select the latest status by sequence and number valid mornings in groups of ten. Journey patterns use only the selected dates. No migration or timeout change. On PostgreSQL 17.12 with 613,170 synthetic events per layout and the existing indexes, ranking for 375 enrollments went from a 4-second timeout to median execution times of 311 ms packed and 296 ms unpacked. Milestones, periods and both staff reports also finished in under a second. Ordered results matched across ten query shapes, two roster sizes and both layouts, including a repeat with a temporary reversal index. For timed-out originals, the comparison disabled nested loops locally. These measurements exclude HTTP overhead and production traffic.

## 2026-12-27 Asia/Damascus - Keep History at 100 rows after hydration

10WH-05 keeps J18 bounded when the full notebook replaces the focused History page or reopens offline. History still projects the authorized ledger in sequence order and filters before paging. The client tracks the end of each older page independently of the server cursor so an appended correction leaves that page in place.

On separate production Vite builds with 1,500 synthetic students and 151,000 events, the 393×852 Chromium run at 4× CPU slowdown went from 16,000 rendered rows to 100. After hydration, DOM nodes fell from 320,224 to 2,227, listeners from 64,541 to 941, sampled peak JS heap from 225.77 to 167.44 MiB and post-GC heap from 157.16 to 85.80 MiB. Opening History from Attendance took 30,189 ms before and 205 ms after. Older records took 216 ms and returning to newest took 134 ms. The previous full view had no page controls. These single-run timings depend on machine load and heap sampling excludes worker and native DOM memory.

The offline coverage audit and 32 focused Playwright cases passed. The six pagination cases passed again with localized titles and 44px targets in English and Arabic on desktop, 390×844 portrait and 800×360 Android landscape. The test waits for service worker activation before opening History so offline preparation does not trigger an online reload. After two benchmark-report timeouts under load, `bun run verify` passed with Node's compile cache enabled and unchanged timeouts (407 passed, 20 skipped). Browser fixtures use synthetic data. Physical devices and live providers remain untested.

## 2026-12-27 Asia/Damascus - Measure station connection delays

Added aggregate discovery, retry, scan readiness and accepted message counters for J34 before tuning P2P. A synthetic station took 14 seconds to verify while the successful attempt alone took 500 ms. The report now shows both. No changes to polling, retry timing, WebRTC, attendance delivery or storage. The existing bounded header and log budget still apply.

All 107 peer unit tests and 181 Rust tests passed locally, including the migrated disposable PostgreSQL suite. Browser simulations cannot establish why a physical hotspot missed checks. The next live session is needed to measure capture coverage.

## 2026-12-27 Asia/Damascus - Keep attendance taps local to one row

10WH-08 asked why a single Present tap rendered 14,000 rows. Memoized the complete row, stabilized its callbacks and skipped the table model when no column filter or sort is active. Scoped CSS rules that triggered whole-roster style recalculation when the checkmark and correction button appeared. The write queue and ledger are unchanged.

On 2,000 synthetic students, separate production builds ran in alternating order with six taps per build in each English and Arabic viewport. Median feedback fell from 161 to 36 ms on desktop and from 1,318 to 256 ms across the two 4× Android viewports. Each instrumented tap rendered one row before feedback and two through refresh. Save and refresh still produced long tasks. These local focused reads do not measure physical devices or live delivery.

Ran the 31 focused unit checks, `bun run verify` and 93 selected Playwright cases. All 92 applicable cases passed across the initial and serial runs. One mobile-only check skipped desktop. The initial run hit 18 timeouts, so the retries used one worker with tracing off and longer test budgets.

## 2026-12-27 Asia/Damascus - Keep focused validators across navigation (10WH-07) Returning to a course or Attendance used to redownload the session after another view displaced its validators. Keep up to four exact URLs per active grant, bounded by 24,000 events and 225,000 expanded marks. Every read still checks the server. Denial, sign-out or a grant change clears all entries. Two Playwright runs per build and network profile used production Vite assets and synthetic HTTP responses for 1,500 students and 201,750 events. Both unchanged return paths went from 835,193 gzip body bytes to a bodyless 304. With 600 ms latency and 400 kbps download, the baseline exceeded the 15 s deadline and the new requests completed in 708–749 ms. In separate completed-transfer runs with the browser deadline extended, mean whole-page heap after collection rose by 0.71 MiB for the course return and 0.20 MiB for the tab return. These local runs exclude live database and provider behavior. `bun run verify` passed (423 tests passed, 20 skipped). After an initial run hit timeouts, 32 of 34 targeted Playwright cases passed with one worker, including offline restart, denial and focused recovery. The account-switch label check at `e2e/course-preference.spec.ts:265` failed on desktop and phone. The same failure reproduced on desktop with the untouched 0e088477 build.

## 2026-12-27 Asia/Damascus - Parallel Rust validation

Resumed the interrupted CI change after #290. Run audit, formatting and Clippy alongside the PostgreSQL tests so database feedback can arrive sooner. Both jobs reuse Cargo artifacts locally and Verify requires both to pass. Checked the workflow structure and retained the explicit database test selection. Hosted timing and queue impact remain unmeasured.

## 2026-12-27 Asia/Damascus - Reuse the committed offline notebook (10WH-09)

Each local mark and note still commits under Web Locks. A matching grant and revision let the tab read both queues and the catalog together without transferring the full history again. Already queued taps share a final projection, including when the last write fails. Acknowledgements and replacements change the revision. Other tabs and cold starts still restore from storage.

On a shared Windows host, Chromium 159 at 4× CPU slowdown took 313.53 s before and 17.54 s after for 50 individual Present commits against a production build with 1,500 synthetic students and 150,000 events. Worker restores fell from 50 to zero and blocking time from 148.06 s to 8.48 s. Both runs restored the exact queue offline and drained it after a dropped response with a byte-identical retry. These single runs measure a burst of taps. Physical Android performance remains unverified.

Local verification passed with 412 unit tests and 20 skipped. All 146 selected offline cases passed across runs after fixing two test races and rerunning timeouts. Desktop restart and reconciliation took 46.1 s on the final run with its original 60 s limit. Eight focused UI checks passed, including English and Arabic reconnects on desktop, phone portrait and Android landscape.

## 2026-12-27 Asia/Damascus - Stream notebook queries with known parameter types

The notebook now sends each snapshot query and its parameter types together. This removes one prepare round trip per stream while keeping the same SQL, row order and locks. A full snapshot uses four streams and a catalog uses three.

On local PostgreSQL 17 with 100 synthetic students and 500 notes, all 272 paired responses matched across two teacher scopes and four response modes. After four warmups per case, 30 alternating pairs in a single-worker debug build gave browser medians of 4.18 → 3.90 ms for the catalog, 13.48 → 13.31 ms for full reads, 13.71 → 13.21 ms for unchanged deltas and 24.60 → 23.76 ms for gzip. Assigned-roster catalog and gzip p95 rose by 0.18 and 0.41 ms. Production latency and Railway savings remain unmeasured.

## 2026-12-26 Asia/Damascus - Headless CI installs

Skip full Chromium downloads for headless browser jobs. Keep the executable for QR PDF parity. Checked the Playwright install plan and workflow YAML locally. Hosted savings remain estimates.

## 2026-12-26 Asia/Damascus - Reduce compression during browser verification

After a preview server ran out of memory compressing responses, the compute audit targeted repeated asset requests. Verification now skips Vite's compressed size report and requests uncompressed assets on loopback. Five sequential requests for a 496,000-byte synthetic script went from five gzip responses to zero with identical decoded bodies. Normal preview still compressed all five. Checked the synthetic account endpoint and HTML response. Local verification passed with 404 tests and 20 skips. Peak memory under concurrent load was not measured.

## 2026-12-26 Asia/Damascus - Batch project reads

The tool-call audit found repeated shell startup costs when agents read project context. The recovered guidance groups independent reads and keeps a fresh check for mutable state. Reading 16 project files in separate Windows PowerShell processes took 134.7 seconds. One process took 17.6 seconds in the same comparison and 10.5 seconds on a repeat. These local timings include startup under load and do not predict whole-task savings.

## 2026-12-26 Asia/Damascus - Offline attendance reconnect

The runtime hunt found one IndexedDB commit and queue notification per mark. The client now commits a validated response together, preserving queued successors and conflicts. Five alternating local Chromium samples with synthetic replies and a prepared roster gave median sync times of 2,563 to 39 ms for 480 marks and 98 to 13 ms for 48. With 96 marks, 4× CPU throttling, 600 ms per attempt and a lost first reply, times were 2,712 to 1,843 ms. These timings exclude the real backend and physical phones. All 14 focused unit cases and 18 browser cases passed, including English and Arabic reconnects on desktop, portrait and landscape.

On WebKit, delaying the first acknowledgement by 1.5 seconds and reloading after server acceptance produced two identical receipts and one event on both revisions. Recovery tests now check the local commit before reloading and asserting a single upload.

## 2026-12-26 Asia/Damascus - WhatsApp Community appearance

Community had its own green controls. Messages and Courses now use the same section navigation, actions, panels and palette-aware progress bar. The 48 synthetic Playwright cases for Community, WhatsApp, Messages and themes passed. Checked both palettes in light and dark mode in English and Arabic on desktop, portrait and 800 × 360 landscape. No live WhatsApp account or physical phone was used.

## 2026-12-26 Asia/Damascus - Wait for tool results

The tool-call audit counted 27 explicit sleeps totaling 85 minutes. The recovered guidance favors check notifications, existing process results and bounded deployment waits. Reviewed the live verifier's argument handling and polling loop. A site selects its configured services and cannot be combined with service overrides. No live deployment was run. The logs do not establish how much of each sleep was avoidable.

## 2026-12-26 Asia/Damascus - Shared table sorting

The runtime hunt found repeated locale setup during text sorts. Each table now reuses a collator until its language changes. On Chromium with 4× CPU throttling, a 480-row sorted table hook took 194 to 20 ms in English and 214 to 17 ms in Arabic. The full roster interaction improved much less, from a pooled median of 2,088 to 2,009 ms. The synthetic desktop, phone and landscape checks passed, including switching languages with an active sort. Desktop and phone also passed disconnected. These local runs do not establish physical-device latency.

## 2026-12-26 Asia/Damascus - Reviewed audit findings

Consolidated route checks, student links, operation validation, attendance labels, enrollment locks and synthetic fixtures. Both enrollment APIs retain their own writes and reject conflicting identities. The standalone image now reuses the root Rust build. Plain web test runs report database cases as ignored. CI and the full benchmark explicitly run those cases with separate migrated databases for the session outage.

Verified 124 web tests with PostgreSQL 17, 86 passed and 38 ignored without it, and an expected configuration failure when explicitly selecting a database case without its URL. The rollback SQL, 55 agent tests, shared crate test, Clippy, 19 focused API and Telegram tests, offline coverage audit and 26 English and Arabic browser cases passed. Built the standalone target and checked local health. The browser cases used desktop and emulated phones, including 800 × 360 landscape. No live accounts or full performance benchmark were used.

## 2026-12-26 Asia/Damascus - Cache repeat formatting checks

The compute audit found that verification reparsed unchanged files on every push. With one CPU, Prettier used 26.27 CPU seconds to populate its content cache and 2.39 seconds on a repeat run. Peak RSS fell from 299 to 129 MiB. A same-size edit with the old timestamp and a change to formatting options both failed as expected. Formatting the fixture restored a passing check. Fresh CI checkouts still scan all files.

## 2026-12-26 Asia/Damascus - Shorter browser checks

To reduce CI wait time, distribute the existing online and offline Playwright suites across ten runners. The Firefox and WebKit recovery checks still run once each. Checked the workflow with actionlint and compared Playwright listings across all ten shards with each full suite (961 regular and 386 offline tests). Hosted timings depend on available runner slots.

## 2026-12-26 Asia/Damascus - Independent masjid profiles

The second mosque needed a circular seal and blue palette while Al-Bouti retained its original identity. Replaced source substitutions with build profiles for the web app, install assets, invitations, print, MCP and Telegram. The assistant checks student links against its own configured web origin. Added customization and onboarding skills, a [decision guide](masjid-customization.md) and project-specific live checks. No database changes, data seeds or role grants.

Local Chromium checks passed 118 cases on Al-Bouti with one viewport-specific skip and 36 cases on Sayyid Al Kawnain, including English and Arabic desktop, phone and Android landscape. Verified the selected build's offline assets and QR renderer. Docker checks covered PostgreSQL, Rust web, Telegram, shared and assistant tests and Clippy. Production revisions, native installation and real provider sessions require separate checks.

## 2026-12-26 Asia/Damascus - Parallel worker checks

To shorten CI for worker changes, run the WhatsApp tests alongside the native web job and move the conditional Telegram build and tests out of core. Verify requires both new jobs. Checked workflow syntax and retained the Node compatibility fixture, input filters and manual full run. Hosted worker runtimes still depend on runner availability.

## 2026-12-26 Asia/Damascus - Restore Railway discovery for attendance peers

Production reports showed account-only discovery and unanswered WebRTC checks during attendance. Peer discovery now reads Railway's single `X-Real-IP` first and keeps single-hop `X-Forwarded-For` support when that header is absent. Malformed or repeated Railway headers keep discovery within the account. Authentication, grant checks, device proof and cloud uploads are unchanged.

The summary separates network and account reports. Bounded counters distinguish filtered host candidates, missing candidate pairs and explicit zero replies without logging addresses. Two Chromium processes exchanged test data using mDNS and private IPv4. An unreachable port produced `iceNoReply` on both sides. Local checks covered the peer tests, 124 Rust web tests on disposable PostgreSQL, the shared crate, attendance rollback and Clippy. A physical hotspot and successful production peer updates still need live evidence.

## 2026-12-26 Asia/Damascus - Reuse the production image in CI

To remove duplicate release builds, distribute one Docker image to parity and offline jobs. Reuse intermediate layers from main. The image stays within the workflow and no registry credentials are required. Checked actionlint and the pinned action inputs. Cold builds and artifact transfer can increase elapsed time until main populates the cache.

With stalled requests, the dashboard and attendance filters exceeded one second under parallel load. Filters missed the budget again on retry. Both passed on a single worker using the same CI image and Chromium version (340 ms and 409 ms). Schedule these workflows alongside the other isolated cases before each shard starts parallel work. The original fixture, budgets, assertions and complete 147-case gate still apply.

## 2026-12-26 Asia/Damascus - Print and track student cards in batches

Administrators can start with attendees who have no recorded print, add a limited number of names and include replacement copies on the same PDF. The picker carries over the Settings course, shows the last sheet and keeps pending PDF reminders for the same account on this browser. Confirmation checks the original student IDs and QR revisions before setting the shared `card-printed` flag in one transaction. Downloading and dismissing leave the flag alone.

Local checks covered English and Arabic synthetic PDFs on desktop, narrow phones and Android landscape, 120 Rust tests on disposable PostgreSQL, Clippy and four Rust HTTP parity cases. The HTTP checks include access denial, stale codes and safe retries. Physical printing and live student records were outside these checks.

## 2026-12-26 Asia/Damascus - Distribute the outage audit

To shorten CI, assign each offline scenario to one of four runners. Keep the three modes together, spread isolated work evenly, preserve fixture indices and reject stale baseline IDs. Checked the full catalogue partition and shard unit tests. Hosted runs must verify timing budgets under load.

## 2026-12-25 Asia/Damascus - Edit attendance from the student calendar

Selecting a marked day shows Present, Absent and Excused for editable course records directly below the calendar. Choosing a status uses the existing attendance sync with the observed event revision. The selected history date determines the write and the session date stays in place. Closed courses, withdrawn enrollments and legacy unscoped records remain readable.

The bilingual synthetic browser journey covers keyboard and tap input, 44px targets, the sync request, reload, and the closed-course read-only state on desktop, 320px portrait and 800 × 360 landscape. The offline desktop and portrait runs also reload before reconnecting to deliver the edit.

## 2026-12-25 Asia/Damascus - Refresh the Hono lockfile resolution

The dependency audit flagged Hono 4.13.23 while checking the student calendar PR. Hono 4.13.26 fixed GHSA-fchq-xxfc-3c5m. Bun refreshed the shared dependency to 4.13.28 within all existing version ranges. The frozen install and dependency audit passed.

## 2026-12-22 Asia/Damascus - Discover deployments during staff navigation

Repeated section changes could leave an online workspace on the previous build while its socket stayed connected. Staff navigation now checks in the background at most once a minute. A ready update still waits for a safe switch.

All 36 deployment browser checks passed over two runs, including stable connections in English and Arabic on desktop, portrait and 800×360 landscape. Four PWA unit tests and the offline coverage audit passed. These checks used synthetic deployments. Already open older clients need to load this fix once.

## 2026-12-21 Asia/Damascus - Integrate HTML reports into assistant chat

Removed the white answer bubble and toolbar around HTML reports. Expand overlays the top end corner and feedback follows the report. The iframe matches the chat palette and the agent gets instructions for transparent, responsive fragments with space for Expand.

Six synthetic English and Arabic Playwright cases passed across desktop, 320px portrait and 800x360 landscape with light and dark themes. Docker passed 52 agent and 119 web tests with disposable PostgreSQL. Live model output was not sampled. Saved reports can retain their own styling.

Browser shard 1 caught two stale offline coverage entries after the landscape test rename. Updated both language mappings and verified all 393 cases with `bun run verify:offline:coverage`.

## 2026-12-21 Asia/Damascus - Route Telegram requests and verify contact lookups

A signed-in contact lookup incorrectly reported a missing number. Telegram then rejected the student's profile link. Keep commands, authentication, explicit menu prompts and feedback in the worker. Send ordinary signed-in conversation to the shared assistant with the server-authorized tool results. The model can refer to detected phone numbers and emails through turn-local references. Primary sign-in changes stay in the account workflow.

Added answer ratings and emoji replies, plus a collector that checks previous deployments and joins ratings without storing chat identifiers. Native private-chat reactions remain outside this flow.

Local verification passed with 52 agent, 28 Telegram, 119 web and one shared Rust test, Docker PostgreSQL, Clippy, 17 quality collector tests and `bun run verify`. A read-only live collector preview succeeded. Provider behavior was tested with synthetic responses. Production retention settings and delivery to a live private chat were not verified.

## 2026-12-20 Asia/Damascus - Save staff work on the device and confirm it after reconnect

The large phone benchmark on the previous release passed 90 of 147 checks. The 57 failures covered 20 workflows. Several forms still waited for a live request, some reads had no saved projection, and a workbook waited for attendance data before the user chose that sheet. The original 49 workflows and all three network conditions still use the same test protocol, fixtures and limits.

Prepared staff workspaces now commit typed changes to IndexedDB under the active grant, show them on the affected pages and deliver them in order. The server checks authorization and the observed record versions. An operation receipt commits with the write, so losing a reply and retrying cannot duplicate it. A rejected change stays available for review. Credential changes, photo uploads, account provisioning and access decisions still require a live session.

Restart tests caught a roster editor holding an old value after a fresh read and a saved memorization range hidden among older records. New coverage includes a stalled or aborted storage operation, two tabs, a lost reply, a profile conflict in both languages and revocation of a queue on sign-out. The isolated Rust and Postgres suite passed all 117 tests. After updating to the current lockfiles, all 193 Rust tests passed across the web, shared, agent and Telegram crates. The Telegram storage check used Node and the locked JavaScript dependencies inside the Rust container.

The sitewide suite caught a canceled account switch losing its prepared grant and a new mark exposing a correction before its event had synced. Keep the grant through failed or canceled sign-in and retire it on a successful switch. Attendance and history now offer reversals only on confirmed events. A mixed-state regression checks two students through an offline reload and a reconnect. A prepared memorization history also reopens from the student profile while disconnected.

On the same production Docker image, the large `ashbal-offline-v4` suite passed 147/147 on phone and 147/147 on desktop in Chromium. Each run covered the same 147 IDs as the original report, including all 57 failures. The slowest action while disconnected or waiting for the server was 711 ms on phone and 699 ms on desktop against the 1,000 ms budget. Both runs verified 27 saved effects after restart and two lost-response retries. These are local synthetic measurements, with an emulated phone and a loopback connection.

The stricter `ashbal-offline-v6` production audit cuts active HTTP and WebSocket connections. All 147 cases passed again on both phone and desktop with the large fixture and three workers, using the same action, restart and delivery budgets. The phone CI run passed with an empty exception list. Both profiles exercised the same IDs as the original failures. The six Playwright socket-loss cases also passed on Chromium, Firefox and WebKit.

One worker printed a complete report but held an upstream notebook connection open. The meter now closes its own HTTP pool and both WebSocket endpoints on disconnect. The shutdown regression failed before that change. The subsequent CI run finished without intervention. These checks use loopback networking, synthetic accounts and device emulation. They do not test physical installation, live account changes or delivery through external providers.

The first hosted audit missed the one-second limit on two workbook checks. The membership table mounted hundreds of editable rows before it could respond. It now renders the first 32 and adds more as focus or scrolling approaches the end. At threefold CPU slowdown, stalled and disconnected exports took 604 ms and 625 ms. Both also passed at fourfold slowdown. Six English and Arabic browser tests opened the offline workbook before scrolling and verified all 480 students, search, keyboard navigation and bulk selection across desktop, portrait and landscape.

The next hosted run passed both exports but missed two disconnected saves. A CPU trace found the whole event log being copied onto the UI thread during student and teacher edits. The browser now checks the pending queue without starting the inactive notebook and keeps a small course catalog alongside a full save. Above 8,000 events a cached worker reads the snapshot. The UI validates batches in order and publishes only the complete result, with the original reader as a fallback. All four stalled and disconnected saves passed under fourfold CPU slowdown. The [recovery tests](../e2e/startup-recovery.spec.ts) confirmed zero full reads on the forms and restored the final mark offline with and without workers. The [export tests](../e2e/course-export.spec.ts) also opened the attendance sheet from a saved full notebook.

Firefox reused an HTTP cache entry on a fresh public homepage visit. WebKit reported a different navigation error. The supplemental checks bypass that HTTP cache for the fresh Firefox visit and verify a failed navigation and an empty tab in both engines. All three public homepage cases passed on each engine. Chromium keeps the same disconnection assertion.

Two hosted attendance date checks exceeded the 12-second online preparation limit. Changing dates could restore the whole saved notebook twice, even after the requested day arrived. The reader now releases its transaction before copying the result and stops when the current view has a validated response. Register summaries save compact validated indices. Older saved summaries remain readable. Changing a roster search reuses the attendance counts. The four search actions took 795–882 ms under twofold CPU slowdown with stalled or disconnected requests. [Large list tests](../e2e/roster-search.spec.ts) also caught focus loss when returning to the last student. All 12 desktop, phone and landscape cases passed after keeping the original list mounted.

Firefox sometimes retried a held write as the previous test closed. The proxy now stays disconnected until the next context opens. A real HTTP regression verifies that a late POST cannot reach the server. Ten affected Firefox cases passed on the production image, with no private API request escaping during or after the simulated outage.

WebKit exposed a flash of Arabic layout before the app read the saved English choice. It also reported the network back before a guest session check could reach the server. The shell restores the saved language before first paint. A dropped guest read gets one retry while the form is open. An offline sign-in sends no password. A blocked local journal keeps the loading status visible until navigation opens. All 13 targeted browser cases failed before these fixes and passed afterward.

On WebKit, two real saves reached the database without crossing Playwright's request interception. The local HTTP proxy now drops the first upstream reply and checks each subsequent POST against the original body. The report retains the response status, attempt count and equality result. The proxy test also detects a changed retry and verifies isolation between cases. Some session checks fired during the browser's online event before the runner labeled the new phase. Every reconnect now verifies isolation first and starts the recovery timer before reopening the connection.

A fresh WebKit context on Windows sometimes tried to use a socket cut during the previous test. A standalone local page reproduced 27 failures in 28 iterations before a request reached the proxy. Starting WebKit separately for each case gave 28 clean iterations. Restart and reconnect steps within a case still use the same device state.

A restricted browser could block the workspace if it exposed BroadcastChannel but rejected its use. A tab without that channel now reads the shared journal on focus. Failure to notify other tabs after a successful local commit leaves the save intact. The disconnected sign-in test also checks that the connection warning clears after recovery and an HTTP refusal waits for an explicit retry.

The Windows shutdown test failed in the pre-push check when an interrupted origin socket emitted ECONNRESET before close. A standalone loop reproduced that order three times in 400 runs. The test now waits for close even after that expected reset, rejects other errors and requires both sockets to be destroyed. All 1,500 follow-up cycles passed, including four resets.

A supplemental WebKit run passed all 57 original failures but took 1,027 ms for the one-second language and theme interaction. A startup trace showed that the entire workspace waited on the unrelated QR camera decoder. Blocking that file broke ordinary attendance in all six English and Arabic viewport cases. Prepared app entries now start loading workspace code alongside React. The handheld scanner loads on selection with an inline fallback. All six download tests and fourteen related camera and pairing cases passed. The installed worker continues to precache the scanner.

All 147 checks passed on the same app image in each of six runs. Both the archived and current runners passed in Chromium on phone and desktop. The current runner also passed on Firefox desktop and WebKit phone. Windows WebKit resumed after 38 cases when a process stalled on shutdown. The combined report contained exactly the same 147 distinct IDs. All 27 durable saves and both lost replies passed on every run. The release suite passed 861 sitewide and 337 disconnected browser cases. Six socket-loss profiles and 60 further phone restarts passed in English and Arabic.

The Docker smoke audit found a test depending on the hidden phone copy of a desktop name. The saved student appeared in the correct row, with the first and last names in separate cells. The audit now checks both exact values in the same row before using Open student. The original lookup timed out twice. The revised audit passed through save, reopen, edit and the remaining journeys on the same image.

The full benchmark caught a correction reappearing on older history pages after the server saved it. The same slow-network journey failed again on an isolated large database. Paged history now keeps every server row and adds local records only to the matching newest page. A saved target shows as undone even before a fresh server read. The new restart test failed on all six English and Arabic desktop, phone and landscape profiles before the fix. All six passed after it, as did the slow-network administrator journey.

Firefox exposed occasional delays reopening the student portal, searching the register and downloading an attendance chart on a large notebook. Student history now mounts its first rows while the rest render. Filtering always uses the entire history. The register skips controls hidden at the current screen width. The compact attendance reader validates every mark and receipt minute, including the integer bounds. The projection skips complete sessions only when the student's dates came from the same course-wide set.

Course summaries keep their counts and charts through connection status updates. The chart measures its plot before mounting the date bars. A 120-day fixture exposed clipped dates and a download action below the preview on all six language and screen combinations. The download now appears above the image, and a blocked share sheet leaves it available. The tests select a middle date by keyboard, reopen it offline and verify the PNG. The student test filters 240 saved days down to the oldest, reloads and restores the list.

Hosted browser tests caught the compact roster spreading its course field over the next row. The roster now keeps the cells matching its column headers and mounts only the controls used at that width. The attendance action cell alone spans a row. A separate hosted run passed 146 of 147 checks, including all 57 original failures. The remaining case stopped in online setup when the language selector intercepted the first Sign in click. In 96 fresh Chromium phone sessions the click reached the form every time. New English and Arabic tests also tap the button immediately, correct a rejected password, disconnect and check that another tap preserves the fields without submitting. The targeted checks passed on desktop, phone and Android landscape.

A WebKit run under severe memory pressure lost the public app cache between closing the last tab and opening a new one. The worker remained installed. A separate probe counted 56 entries before closing and none afterwards. Deliberately clearing just Cache Storage reproduced a cold-start failure with the local notebook and a queued mark intact. All 12 English and Arabic cases failed across desktop and touch profiles in Chromium, Firefox and WebKit.

The service worker now keeps an independent, single-build copy of the public manifest files in IndexedDB and reads installed files first when the browser reports an outage. A normal online refresh still checks for a newer deployment. All 12 cases passed with the server unreachable, followed by one confirmed upload each. The 40 PWA browser checks also passed. They verify the public file list, replacement of old copies, operation without the optional store, two successive updates, protected URLs, the current language and the saved mark. The full offline suite still uses the original action and delivery deadlines.

## 2026-12-20 Asia/Damascus - Sharpen homepage lanterns

- Increased frame and flame contrast on the Dawn honor roll and rendered GIFs from the shared SVG at 1170px wide. Tall posters retain 780px when the larger canvas would exceed six megapixels to limit memory use.
- Verified decoded GIF dimensions, lit counts, looping and stationary names with desktop and mobile Chromium, including a 40-student poster. Reviewed English and Arabic Android landscape emulation. Physical phone memory use remains unmeasured.

## 2026-12-20 Asia/Damascus - Reduce web memory after notebook reads

The register kept copies of identifiers and dates for each mark in two collections, then copied its output through generic JSON values. Session and summary reads now share a sparse table of row indices by date. The response encoder writes typed summaries directly. The Debian web image limits allocator arenas and returns free pages off the request path. The web pool reuses recently returned connections and retires unused ones after two minutes. Active transactions and workspace notifications keep their connections.

Compared the root Docker images against `afff926` using [paired notebook reads](../scripts/performance/README.md#notebook-memory) on 480 synthetic students and 121,529 events. All 240 response comparisons matched. Median web RSS after 20 seconds idle fell from 124.4 to 14.7 MiB with eight CPUs (88.2%) and 46.6 to 13.4 MiB with one (71.4%) across five fresh pairs per quota. Peak RSS estimates including password verification fell 67% and 35% respectively. In three lighter pairs with 600 synthetic students, eight days and 11,034 events, one concurrent burst and 35 seconds idle, RSS fell from 26.6 to 13.6 MiB (48.9%). These are local measurements. Production traffic, the separate PostgreSQL and Telegram services and QR export affect Railway usage.

With periodic health reads the updated pool settled at one idle backend instead of five. With no requests it drained to zero, kept the separate listener and reopened on the next health check. Formatting, Clippy, 117 Rust web tests, one shared test, `bun run verify` and all 12 smoke benchmark stages passed locally. No migration, password change or PWA update is required.

## 2026-12-20 Asia/Damascus - Restore the paired runtime control

The small-fixture comparison failed even against two copies of the original web image. Newly closed courses have independent PostgreSQL transaction IDs and invitations now return single-use codes. The check validates both fields before comparing the stable course and recipient data. Both the original-image control and the web memory candidate matched all 24 HTTP results and the OAuth/MCP journey. No real invitations were sent.

## 2026-12-20 Asia/Damascus - Download animated Dawn lanterns

The administrator download still drew the old tower and doors. Each poster now uses its own lantern SVG and colors to create a six-second looping GIF with the selected score, arrival-ordered names, message and dates. The browser encodes the poster locally. The page can stay paused throughout.

The first visual check caught a double-sized arc covering names. After correcting the scale, all 12 focused desktop, phone and Android landscape checks passed. The browser decoded the downloads, counted lit lanterns on one and two arches, checked the loop and compared the names and footer across frames. Inspection of synthetic Arabic and English downloads confirmed the dim lanterns flash independently. Before merging the latest main, `bun run verify:release` passed with 361 unit, 786 browser and 269 offline checks. The local run skipped 20 unit and 15 browser cases that need separate environments. Physical phone and production checks remain separate.

## 2026-12-20 Asia/Damascus - Retrospective tooling, linting, and agent-steering improvements

Applied the coding-session retrospective across CI, local tooling, steering docs, and verification scripts:

- Added `cargo +1.93 fmt --check` and `cargo +1.93 clippy --locked --all-targets -- -D warnings` across all four Rust crates in `.github/workflows/ci.yml`, wired `rustfmt --edition 2024` into `.lintstagedrc.json`, added Cargo to `.github/dependabot.yml`, and resolved all existing formatting and Clippy findings.
- Enabled `jsx-a11y` in `.oxlintrc.json` (tuning out noisy stylistic rules) and fixed the `role="switch"` `aria-checked` and `role="menu"` focusability diagnostics in `src/Courses.tsx` and `src/SiteAssistantHistory.tsx`.
- Shared the checksum-verified Gitleaks 8.30.1 cache across worktrees via `%LOCALAPPDATA%/ashbal-tools/gitleaks/8.30.1/` (or `$XDG_CACHE_HOME`) in `scripts/security.ts` and `scripts/setup-security.ts`.
- Split review-time judgement standards into `CODING_STANDARDS.md`, refreshed `AGENTS.md` with complete subsystem pointers and accurate schema/Windows-Docker-Cargo rules, removed the retired Neon MCP entry from `.codex/config.toml`, fixed `.github/copilot-instructions.md`, and split the 77 KB `docs/user-journey-sitemap.md` into an index plus five domain files under `docs/journeys/`.
- Added `scripts/verify-live.ts` (`bun run verify:live`), unit coverage in `tests/verify-live.test.ts`, and `bun run assistant:telemetry` in `package.json`.

The follow-up review added RustSec checks on all three lockfiles, explicit shared-crate Clippy coverage and dependency updates for five advisories. The audit still warns that `chrono` is unmaintained. A local Oxlint rule covers Lucide-only buttons and standalone fields. The 44-entry journey index now links to domain-specific proof tables.

The 26 focused browser cases passed across desktop, portrait and landscape in English and Arabic. Verified the telemetry preflight and the new live check against the previous production revision `f88a29f`, including service-worker build agreement and anonymous Chromium sign-in. A new PowerShell session selects the user installation of Bun 1.4.5 ahead of the system Chocolatey shim.

## 2026-12-20 Asia/Damascus - Parallel offline verification

Split the production offline catalogue across isolated databases with resumable reports. CI compares every failed step against 57 known gaps confirmed in two complete historical reports. The full Docker profile keeps database-backed OAuth and workspace sync. The existing browser shards and release suite retain the general cases.

The first Linux audit exposed a profile check that depended on an earlier note write and an immediate account-button state read. The profile now checks the seeded note, session date and attendance history. The provisioning assertion waits for the disabled state within the original action budget. All six affected Chromium cases passed in isolation and six additional reconnection checks passed. The baseline and timing limits are unchanged.

The local three-worker run checked 147 cases and flagged three timing misses beyond the 57 known gaps. Roster search and chart download took 1,075–1,168 ms under load and 452–512 ms on one worker. After interrupting that focused run, the runner preserved the first result and all 156 recorded requests and completed the two remaining cases. The initial Firefox and WebKit probes missed their budgets on an older image. Both passed on the current build. All six desktop and touch checks passed with the synthetic HTTP server dropping sockets. The new matrix tests cover partitioning, stale or incomplete checkpoints and failure changes.

The second Linux audit cleared the four setup and account failures. Roster search missed the one-second limit twice while chart downloads ran in another browser. The runner now checks those six cases alone and shares the other 141 across the pool. Tests compare the serial and parallel case lists, indices and filtered selections. The local three-worker run finished in under seven minutes with 90 passes and the same 57 failed steps. No budget or baseline entry changed. The GitHub Actions summary shows the pass count and lists any changes, including fixes.

On `5e8e75b` the local release gate passed 364 unit, 786 regular browser and 269 offline browser tests. The Docker smoke and full profiles passed all 12 and 27 stages respectively. The full profile ran the database-backed OAuth and workspace sync cases once each in 2.9 and 21.5 seconds of Playwright time. The production catalogue and browser checks use disposable data and emulated devices.

All 11 checks passed on `1a58143`. Its local release gate passed 366 unit, 786 regular browser and 269 offline browser tests. After image and fixture setup, the Linux audit took 6 minutes 42 seconds and matched the local result on all 147 cases. The updated journey index links to the outage audit alongside the other verification limits. The combined workflow retains Rust advisory, formatting and lint checks.

The next Linux run exposed a language and theme timing miss and an account refresh that could re-enable account creation after disconnect. Deliberately releasing a successful account reply after disconnect reproduced the latter in five of six Docker trials and all six synthetic browser cases. A refresh now checks the current browser connection before restoring live controls. The six Docker trials passed with the late response delivered, and another six passed with the socket cut. English and Arabic checks passed on desktop, phone portrait and Android landscape, including re-enabling creation after reconnect.

Offline protocol 6 closes existing HTTP and WebSocket connections at disconnect. A separate regression test keeps the late-reply path covered. All 12 isolated cases passed, then three workers checked 45 cases each. The 147 results matched the same 57 known failures. Browser coverage now maps 354 cases, including both new late-reply checks. No production account or physical phone was used.

All 11 PR checks passed on `ffdaf01`. Local release verification passed 372 unit, 792 regular browser and 273 offline tests. The Docker smoke and full profiles passed all 12 and 27 stages. The [first push run on main](https://github.com/NasoohOlabi/Ashbal/actions/runs/50566785059/attempts/1) timed out after the isolated worker saved all 12 results. No parallel results were written. Railway deployed `afff926` with Wait for CI enabled after the cancellation. Live health, service worker, anonymous session, MCP metadata and sign-in passed. The published entry script and service worker matched the tested Docker image byte for byte. All six late-reply checks passed against the published assets with synthetic accounts on loopback.

The log showed the worker process remained alive but did not identify the resource. Holding a loopback listener open in the isolated worker reproduced the delay. The worker now reports outstanding resource types and exits with its existing status if it is still running two seconds after cleanup and report writes. In the same four-case Docker check, app cleanup started about three seconds after the report, down from 35 seconds with the test listener. All four cases passed both times.

The [rerun on main](https://github.com/NasoohOlabi/Ashbal/actions/runs/50566785059/attempts/2) passed. On `8529309`, a deliberately held listener and a separate leftover TCP socket both triggered the safeguard. All 147 cases completed and the gate still failed on two language and theme timing misses under load. A diagnostic run recorded one timing miss. All three focused cases passed. The uninstrumented full run and Linux CI matched all 57 known failed steps.

Two Docker smoke runs timed out waiting for the fourth roster after sign-in. A fast setup probe reproduced HTTP 429 on the fourth sign-in and HTTP 200 after respecting the server's ten-second inactivity window. This wait only applies to setup. The audit also saw a successful student POST followed by a missing course search field. It now checks that the editor closes before opening the next screen. All 23 focused audit steps passed.

## 2026-12-19 Asia/Damascus - Check navigation and account changes during recovery

The full Docker run caught an extra notebook read on the first trip from Messages to Students. The tap already starts the read, so the subscription now skips its scheduled first check when that read is underway. With the browser clock paused through the tap, all four original attempts repeated the request. Twelve repeats across Chromium, WebKit and Firefox passed with the fix.

Delaying the next page during a two-tab account change also caught a request with the previous account’s ID. The server still enforces the expected account. Both tabs now unmount the previous session before navigation begins. Twelve checks verified that boundary, and all 88 additional recovery, Points and messaging cases passed on WebKit and Firefox using a loopback fixture. These checks used synthetic accounts and emulated phones.

Two test setup issues affected three other Docker stages. The test runner now uses the disposable database’s loopback interface, preserving the Telegram test’s local-only guard. The summary check matches both the student and their assigned group before comparing all four totals. The affected integration test and the large notebook’s throttled and offline summary checks passed independently. The same workloads and timing limits apply.

The targeted browser run passed all 194 cases with zero skips or flaky results across desktop, phone portrait and Android landscape. `bun run verify` passed.

## 2026-12-19 Asia/Damascus - Keep the workspace usable during an outage

Reproduced the installed Arabic app's full-page retry prompt with a failed first notebook response. Kept navigation available and restored saved records before the network responds. Large notebooks retain the last four views of each kind per access grant. A missing view offers saved sessions and pending work without showing invented attendance totals. Protected actions still check current access. Points now keeps pending entries through a stalled save and tab close.

The first broad browser run exposed two regressions in handling late replies after disconnect and account switching. Limited cancellation to superseded page requests and passed all 22 rechecks across desktop, portrait and landscape. The large synthetic notebook also exposed a redundant local read on network failure. Added a regression test for sharing that read.

WebKit exposed a tap that closed the profile menu before switching accounts after keyboard navigation. The menu now handles outside taps separately from loss of focus. All 28 extra WebKit and Firefox cases passed with the worker disabled. The new installed-app check passed 15 times with the worker enabled across five browser and viewport combinations. It closes the tab twice while the server drops connections and verifies one attendance upload and one stored event after reconnect.

The large production-image fixture exposed a lost summary when the user navigated immediately after opening the 112,391-mark register. Split the saved pages into individual IndexedDB entries and committed each focused page before displaying it. Repeated the test with Data Saver, a failed first read and real socket drops on desktop and emulated phones. Six teacher, administrator and student runs passed across Chromium, Firefox and WebKit. Each staff run confirmed one upload in an independent browser.

Added recovery for interrupted homepage and station downloads, kept an edited sign-in form mounted during session checks, and tested a connection reset during Points delivery. The offline benchmark now checks real course links, PNG file contents, tally readiness and retrying the original sign-in. Its first complete v4 run after the sign-in fix passed 90 of 147 checks. The remaining 57 checks attempt 20 server-dependent workflows, including administration, corrections, separate memorization pages, workbook generation and account updates. These remain gaps in offline operation.

After integrating the chat update, all 114 focused cases, 44 WebKit and Firefox comparisons, 15 installed-app repeats and six production-image outage runs passed. `bun run verify:release` passed with 358 unit tests, 780 regular and 267 offline browser checks, 349 audited scenarios and clean security checks. The default local runs skipped 20 unit and 15 browser cases for separate integration environments or other viewports. Browser runs used synthetic data and emulated phones. Physical installation, cameras and live provider sign-in were outside these checks.

The Docker smoke audit caught a 401 from the optional usage counters after saving course pages. The counters now use the same account header as the save and are discarded when offline. Both counter regressions failed before the fix and passed afterward. All 23 authenticated audit steps passed on rerun, including the counter request returning 200 and the saved pages reopening. The large fixture also passed all three page entry checks with the browser offline, the network stalled and the device reconnecting.

A separate outage sweep of the production build covered 42 staff destinations during failed reads and offline restarts. All 252 visits kept navigation and page content visible. Closing WebKit immediately after the first attendance button became enabled exposed an unfinished full notebook write on three of three attempts. Complete notebooks now wait for the local write alongside the pending changes read, just like focused pages. The same three immediate restarts passed. Chromium, Firefox and WebKit also recovered without an online notification or a manual retry and each uploaded one mark after twelve seconds of dropped connections.

After integrating the latest assistant changes, all 126 focused browser checks passed. The route sweep passed all 252 visits again. A repeated Firefox test passed its app checks but timed out closing the local test server. The fixture now closes its remaining client connections at teardown. All 25 immediate-close runs passed across WebKit, Firefox, desktop Chromium and both Android orientations. A separate test held the IndexedDB write open and passed 20 times.

The large notebook audit recorded 81 outcomes before Docker stopped. Running the other 66 against a fresh copy of the same synthetic database exposed three more misses on the one-second target. Decoding and validating 120,729 stored events occupied the main thread for about 580 ms. Validation now runs after the transaction closes, yields between batches and rejects the whole notebook if even the last event is invalid. All four settings checks passed on the next build and all 15 expanded checks passed across offline, stalled and reconnecting conditions, including roster search, summaries and Points. These are local browser measurements.

The expanded installed-app checks needed a local HTTP fixture because WebKit bypassed browser routing after reload. Firefox's offline emulation rejected navigation before the worker could answer, so the fixture dropped connections and signalled the device state. Both browsers passed 37 cases each, including the final mark of a large notebook with timers stopped. Tests for a held read now wait for the fixture to receive it. A separate WebKit control reproduced network diagnostics on fully handled requests during navigation. The startup checks watch uncaught exceptions and rejected promises directly on WebKit and detected all four deliberately introduced failures across two documents.

On another Firefox run the recovery button disappeared between locating it and clicking it. The fixture had already restored the server, allowing an automatic refresh to finish first. Holding the successful reply until after the tap kept automatic recovery intact. All 25 immediate-close checks passed on the next run, including five Firefox repetitions.

## 2026-12-19 19:50 Asia/Damascus - Conversational AI agent harness, tool contracts, and inline HTML widgets

Replaced the deterministic regex/cue planner (`ashbal_agent_v2`) with a direct conversational OpenAI Responses agent loop (`ashbal_agent_v3`) when inference is configured, retaining built-in lookups only for `ASHBAL_AGENT_PROVIDER=none` and outage fallback. Enabled multi-turn conversation history, parallel read tool calls, self-correcting tool validation, and on-the-fly inline HTML/CSS/SVG widgets via `render_html` (and fenced HTML extraction). Upgraded `find_students` (optional query + enrolled courses per student), `get_student_details` (effective attendance including inferred absences, per-course and overall summaries, newest-first sorting, optional `from`/`to` filters), and `get_course_attendance_view` (optional `date` defaulting to Damascus today). Added a sandboxed iframe host (`GET /api/assistant/widget`, opaque `sandbox="allow-scripts"`, per-request nonced CSP, DOM sanitizer, theme variable sync, auto-height, and expand modal) with `frame-src 'self'` on the parent page. Updated telemetry collector (`ashbal_agent_v3`), sitemap, offline coverage map, and docs. Verified `bun run verify`, quality CLI tests, security scans, desktop/mobile/landscape assistant Playwright checks, and Docker Rust suites; live OpenAI inference and Telegram delivery remain unverified locally.

## 2026-12-19 Asia/Damascus - Assistant and private chats

Adapted the requested Setlist Coach layout to Ashbal’s site assistant and private messages. Outgoing messages use olive in light mode and gold in dark mode. Replies use raised surfaces, with full width for attendance tables. The shared composer tab shows when the assistant is thinking, a private message is sending or delivery needs a retry. The round send arrow and bubble corners mirror in Arabic. Private message retries retain the original draft and identifier. Server behavior is unchanged.

All 50 focused browser checks passed on desktop, phone portrait and Android landscape. Verified Send above a simulated keyboard and inspected bilingual screenshots. The Docker suite passed 113 Rust web tests against disposable PostgreSQL and 50 assistant tests. Chromium reported offline in a container with only loopback. On an isolated internal network, two signed-in browser checks passed with the production build. A synthetic teacher and student exchanged messages and reloaded the conversation. The assistant confirmed a change once and restored the conversation. Physical devices, live inference and production message delivery were not exercised.

## 2026-12-19 Asia/Damascus - Individual surahs and student memorization

Implemented the three requested views and quick recording with undo. The page ledger preserves earlier whole pages and separate credit for surahs sharing a page. Named surahs in Points and home entry now use the same boundaries. Explicit verse ranges remain separate. All 113 Rust tests passed on disposable PostgreSQL and 14 focused browser cases passed in English and Arabic across desktop, portrait and landscape. The first run exposed an ambiguous history assertion, now scoped to the history table. Unit checks cover all pages and surahs. The core gate passed 349 tests with 20 skips. Release verification passed 702 browser cases with 10 skips before the offline audit flagged the new case names. Mapped both cases to the connection requirement and resumed the remaining gates. Offline Chromium passed 201 cases with five skips. No live student records were modified. Physical devices and signed-in production writes remain unverified.

## 2026-12-19 Asia/Damascus - Compact profile menu

The owner selected the third profile menu design. Show the identity once, open saved accounts through Switch, keep theme and language on one row and leave administrator Settings in the main navigation. Repository verification passed with 347 tests and 20 skipped. Verified 32 synthetic English and Arabic browser cases across desktop, portrait and landscape, plus six offline cases. Physical devices and live account switching remain unverified.

PR #231 exposed an outdated cross-tab messaging test on desktop and mobile. Reproduced its timeout, opened Switch before choosing the second account and verified that the previous account’s delayed answer stays private. All six focused browser checks passed.

The full release check passed on 7a501d2 with 698 browser tests, 201 offline tests and clean security scans. Integrated main through PR #232, preserving both work log entries.

## 2026-12-19 Asia/Damascus - Optional verses in Surah mode

Added single verses and inclusive ranges to Points entry, offline delivery and saved records. Explicit verses earn no page credit. Six synthetic English and Arabic browser cases passed across desktop, portrait and landscape. Live persistence remains unverified.

## 2026-12-19 13:57 Asia/Damascus - MCP course enrollment

The owner requested changing automatic enrollment through MCP. Advertise the existing optional enrollment field in the Rust tool catalog and include the mode and available revision in course lists. Keep the existing administrator write permissions. Added a synthetic MCP round trip for automatic and manual modes. Production readback via the existing course workflow confirmed the selected mode. Local verification passed 347 tests, lint, build and the artifact boundary check. An in-memory MCP client confirmed both modes, omission, invalid types and teacher restrictions. CI covers the Rust and PostgreSQL integration test.

## 2026-12-19 13:04 Asia/Damascus - Offline Points (PR #227)

The owner requested offline access and testing for Points. Cache opened lists, form options and course tallies per staff grant. Queue entries locally and replay the original requests on reconnect. Keep the work log reset from #226. After integrating page entry tracking, 347 unit tests and 18 focused bilingual browser checks passed. Live delivery remains unverified.

## 2026-12-19 13:14 Asia/Damascus - Points search integration

Resolve the PR #227 conflict with #224 by passing attendance ranking data and offline state together. Six bilingual offline checks and two ambiguous-name ranking checks passed in synthetic Chromium. The coverage audit mapped 313 cases. Live accounts remain unverified.

## 2026-12-19 13:32 Asia/Damascus - Points keyboard integration

Resolve the PR #227 sitemap conflict with #223 while preserving offline recovery and keyboard coverage. Six bilingual offline checks and two instructor picker checks passed in synthetic Chromium. Physical keyboards and live delivery remain unverified.

## 2026-12-19 14:23 Asia/Damascus - Workspace request errors

Replace the persistent loaded notebook alert with a four-second toast on request. Keep blocking screens, drafts and saving safeguards. Local verify and typecheck passed. Synthetic desktop and mobile checks cover dismissal, bilingual rotation and invalid snapshot protection. Live incident cause and physical devices remain unverified.

## 2026-12-19 14:29 Asia/Damascus - PR #230 browser checks

Map both localized toast tests to the existing malformed-response offline coverage. The audit now passes for 315 cases. Its earlier failure skipped the preview build before the offline shard. CI must confirm the full shard.

## 2026-12-19 14:42 Asia/Damascus - PR #230 recovery warnings

Limit the four-second toast to the generic request failure. Preserve actionable save alerts and identify the follow-up dialog by its profile action. All 14 focused browser cases and both offline follow-up cases passed locally with synthetic data.

## 2026-12-29 19:37 Asia/Damascus - Admin Fast mode

Administrators requested Fast mode for assistant replies. Added an English and Arabic switch with a cost notice, a default-off setting in migration 065 and priority processing for site and Telegram turns. All 14 focused browser cases passed with synthetic accounts. Rehearsed the migration on disposable PostgreSQL. No paid inference or real Telegram messages were used.

## 2026-12-30 06:12 Asia/Damascus - Strict TypeScript compiler flags (node & override)

The owner requested moving agent guardrails from markdown prose into compile-time strictness without altering application behavior. Enabled `noImplicitOverride` across `tsconfig.app.json` and `tsconfig.node.json`, plus `noFallthroughCasesInSwitch`, `noImplicitReturns`, and `exactOptionalPropertyTypes` on `tsconfig.node.json`, resolving surfaced non-UI optional-property and missing-return sites across `shared/`, `src/`, `functions/`, `telegram/`, `tests/`, and `e2e/`. Verified with `bun run verify`. Live provider and database-backed suites remain for CI.

## 2026-12-30 06:20 Asia/Damascus - Typed UI primitives and pilot migrations (PR 6)

Added branded `LocalizedText` helpers (`bilingual`, `localizedDynamic`, `useBilingual`) and strictly-typed `src/ui/` design system primitives (`IconButton`, `Button`, `DestinationCard`, `DestinationLink`, `NumericField`, `Dialog`) built on existing Ashbal classes and `@base-ui/react`. Migrated `WorkspaceBackButton` to wrap `IconButton` and replaced the sole remaining `<input type="number">` (birth year in `WorkspaceStudentDetails`) with `NumericField` (`type="text"`, `inputMode="numeric"`, `pattern="[0-9]*"`) plus localized `min`/`max` custom validity feedback (`isNumericValueInRange`). Scoped 800×360 landscape trailing clearance strictly to `.workspace .teacher-student-form` inside `WorkspaceStudentDetails` (reverting global `.workspace-main` and `.copy-view-link` overrides) so the floating Copy link clears all student-form controls without affecting Dashboard, Teacher Home, Notebook, or WhatsApp. Verified `bun run verify` (537 unit tests passed including 10 tests and 6 `@ts-expect-error` checks in `tests/ui-primitives.test.tsx`, `oxlint` 0 warnings/0 errors, `tsc -b`, `vite build`, `check:artifact`), Playwright `e2e/offline-attendance.spec.ts` (1/1), `e2e/mobile-landscape.spec.ts` (8/8 EN/AR), and `e2e/whatsapp.spec.ts` (2/2 EN/AR). Physical devices and live provider traffic were not exercised locally.

- UI placement — Reused the existing workspace header back button and teacher student edit form birth-year input without adding destinations; scoped 800×360 landscape trailing clearance strictly to `.workspace .teacher-student-form` so the floating Copy link clears all student-form controls without affecting other workspace screens.
- UI evidence — EN/AR desktop, portrait, 800×360 before/after screenshots under `.artifacts/verification/typed-ui-primitives-v2/` (16 PNGs including scrolled landscape form views), plus `tests/ui-primitives.test.tsx`, `e2e/offline-attendance.spec.ts`, `e2e/mobile-landscape.spec.ts` (8/8), and `e2e/whatsapp.spec.ts` (2/2).
- UI approved — All eight English and Arabic screenshot pairs show no unintended regressions, with identical desktop and portrait views and landscape clearance correctly scoped to `.workspace .teacher-student-form`.
