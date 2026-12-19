# Messages

Use synthetic accounts only. Run `e2e/messaging.spec.ts`, [assistant checks](assistant.md) and the Messages cases in `e2e/mobile-landscape.spec.ts`. Check English and Arabic on desktop, narrow phone and 800 × 360 Android landscape. Keep evidence in the verification report.

- Enter Messages and check the latest active assistant title. Open the row, history and compose shortcuts independently. Verify assistant traffic never posts to a room. Switching accounts while a reply is pending must discard the previous account's answer.
- Use the staff plus button to search teacher and student contacts by name. Check Back, empty results, earlier messages and a private text reply. Disconnect and confirm the inbox cannot read or send. Check the shared curved composer, contrasting bubbles and mirrored 48px send arrow in both languages and themes. Verify that an overlong draft disables sending, a failed delivery offers a retry with the same ID and a successful retry appears once. Inspect the 320px screenshots and check the composer above the simulated landscape keyboard.
- In the Docker Rust web suite against migrated disposable PostgreSQL, run the direct message tests. Verify session and expected-user mismatches, reply-only student access, loss of a teacher assignment, withdrawals, duplicate sends and conflicting message IDs. Do not send live messages.

- Start in the Arabic inbox and switch to Students and back repeatedly. Check the first read keeps navigation available. Warm trips must keep the title and room list without a skeleton, loading message or duplicate list reads. Disconnect and confirm the preview is gone before reconnecting. Include the Points on/off geometry checks in both languages.
