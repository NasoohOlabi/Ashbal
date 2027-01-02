# Contact admin

## Family

On the website or Telegram Mini App, use a Student login and open **Messages → Contact admin** (**تواصل مع الإدارة**). With a guardian login, open **My children**, select a child and choose **Contact admin**. Send two messages and return to the conversation. Each sent message has a timestamp. The team replies in the same chat. Switching children or accounts clears the composer and changes the conversation. Guardian access stays confined to the current invitation and child.

Disconnect with unsent text. Private history disappears, sending stops and no message is queued for automatic delivery. Reconnect and verify access before sending again. Failure recovery uses the same message ID. The site assistant, earlier assistant chats and staff actions are unavailable to families. The Telegram bot keeps its separate staff restriction.

## Staff

Open **Messages → For review** (**للمراجعة**) as the assigned teacher and an administrator. Both see one conversation. Administrators see the assigned teacher across groups. Conflicting or missing teacher assignments route to administrators alone. Browser notifications require an existing subscription and contain no message text. Guardians receive replies in the app.

- Report a page with a date, for example “My son memorized page 42 today.” Verify the recitation independently. Check the course, date, page and credit, edit the draft and choose **Record page & send**. The second step shows the exact reply and action. Confirm once. Both reviewers see who replied. Only the approved reply reaches the family.
- Choose **Reply without recording** to replace the proposed success text with a safe reply. **Write my own reply** starts a blank response. Ask for details whenever the report is unclear. No page or points are added in either case.
- Ask “What did my son memorize last week?” with a Student login. Compare the dated rows with the visible course. Last week means the previous Saturday through Friday in Damascus, anchored to the message. The last seven days include the message date. **Approve & send** requires human action even for a read-only answer. Separate guardian logins get no automatic record lookup. Staff write a response within the guardian's access.
- Send a new message or change the credited page during review. A stale decision must fail. Review the current conversation and evidence before trying again. Concurrent approvals and repeated operation IDs must produce at most one reply and one record.

Suggestions require a single eligible course. The configured model can phrase anonymous templates in Arabic and English with no tools or conversation history. The server inserts verified values locally. A model outage leaves editable local wording or a manual reply. Private decisions and the approved reply are stored together in the site database. Unsent staff edits stay in the active screen.

## Checks

Run `bun run verify:ui e2e/contact-admin.spec.ts e2e/messaging.spec.ts e2e/mobile-landscape.spec.ts` and `bun run verify:offline e2e/contact-admin.spec.ts`. Check English and Arabic whole screens on desktop, phone and 800 × 360 landscape. Run the migrated PostgreSQL suite in [Contributing](../../CONTRIBUTING.md) including `direct_messages::contact_admin`, `direct_messages::push` and `assistant::tests`. The shared agent test `family_wording_has_no_tools_or_chat_history` inspects the synthetic provider request.
