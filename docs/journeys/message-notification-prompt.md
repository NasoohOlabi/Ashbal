# Message notification invitation

Students and staff with a direct conversation can open Messages → Ashbal while online. The invitation follows the conversation list when this browser has undecided notification permission, push is configured and there is no existing subscription. Opening the inbox never requests permission.

- Enable notifications subscribes directly from the click, saving a trip through the bell dialog. Declining the browser prompt closes the invitation quietly.
- Not now or leaving the inbox postpones the invitation for seven days from display. Never ask again and disabling notifications through the bell suppress it for this user in this browser until site data is cleared.
- The bell still opens manual settings. Chats, contact search, WhatsApp and offline views have no invitation.

Run `bun run verify:ui e2e/message-notifications.spec.ts` for synthetic English and Arabic checks including 800×360, permission states, dismissal across reloads, direct enable and manual controls. Browser push delivery requires a configured device and provider.
