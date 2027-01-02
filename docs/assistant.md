# Ashbal assistant

Sign in to an active Ashbal account to use the assistant. Open **Messages → Site assistant** on the website or, for teachers and administrators, sign in separately in a private Telegram chat. Use English or Arabic. The assistant requires a connection. Keep passwords, sign-in links and private codes out of questions.

Try a question using an exact course or student name. With the synthetic course **Sync Course**, try **Attendance for Sync Course on 2026-11-18**. Students can ask **Show my attendance** or **أرني سجل حضوري**.

Chat opens beside the workspace sidebar. On narrow phones the navigation stays below chat until the on-screen keyboard needs the space. Choose **Messages** to return to the inbox. Navigation pauses while a confirmed change is being saved.

On the site, select a suggested question to edit it before sending. Press Enter to send on desktop or Shift+Enter to start a new line. On a phone, tap the round arrow to send. The **Assistant** tab shows **Thinking…** while you wait for a reply. **Jump to latest** returns to the end of a long reply. **Copy answer** copies the original text, including collapsed rows.

## Student corrections and Awqaf marks

Ask to correct a student's given name, including a compound name, after a lookup. The assistant checks the current profile before offering a correction. Review the registered name and the proposed change before confirming.

For **سبر الأوقاف**, give the open course, student names, assessments, marks and full date (YYYY-MM-DD). A mark may be blank. If the rows give only a month and year, you can reply with one date for everyone. For example, after a list marked **الثاني عشر 2026**, reply **كلهم 26 كانون الأول**. Check the date on each row before confirming.

Review up to 20 students at once, one entry per student. Confirm to save the batch in **Points → Awqaf assessment**. If a student's assignment or enrollment is no longer eligible, the entire batch is rejected.

## Duplicate students

Administrators can ask the assistant to merge an inactive duplicate into an active student. Check the names and active status before confirming. The [merge requirements](mcp.md#duplicate-students) protect linked history.

## Saved chats on the website

Internal courses are staff-only. Students can ask about their own attendance in accessible courses. The website keeps student chats separate whenever the set of internal courses on their record changes, so an older answer cannot disclose a newly restricted course. Restoring the same access restores those chats. In Telegram, Student accounts can use **My attendance** from `/menu`. The bot assistant is staff-only, including for browser-linked accounts. The Mini App follows website permissions.

The site saves conversations to your Ashbal account. Reopen the assistant to continue the most recent active chat. **New chat** opens an empty conversation and leaves earlier chats in history. Unsent drafts are temporary. Once the site accepts your question it saves it before asking the assistant, then saves the reply before sending it back. If a request is interrupted, you may see just the question. Reopen the chat to check for a reply before trying again. Detected passwords and other private input stay out of history. Telegram has its own separate, short-lived context.

- Use **Chat history** to switch conversations. On phones, use the history button to open the list. Search by title or preview.
- In **Messages**, select **Site assistant** to continue the most recent active chat. Use the history or compose icon on that row to choose an earlier chat or start a new one. The **+** button in the Messages header opens the contact picker for eligible staff.
- In **Chat actions**, rename a chat or pin it to the top. **Archive chat** moves it to the archive. Restore it to continue.
- **Delete chat** asks for confirmation. Deleting the conversation removes its messages and saved context. Attendance, grades and other changes already confirmed in Ashbal remain in effect.
- If another device changed the chat, reload before continuing. Only the original review can confirm a pending change. Saved previews and workbook notices are read-only. Request a fresh report to download it again.

## Rate a reply

Select **Helpful answer** or **Unhelpful answer** beside a website answer. Select the same thumb again to remove your rating, or the other thumb to change it. One answer has at most one rating. Ratings are optional. A confirmation or cancellation shares the proposal?s rating. Controls disappear when the seven-day rating window expires.

Administrators can open **Messages → Site assistant → Quality**. The seven-day website summary shows daily volume, flagged turns, helpful and unhelpful ratings, and common problems. A flag is a reason to investigate. For example, a teacher might repeat a successful question to get updated results. The dashboard counts turns and treats unrated answers separately from negative ratings.

The [quality review](assistant-quality.md) reads fixed diagnostic categories and tool names for saved website replies only. A question without a saved reply has no rating or quality event. It receives no chat text, names, tool arguments, student records or approval secrets. Website feedback and diagnostics expire after seven days. Deleting a chat also removes its ratings and diagnostics. This is separate from saving your own conversation history. The shared Telegram agent emits diagnostic categories to service logs. Its messages and follow-up context stay separate from website history.

## Attendance questions

Ask **Who attended yesterday?** or **مين غاب مبارح؟**. Relative dates use Damascus time. If you have several courses and don’t name one, the assistant checks which had attendance on that date. It answers directly for one match, lists the matches if several qualify, and tells you if none had attendance. Closed courses count on dates with attendance. You can still name any accessible course or ask about unmarked students on a day without records.

If the assistant asks which course, answer with the name or a unique course number, such as **in course 6**. The assistant uses the date and attendance filter from that conversation and reads the current records. Ask **What about 2026-11-19?** to change the date for the selected course.

You can correct a date conversationally, for example **Sorry, I meant Friday** or **عفواً، قصدي الجمعة**. A weekday alone means its most recent occurrence including today. **قبل مبارح** means two days ago. You can mix languages, for example **ورجيني حضور يوم Nov 18**. Month and day without a year use the current Damascus year. Conflicting dates need clarification. These shortcuts apply to lookups. Changes still need an unambiguous date and your separate confirmation.

Ask for any attendance lookup, student history, course summary, comparison, or custom visual card/table/HTML view in English or Arabic. The assistant calls authorized Ashbal tools directly — including `find_students` (with enrolled courses), `get_student_details` (with effective attendance including inferred absences and per-course/overall summaries), `list_courses`, and `get_course_attendance_view` — and can render rich inline HTML/CSS/SVG widgets on the site via a sandboxed, script-free iframe (`GET /api/assistant/widget`). Telegram and **Copy answer** receive the plain-text summary.

HTML reports fill the chat width without a message bubble. The host supplies the chat background (`--bg`), raised and soft surfaces (`--surface`, `--surface-2`), text and status colors. Keep the outer fragment transparent and unpadded. Reserve 48px at the inline end of the heading for Expand. Copy and rating controls follow the report.

When no external model is configured (`ASHBAL_AGENT_PROVIDER=none`), built-in single-session attendance and simple requests like **List courses** continue to work locally. If the provider reaches a usage limit, the assistant falls back gracefully without repeating failed requests. A service-limit notice means the provider declined the request; rephrasing it will not restore capacity.

Session attendance replies show up to eight rows at first. A full table counts the records returned in the reply. Asking for a specific status such as **Who was present?** counts every matching student in the session, even when the list is shortened. Expand the list to see the rest of the returned rows. If the reply says more records are available, open **Attendance** for the full session. An unmarked student has no recorded status.

To propose a change, try **Mark Sync Student excused in Sync Course on 2026-11-18**. Check the name, course, date and mark. Confirm once or cancel. If the result is uncertain, check the actual record before requesting another change. A follow-up question or a message saying “yes” cannot approve an operation.

## What the model can do

The website and Telegram send questions through the same [assistant harness](architecture.md#shared-assistant). It checks the reads your account allows and can look up courses and students before asking for more information. A question about more than one topic can use evidence from several tools. A list of names alone cannot answer a question about grades.

For follow-ups the assistant uses conversation history to understand references and checks current records for facts. If the model requests an unavailable function after a successful lookup, the harness discards that entire batch of calls. It can ask the model once to continue from verified results using the same allowed tools, within the original time and step limits. A provider rate limit stops further model requests. Changes still require your separate confirmation.

If several records match, type a displayed choice in either channel or tap a Telegram button. When identical labels have an option number on the website, type **Option 2** or **الخيار ٢** to choose the second one. The assistant checks current access and reads the record again. Choosing a record cannot approve a change.

- The assistant can request named Ashbal functions only. The server intersects an explicit list with the current account's MCP catalog and validates the arguments. There is no shell, code interpreter, command runner, file browser, URL fetcher, general SQL interface or model-selected MCP server. The model cannot add tools, delegate or supply credentials. Server-side HTTP clients communicate with configured services. Each service enforces this capability boundary inside its own process.
- On the website, `POST /api/assistant` accepts a question or a decision. The separate `POST /api/assistant/chats` endpoint manages saved chats. A signed HttpOnly session identifies the caller. The origin and expected account must match. The adapter dispatches through the same Rust operations as [Ashbal MCP](mcp.md). Browser cookies do not authorize the public MCP endpoint. A chat ID grants no access by itself.
- Telegram keeps the existing [sign-in and grant checks](telegram.md). A verified phone login must be tied to a current Ashbal account. A roster match alone cannot authorize an assistant conversation. Before sign-in the bot can explain how to connect an account. It sends no questions to the model. Both channels keep authentication, invitations, access changes and password handling outside the model's tools.
- Reads use current authorized data. Ashbal resolves temporary references and formats results locally. Treat record text and model replies as untrusted. Workbook bytes go directly to the user. Students receive only their own attendance projection.
- A proposed write is held by the service. Only a separate confirmation bound to that conversation and identity may dispatch it. The model never receives an approval tool. The service rechecks permissions, consumes the approval once and never automatically retries an uncertain write. Attendance uses the current event identity to detect changes.

## Ashbal permissions

The site and Telegram assistant use the assignment-scoped catalog. Teachers can work with assigned students. Grading requires an administrator. On the website, a student can ask for their own projected attendance. An unmarked filter uses saved marks even where course rules count a missing mark as an absence. The website assistant can change your display name after confirmation. Teachers can check and record assigned memorization. Administrators can create and enroll students, manage flags, review QR card status and consolidate eligible duplicates. Use the account screens for invitations, access changes, passwords and sign-in numbers.

## Configuration and recovery

Configure the web and Telegram services independently using private Railway variables. Keep `TELEGRAM_LANGGRAPH_ENABLED=1` for the Telegram agent. The historical flag selects the Rust implementation.

| Provider     | Configuration                                                                                                                                                                                                                               |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OpenAI       | Set `ASHBAL_AGENT_PROVIDER=openai` and `OPENAI_API_KEY` privately. The default `ASHBAL_OPENAI_MODEL` is `gpt-6-luna`. The client calls the fixed OpenAI Responses endpoint with storage disabled and only application function definitions. |
| No inference | Set `ASHBAL_AGENT_PROVIDER=none` for built-in help and supported exact attendance and lookup requests.                                                                                                                                      |

Both services use OpenAI for conversational reasoning and multi-step tool execution (`store: false`, bounded conversation history, parallel read tool calls, and optional sandboxed HTML widget rendering via `render_html`). Ashbal authorizes each tool against the current session. A student profile link supplies its student ID without forwarding the other query fields. Contact lookups use the same profile permission as the notebook. Inference sees temporary references for recognized phone numbers and emails. Ashbal resolves them locally for the authorized answer or proposed change. The number can appear in the signed-in chat history. Write tool calls always require explicit server-bound human confirmation. When `ASHBAL_AGENT_PROVIDER=none`, built-in routes handle supported direct lookups locally. Never put provider keys in Vite variables, prompts, URLs or browser storage.

Disabling response storage does not establish Zero Data Retention. Project-level controls for children’s data have not been verified. Do not send personal data to the provider. See [API data controls](https://developers.openai.com/api/docs/guides/your-data) and [guidance for minors](https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance).

### Choose the model and review usage

Administrators can open **Assistant settings** in Settings or inside **Assistant quality**. Select the current model to open the picker. Search for **Sol**, choose **GPT-6.2 Sol**, set reasoning to **Low** and mode to **Standard**, then choose **Save settings**. The picker stays in English and reads left to right in either site language. The usage chart follows the site language.

To request faster replies on the site and Telegram, turn on **Fast mode** and choose **Save settings**. [OpenAI Fast mode](https://developers.openai.com/api/docs/guides/fast-mode) may cost more. The switch leaves the model, reasoning effort and Pro setting unchanged. It starts off. Switching it off or resetting to the environment default lets the provider use the project's default service tier.

Only a saved change applies to new OpenAI turns on the website and the shared Telegram assistant. An in-progress turn keeps its original model. Resetting removes the override so each service uses its environment configuration. A stale save requires a reload. Only the server can enable an inference provider or supply a key.

The picker lists supported configurations of Luna, Terra, Sol and Astra. Access, available credits and limits depend on the configured project. [Reasoning effort and mode](https://developers.openai.com/api/docs/guides/reasoning) are separate choices. Higher effort and Pro can increase cost and latency, and difficult requests may reach the assistant's time or output limits. Saving a setting does not test the key or change billing. A change of model cannot replenish an exhausted balance.

Usage covers the last seven Damascus calendar dates, starting with deployment of [migration 055](../neon/055-assistant-model.sql) and the corresponding services. Each OpenAI call counts separately, so a tool-assisted turn can involve several requests. A request without provider usage figures contributes to attempts only. Reasoning tokens are already part of output tokens. Built-in answers make no OpenAI requests. The totals are best effort and can miss interrupted calls or unavailable reporting. These daily counts are independent of saved chats and contain no user or conversation identifiers. They exclude other apps using the same key. For organization-wide usage, use the [OpenAI usage dashboard](https://platform.openai.com/usage). The [organization usage API](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/completions/) requires separate administrative access. Keep administrative credentials out of the app.

### Operation and rollback

Apply migrations [053](../neon/053-assistant-chats.sql) through [056](../neon/056-direct-messaging.sql) as described in [Railway setup](railway-setup.md). The web service stores messages and limited follow-up context in PostgreSQL. History is scoped to the current account, role and permissions. A teacher must still have access to the roster covered by the chat. Each account can have up to 128 accessible chats including archived chats. Each transcript has a 1 MiB limit with space reserved for the next turn. Start a new chat when a transcript fills up. Delete a chat to free a slot when the account reaches its limit.

Web approvals remain in server memory for up to two minutes and expire on restart. Keep one web replica for approval continuity. If a proposal expires or its server is replaced, review the record and ask again. To disable external inference, select `none` on both services. Keep the Telegram storage volume, assistant and direct message tables and existing authentication settings when rolling back.

See the [verification map](../.agents/skills/verify-halaqa/features/assistant.md) for synthetic and deployment checks.

## Homework programs

The website assistant offers homework authoring and student homework cleanup to active administrators with write access. From **Homework → Programs**, choose **Use template** or **Edit with assistant**. The assistant looks up programs, rubric versions and course/group references. A server preview is bound to the signed-in administrator and current program or assignment before confirmation. Student answers, private notes and grades stay outside authoring. Programs can still be paused directly during an assistant outage.

To remove test homework records before handing a student account over to a parent, an active administrator can ask the website assistant to inspect and clear a student's homework reports and drafts for a course. The assistant lists dates, point totals, and status counts without reading private family notes or individual answers, then presents a confirmation card with exact dates and points to reset. Confirming resets the selected reports to zero while preserving immutable audit history and removes the selected drafts, leaving attendance and memorization untouched. [Homework journeys](journeys/homework.md).
