# Ashbal user journey sitemap

This snapshot preserves existing journey IDs and links. Search [individual journey notes](journeys/) for subsequent changes. Each PR owns its own note.

J10 includes [guardian invitations and sibling attendance](journeys/public-and-access.md#guardian-access). The ordinary student portal stays separate.

For J10, pair the [whole-row navigation check](journeys/public-and-access.md) with the [Oxlint tests](../tests/oxlint-ashbal.test.ts) for generic destination buttons in English and Arabic.

J25 covers [expanding a course student to change groups and receipts](journeys/notebook-and-courses.md#course-roster). J10, J23, J28 and J30 cover [course selection and credit](journeys/notebook-and-courses.md). Check old aggregate links, offline Points saves, unavailable courses and the administrator’s general roster. Check [pending attendance retries after student deactivation](../.agents/skills/verify-halaqa/features/assigned.md). J45 covers [homework in the selected course](journeys/homework.md).

Verify [homepage, sign-in, launcher and notebook identity](journeys/public-and-access.md#site-identity) separately for each [deployed masjid](masjid-customization.md).

For English and Arabic layout changes, pair the [CSS direction check](journeys/public-and-access.md#css-direction-check) with the affected journey’s rendered checks.

For a Sanad Core upgrade, check [account changes during reads](journeys/public-and-access.md#account-changes-during-reads), [queued edits from an earlier build and recovery after a failed save](journeys/notebook-and-courses.md#offline-saves-and-recovery) and [private inbox delivery](journeys/messages-and-assistant.md#direct-message-notifications). The [upgrade and rollback notes](sync-design.md#upgrade-and-rollback) list the storage formats these checks protect.

Check [offline attendance and profile edits across courses](../.agents/skills/verify-halaqa/features/access.md). Run [saved-account and offline upload checks](journeys/public-and-access.md#browser-origin-checks) on Chromium, WebKit and Firefox. Confirm the application origin reaches the server and the page URL stays private. Exercise the [two-tab access check](journeys/public-and-access.md#account-changes-during-reads) with a late first-grant notice during sign-in and during a [direct message retry](journeys/messages-and-assistant.md#messages-and-assistant-checks).

Online administrators use Phone connection, Community groups, Compare membership and Group invitations under Settings → WhatsApp or open Courses → Students → WhatsApp to [link by phone code or QR, recover interrupted status checks, compare membership, find enrolled and unenrolled students with attendance search, assign unknown numbers, enroll students, choose course groups, create shared Google contacts and copy invitations](journeys/notebook-and-courses.md#whatsapp-community). Cached rosters hide this control. Outside-roster numbers are grouped for reading. Tap a number to call or use the adjacent copy icon to copy it without spaces.

J41 covers responsive Community comparison in both languages. Staff open [Messages → WhatsApp](journeys/messages-and-assistant.md#whatsapp-in-messages) from Messages, the dashboard or a [student profile on desktop or phone](../e2e/table-pages.spec.ts) to check a family contact, act on recorded absences and keep follow-up outcomes. Administrators can switch courses within Community, review the Community in [either site palette and theme](../e2e/whatsapp.spec.ts) and assign numbers while online, prepare announcements and schedule approved templates when an organization sender is available.

The 44 journeys below group related actions by entry point and observable outcome. Keep the IDs stable when a route, label or test moves. The deployed surface comes from [the Rust web router](../rust-sync/src/main.rs), [the browser entry point](../src/Entry.tsx), and [workspace query state](../src/queryState.ts). See the [scenario specification](specification.md) for role workflows, recovery scenarios and prioritized product gaps.

Detailed PWA-update notes, per-journey verification criteria, and coverage limits live by domain:

- [Account API validation, guardian attendance and Rust route coverage](journeys/verification-limits.md#account-api-contracts)
- [Student points layout, switching courses in Homework and returning to Attendance, homework enrollment, incremental drafts, evening reminders, refresh, student overview shortcuts and week strip, kindness slider, pending and reviewed homework in Points, and administrator drafting and publishing from the Points + button or Manage assignments, card previews, published wording edits, pausing and archived homework (J45–J47)](journeys/homework.md)
- [Public, access, and student attendance overview including empty courses (J01–J10)](journeys/public-and-access.md)
- [Notebook, courses, memorization, and points (J09–J30)](journeys/notebook-and-courses.md)
- [QR stations, OAuth, MCP, and Telegram (J31–J40)](journeys/qr-and-clients.md)
- [Messages and assistant (J41–J44, including duplicate enrollment consolidation, bilingual confirmations, student profile recovery, independent decision and report ratings, collector throttling)](journeys/messages-and-assistant.md)
- [Read activity updates, dismiss the popup and review individual homework answers, preview points and undo a decision (J46)](journeys/homework.md#j46--review-reports)
- [Verification notes, visual review, PostgreSQL test selection and coverage limits](journeys/verification-limits.md) · [147 required outage checks across four CI shards, including six isolated workflows](../scripts/performance/README.md#offline-user-journeys) · [Offline permissions and updates](pwa.md#offline-and-updates)
- [Docker staff navigation checks](../scripts/performance/README.md#staff-tab-switching) · [J17–J18 desktop search, separate name columns and saved student fields](../scripts/performance/README.md#browser-audit-and-fixture-maintenance)
- [Halaqa verification feature map](../.agents/skills/verify-halaqa/features/README.md)

## Route index

| Entry                                | Destinations                                                                                                                                                                                                                                                        |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                                  | Public home, course outline, Dawn journey, Dawn honor roll and Go to app. An invitation fragment opens first sign-in.                                                                                                                                               |
| `/?page=app`                         | Sign-in or the current user's role view. Students get My attendance, My homework, My points, Messages and Profile. Course availability controls homework, points and memorization. Staff default to the notebook with `tab=dashboard\|attendance\|roster\|summary`. |
| App `view`                           | `student`, `add-student`, `add-attendance-student`, `edit-student`, `profile`, `history`, `changes`, `qr-scanner`, `memorization`, `record-pages` and `points`. Points distinguishes pages, manual points and Awqaf.                                                |
| App `view=settings`                  | `settingsSection=accounts\|teachers\|students\|student-trash\|qr-cards`. `view=administration` also opens Settings. Courses, diagnostics, and the invitation viewer use `view=courses`, `view=telegram` and `view=invitation-message`.                              |
| App `view=courses`                   | Course list, create/edit, students and membership, groups and assignments, points/grades, history and memorization. A selected course carries through notebook views.                                                                                               |
| `/attendance-station`                | Pair, start camera, capture and recover queued scans. Staff review lives in the app's QR view.                                                                                                                                                                      |
| `/mcp/login`, `/mcp/consent`, `/mcp` | Browser account and consent screens, then scoped MCP calls. Desktop OAuth and Telegram open their own authorized handoffs.                                                                                                                                          |

## Public, access and student

[Outcomes and verification](journeys/public-and-access.md) include [Dawn attendance checks](../rust-sync/src/public_attendance.rs) for J02–J03 and [paired invitation checks](../scripts/performance/pair.mjs) for J06.

- **J01** `/` → saved appearance before first paint, course introduction, outline, callouts and Go to app
- **J02** `/` → Dawn attendance journey
- **J03** `/` → Dawn honor roll, high-resolution animated GIF downloads and administrator journey tools
- **J04** `/?page=app` → [mobile sign-in layout, first tap, reconnect and local recovery](journeys/public-and-access.md), session restore and sign-out
- **J05** Profile → Switch → saved accounts
- **J06** Settings → Students or Teachers → Account access and [offline safeguards](journeys/verification-limits.md)
- **J07** Recipient invite link → first sign-in and profile completion
- **J08** Profile menu → Profile settings
- **J09** Profile menu/public controls → language, theme, [first install, cache recovery and updates](journeys/public-and-access.md#first-install-and-updates)
- **J10** Student app → [Attendance, forward and backward memorization suggestions, full My points row opening the shared total above four detail tabs in light and dark mode, plus filtering saved history after a restart](journeys/public-and-access.md)

## Teacher and staff notebook

[Outcomes and verification](journeys/notebook-and-courses.md) cover [offline saves and recovery](journeys/notebook-and-courses.md#offline-saves-and-recovery) and [large notebook response and memory checks](../scripts/performance/README.md#notebook-memory) for J12, J14 and J17. [J14 PDF checks](journeys/verification-limits.md) cover filtered and full Dawn ranking exports. [Large list checks](../e2e/roster-search.spec.ts) cover offline search and return to the same student in both languages and all three screen sizes. Loading more rows, searching, reading a saved session, opening a profile and Back keep the current PWA build.

- **J11** App → Dashboard → open a date and review [absence follow-up names](../e2e/student-names.spec.ts)
- **J12** App → Attendance → date, search, group, filters, [absence reminders for the last two days and other missed sessions](journeys/notebook-and-courses.md), and [revalidation after course or tab changes](../tests/focused-read-cache.test.ts)
- **J13** Attendance or student quick actions → mark/clear, including [updates to individual rows](../tests/attendance-rows.test.mjs)
- **J14** Attendance → Course summary, daily attendance counts, [Dawn PDF ranking and tiebreakers](courses.md), and [offline chart downloads](../e2e/summary.spec.ts)
- **J15** Students → student/general or course profile → attendance history → edit a selected day
- **J16** Student → Student notes → Add note
- **J17** Assigned Students → [cached course recovery on older roster links](journeys/notebook-and-courses.md#offline-saves-and-recovery), My, All, inactive and [grouped roster search and keyboard navigation](../e2e/grouped-roster.spec.ts), [compact rows, status and student profile actions](journeys/notebook-and-courses.md)
- **J18** Settings/course → History → details, [correction target checks](../rust-sync/src/ledger_writes/lock_tests.rs) and [100-row history pages online and offline](journeys/notebook-and-courses.md#offline-saves-and-recovery)
- **J19** App → My changes and reconnect, including retries of previously saved edits, [local saves on large notebooks and mixed attendance replies](journeys/notebook-and-courses.md#offline-saves-and-recovery)
- **J20** Open workspace across devices → live delivery and access changes

## Administration, courses and points

[Outcomes and verification](journeys/notebook-and-courses.md)

- **J21** Settings → Students or Teachers → Edit → Account access
- **J22** Settings → Teachers and Students register, including [primary phone selection and offline recovery](journeys/primary-student-phone.md), offline editing and [bilingual sorting](../e2e/roster-search.spec.ts)
- **J23** Settings → Courses, app course switcher and per-course default icons
- **J24** Course → Membership or Add student
- **J25** Course → Groups and Materials
- **J26** Course list → close/reopen, connected administrator tools → grades and readiness
- **J27** Course → Reports/contacts and roster export, including offline workbooks
- **J28** App → Points → Pages → Add pages, including [large downloads on slow connections](journeys/notebook-and-courses.md#administration-courses-and-points-checks)
- **J29** Student or course → Memorization, including transient save feedback, Undo and course credit after corrections
- **J30** App → Points → Manual and Awqaf (including bilingual empty fields), course → Points

## QR and connected clients

[Outcomes and verification](journeys/qr-and-clients.md)

- **J31** Student profile → QR card, Settings → Manage QR Codes → [print unprinted cards and replacements, then confirm the batch](qr-attendance.md#print-a-batch)
- **J32** Attendance → QR → handheld scan or [return to the session after an interrupted download](journeys/qr-and-clients.md)
- **J33** Attendance → QR → Attendance stations → `/attendance-station` · [session course and date checks](journeys/qr-and-clients.md)
- **J34** Mounted station → [discover nearby staff and capture over slow, interrupted or offline Internet](journeys/qr-and-clients.md#station-discovery) · [diagnose setup delays and scan sharing](local-network.md#where-did-the-time-go)
- **J35** Station → Auto-approve scans, Review attendance and Activity
- **J36** MCP client → bilingual sign-in and browser consent → `/mcp`
- **J37** MCP client → authorized course and account tools
- **J38** Desktop attendance app → OAuth, course sync and fingerprint import
- **J39** Telegram Mini App or bot → sign-in/link, menu workflows, assistant and feedback
- **J40** Settings → Telegram conversations and diagnostics

## Messages and assistant

[J41 deployment checks](journeys/messages-and-assistant.md) cover staff section switches with an uninterrupted connection in both languages and all three screen sizes.

Assistant quality includes estimated spend, cache coverage and expandable daily usage.

[Outcomes and verification](journeys/messages-and-assistant.md)

- **J41** [Direct conversation history, Enter to send, and timestamps on selection](journeys/messages-and-assistant.md#messages-and-assistant-checks), [device notifications and reconnect](journeys/messages-and-assistant.md#direct-message-notifications), and [WhatsApp course switching and offline recovery](journeys/messages-and-assistant.md#whatsapp-in-messages)
- **J42** Site assistant chat layout, borderless inline reports, authorized student lookups, name corrections, Awqaf marks and duplicate student approvals
- **J43** Answer ratings, quality, model settings and Fast mode
- **J44** Shared assistant on the web and Telegram, including shared dates for Awqaf marks
