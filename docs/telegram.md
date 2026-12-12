# Al-Bouti Mosque Youth Course on Telegram

Open [@alboutibot](https://t.me/alboutibot) in a private chat and tap **Start**. The previous bot has a separate chat and users sign in again with this bot.

To use the website inside Telegram, choose **Open App** on the bot profile or open the [Mini App link](https://t.me/alboutibot?startapp). In the Telegram app on your phone or desktop, choose **Sign in with Telegram** on Ashbal’s sign-in screen and confirm the request to share your number. If it matches the verified sign-in phone on your eligible Ashbal web account, you’ll enter the notebook or your student view. If you received a one-time web invitation, use its link to sign in and create a password in Profile settings before signing into the Mini App. Students can use **My attendance** in chat before setting a password.

The private chat asks for your phone number. Enter it, then tap **Share my phone** to confirm it with Telegram. Syrian mobile numbers can use `09` or `+9639`. Send `/sharephone` to open the sharing button directly. Open the bot keyboard beside the message field if the button is hidden. The bot checks the sign-in number of an active account. Students open **My attendance** and teachers open the Teacher menu. Ask staff to check your primary WhatsApp number (student) or phone (teacher) if the number is missing or shared. After a phone change or a previous roster-only login, send `/sharephone` again.

Administrators use `/linkaccount` to connect their account. The bot shows this command at the sign-in prompt and when phone sign-in fails. Teachers and Students can also use it. Tap **Link account** to open Ashbal in your browser, sign in and approve the connection. On the confirmation page, choose **Copy code**, then **Open Telegram**. Paste the eight digits into the same private chat and send them within five minutes. Returning to the bot or changing its language keeps the pending link. To discard it, use `/cancel`.

Choose a task from the buttons under the message. Type a reply when a screen asks for a name, date, grade or note. The bot follows Telegram's language on first use. The language button switches between Arabic and English. Use the Telegram menu to reopen the notebook, cancel an action or disconnect.

| From the menu       | What you can do                                                                                                                                                                                                                    |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Students            | Search the roster, view or edit a profile, add a tagged note, review history and correct an entry. Administrators can add students.                                                                                                |
| Take attendance     | Type a student name and tap a match to mark Present for the selected course. Tap Absent, Excused or Clear to change the record, or type the next name.                                                                             |
| Record memorization | Teachers choose an assigned student, enter a page or range, review the estimate, and confirm course credit.                                                                                                                        |
| Attendance summary  | View course totals, six-session follow-up and anonymous attendance charts. Student accounts open their own attendance directly.                                                                                                    |
| Courses             | Browse courses and memberships. Administrators can create, rename, close or reopen courses, set thresholds, enroll students, assign course teachers, record grades and decisions, track handbooks and download five Excel reports. |
| Accounts            | Administrators can search accounts, review access and invite someone after confirming their number. The invitation button opens the private one-time message on Ashbal.                                                            |
| My account          | View or change your display name. The profile button opens the website for photos, phone and password changes. Account access changes and password resets also open Ashbal.                                                        |

Teacher phone sign-in uses the same classroom tools and assignment permissions as [browser linking](mcp.md). Password changes open Ashbal in the browser. Student phone sign-in opens the student's own attendance in Telegram. Offline attendance, chart-image exports and device settings are available in the browser. A message already delivered to Telegram may remain visible after unlinking or withdrawal of access.

## Teacher course

The Teacher menu shows your selected course above **Take attendance**, **Record memorization** and **My students**. The bot selects the course automatically when only one open course has eligible assigned students. Use **Change course** to switch, and the bot remembers your choice in that chat. **My students** opens the selected course's eligible roster. **More** opens the assigned roster, courses, attendance summary, account and language options.

## Take attendance by name

Open **Take attendance** from `/menu` or send a student's name. For teachers, both start in the selected course or ask you to choose one. Administrators choose a course when starting attendance. Tap a match to mark the student **Present**. The confirmation shows the student, course and date. Tap **Absent** or **Excused** to change the mark, or **Clear** to leave the student unmarked. Send the next name to continue with the same course and date, or tap **Cancel** to exit. The search screen offers **Change course** and **Change date**. Attendance opens on today's Damascus date.

## Record memorization

Open **Record memorization** for today's Damascus date in your selected course. When the course has recorded attendance in your roster, the list starts with present students who are waiting, followed by present students with a check beside their name if they already have a saved page today. Before attendance is recorded, all eligible students appear. Tap **Show all** or type a name to find any eligible student, including absent, excused or unmarked students.

Choose a name and enter a Madani mushaf page from 1 to 604 or an inclusive range such as `596–597` or `٥٩٦-٥٩٧`. The review shows the course, student, date, pages and estimated points using the Course Points default of 10 per page. **Confirm** saves the range and credits the course. An overlapping range saves no pages. If the response is uncertain, **Retry** resends the same operation. After a successful save, **Next student** refreshes the list.

## Ask about Ashbal

Type a question directly in the private bot chat, such as **How do I take attendance?** or **كيف أسجّل الحضور؟**. You can get sign-in and menu help before linking your account. Once signed in, ask for a record you can access, then ask a follow-up. For example, ask who was absent from a course on one date and then ask **What about the next day?**

When you ask the assistant to make a change in a question, it shows what it will save with **Confirm** and **Cancel**. Review the target, date and values before tapping. If the outcome is uncertain, check the record in `/menu` before trying again. Account security changes and private invitation messages use the existing menus and browser steps. Use `/cancel` to clear the current request or `/menu` to open the notebook.

The agent sends questions and selected record details to the Ashbal operator's local LM Studio host. It keeps short-lived context encrypted, and uses the current account's permissions each time it reads or writes a record. Leave passwords, link codes and phone numbers out of questions. Existing sign-in, menus and written help remain available during an inference outage. See the [production agent specification](telegram-agent.md) for tool access and testing details.

## Headless assistant lab

The offline lab exercises the original deterministic routes and fallbacks against made-up Ashbal records. It needs no Telegram account, bot token or database. Run the bilingual examples, ask a new question, or test tool selection against LM Studio on this computer.

```powershell
npm run agent:lab
npm run agent:lab -- --role student 'Show my attendance'
npm run agent:lab -- --role staff --ar 'اعرض الدورات'
npm run agent:lab -- --live
```

The suite checks the answer, the tools called and the intended fallback. `--json` shows the synthetic question, reply and calls for each example. `--live` uses the model at `127.0.0.1:8081` for the marked cases and reports those results separately. It defaults to `prism-ml/bonsai-27b`. Pass `--model MODEL_ID` to try another model loaded in the local server. Use synthetic names and records when testing.

| Ask                                                 | What happens                                                     |
| --------------------------------------------------- | ---------------------------------------------------------------- |
| “How do I sign in?” / «كيف بسجل دخول؟»              | The bot sends the written steps even when inference is offline.  |
| “Show my attendance”                                | A signed-in student sees totals and their latest recorded marks. |
| “Find student Demo Lina”                            | Staff see name matches from the register they can access.        |
| “Show attendance for Demo Recitation on 2026-11-23” | Staff see the session for the exact course and date.             |
| “Mark Demo Lina absent”                             | The bot explains how to save the mark from the attendance menu.  |

The native worker tests cover multi-step reads, fresh follow-ups, exact confirmation, conflicts and replay protection. They supply synthetic Telegram, MCP and inference responses.

```powershell
cargo test --locked --manifest-path rust-telegram/Cargo.toml
```

To compare inference and database writes against the previous TypeScript implementation, start Docker and local LM Studio, then run:

```powershell
powershell -NoProfile -File scripts/verify-telegram-agent-headless.ps1
powershell -NoProfile -File scripts/verify-telegram-agent-headless.ps1 -Question 'Who was absent from Demo Recitation on 2026-11-21?'
```

The comparison uses disposable synthetic data and captures replies to Telegram-shaped updates. It needs no Telegram account, bot token or production database access.

Set `TELEGRAM_LANGGRAPH_ENABLED=1` to turn on the production graph. Browser-linked users with an expired token can open `/menu` to refresh it. Set the flag to `0` to return to the original help-only assistant. In that mode, Ashbal Administrators can review retained help exchanges for three days.

## Editing a conversation

Each workflow returns a `Screen` with text, button rows and an optional next action for a typed reply. A button identifies the next route and its arguments. A workflow may return a new screen after a successful write. Telegram receives opaque button handles. The worker stores the route and arguments in its encrypted volume.

```mermaid
stateDiagram-v2
    [*] --> Link: Start in private chat
    Link --> Consent: /linkaccount
    Link --> Share: Type phone or use /sharephone
    Share --> Mine: Match student account phone
    Share --> Home: Confirm verified teacher phone
    Consent --> Code: Sign in and approve on Ashbal
    Code --> Home: Redeem in original chat
    Home --> AttendanceCourse: Type a name or open Take attendance
    AttendanceCourse --> Search: Choose a course
    Search --> AttendanceCourse: Change course
    Search --> Present: Tap a matching student
    Present --> Corrected: Tap Absent, Excused or Clear
    Present --> Search: Type the next name
    Corrected --> Search: Type the next name
    Present --> Review: Mark changed elsewhere
    Review --> Search: Find the student again
    Home --> Roster: Students
    Roster --> Profile: Select a name
    Profile --> Tags: Add note
    Tags --> Draft: Enter tags
    Draft --> Profile: Save note and return
    Home --> Courses: Courses
    Courses --> Grade: Select course and member
    Grade --> Confirm: Enter score
    Confirm --> Grade: Save and return
    Home --> Mine: Student selects My attendance
    Home --> Link: Unlink and start again
```

| To change                                           | Edit                                                                 |
| --------------------------------------------------- | -------------------------------------------------------------------- |
| Menus, attendance, notes or corrections             | `rust-telegram/src/screens.rs`                                       |
| Teacher course selection and memorization           | `rust-telegram/src/screens/teacher.rs` and its `memorization` module |
| Courses, memberships, grades or Excel files         | `rust-telegram/src/screens/courses.rs`                               |
| Invitations, roster edits or account management     | `rust-telegram/src/screens/admin.rs`                                 |
| Button delivery, commands or callback page          | `rust-telegram/src/worker.rs`                                        |
| Browser linking, credential refresh or phone grants | `rust-telegram/src/auth.rs`                                          |
| Assistant tools, decisions and approval receipts    | `rust-telegram/src/agent/`                                           |

Register new destinations in the native screen dispatcher. Check the caller's available MCP tools before an action, and verify the real button or prompt through its side effect. Stored buttons from an older release can survive for fifteen minutes. Removed destinations expire.

## Railway worker

`telegram/Dockerfile` builds the Rust worker, which opens the existing encrypted SQLite state. Use the repository root as the build context, `main` as the source branch, Wait for CI, one replica and an always-on service. Attach a writable volume at `/data`. The public domain accepts the OAuth redirect at `/callback`. The worker receives Telegram updates through long polling. `/health` returns 200 after successful polling and 503 on a polling failure.

The bot sends new text replies and documents without Telegram content protection, so users can take screenshots of new replies. Previously delivered messages retain their original protection.

| Worker variable          | Value                                                  |
| ------------------------ | ------------------------------------------------------ |
| `TELEGRAM_BOT_TOKEN`     | BotFather token, supplied privately                    |
| `TELEGRAM_BOT_USERNAME`  | `alboutibot`                                           |
| `TELEGRAM_STORAGE_KEY`   | Base64-encoded 32 random bytes, supplied privately     |
| `TELEGRAM_WORKER_SECRET` | A separate random secret shared with the Ashbal server |
| `TELEGRAM_DB_PATH`       | `/data/albouti-bot.sqlite`                             |
| `ASHBAL_ORIGIN`          | `https://albouti.up.railway.app`                       |
| `TELEGRAM_PUBLIC_ORIGIN` | `https://albouti-telegram.up.railway.app`              |
| `PORT`                   | `3000`                                                 |

Use canonical HTTPS origins without a trailing slash. The worker needs no application database URL or website signing secret. It registers an OAuth client, uses PKCE, and binds each login to the initiating chat and a browser-issued code. SQLite encrypts stored values with AES-256-GCM. Back up the volume and storage key privately as a pair. Losing either requires users to reconnect.

The web services and `ashbal-telegram` share `TELEGRAM_WORKER_SECRET` for phone sign-in and the teacher memorization tools. Browser-linked teachers also need an authorized OAuth session. Use at least 32 random bytes encoded as base64url. Telegram phone sessions expire after 30 days. Keep the previous bot's SQLite file with its volume backups. The new bot uses a fresh file for its polling offset and sessions.

For Mini App sign-in, set `TELEGRAM_MINI_APP_BOT_ID` to the public numeric bot ID on `albouti`. The deployed `@alboutibot` ID is `9217177141`. The web service verifies Telegram’s signed launch data and waits for the worker to confirm a fresh self-contact from that Telegram account. It then issues a regular browser session after checking the verified phone and the account’s current access. Deploy the web and worker images from the same commit before verifying the flow. Use a separate bot and its own public ID for provider testing.

The worker saves the next polling offset before handling each update. It also advances the offset past rejected or unsupported updates with a usable ID. Updates below the saved offset are skipped before validation or notification. If an offset write fails, the worker stops the batch and retries from the last saved offset.

After an interruption or uncertain write, reopen the record to check its state. Buttons expire after fifteen minutes and are tied to their user, private chat and message. The bot edits the open message as you navigate. `/unlink` clears local access and requests provider revocation.

To restore the Telegram command menu and both public descriptions, run `node --import tsx scripts/configure-telegram.ts` with the bot token in the private environment. Use a separate bot identity for local long polling. Run `npm run verify:release` and build the worker with `docker build -f telegram/Dockerfile .`. A migrated disposable `TEST_RAILWAY_DATABASE_URL` enables the actual OAuth, role-switching and roster-write test.

### Assistant setup and diagnostics

Configure `LM_STUDIO_BASE_URL` with the inference tunnel's HTTPS URL ending in `/v1`, `LM_STUDIO_MODEL` with `prism-ml/bonsai-27b`, and `LM_STUDIO_API_KEY` with the proxy bearer token. Set them on `ashbal-telegram` in `production`. Pass the token through Railway's private variable input. The Windows host must be online with LM Studio and the tunnel running. Removing the three variables disables inference.

Administrators open **Settings → Telegram** on the website to browse recent conversations. Select a conversation to read its questions, replies and delivery status. The worker groups exchanges under an opaque identifier that it derives from the private chat. It stores the assistant exchange with backend trace metadata and masks recognizable contact details, URLs and credential values. Commands, forwarded messages, contact sharing, sign-in replies and notebook prompt replies are excluded. Exchange capture is best effort and the Telegram reply is sent first. The web service hides exchanges after three days and removes expired rows hourly. Selective notebook transfers omit them. Full infrastructure backups follow the provider's retention lifecycle.

The worker records inference and delivery metadata in [Railway deployment logs](https://docs.railway.com/observability/logs). Use a trace value from the logs or an authorized backend diagnostic response to correlate events.

```powershell
railway logs --service ashbal-telegram --environment production --since 24h --filter '@trace:REFERENCE'
```

Read the inference outcome and delivery outcome together. The events record the prompt version, configured model, timing, provider status and token usage when available. A transcript write failure is logged under the same trace. Railway logs contain metadata only. To reproduce an issue, use a synthetic question that describes the same workflow.

When inference is configured, the worker logs a synthetic probe at startup. Telegram polling health is available independently at `/health`. To run the same probe on a local candidate, start `ashbal-telegram --assistant-smoke` with the local inference configuration. The probe makes no Telegram calls and exits with a failure status if it cannot get a usable answer.

To roll back a bot release, redeploy the previous successful worker image or take only the bot service offline. Keep its volume. Changes users already saved through Ashbal follow the website's normal correction and management workflows.
