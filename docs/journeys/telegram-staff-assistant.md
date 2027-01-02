# Telegram assistant access

Students and parents using a Student account sign in to a private Telegram bot chat by phone or browser link. Open `/menu` and check **My attendance**. Type a question, then open the menu again. The bot directs the user back to the menu without sending the question to the model, reading attendance for the agent or offering AI actions. Previously issued assistant choices and approvals cannot authorize a new operation after staff access is lost. Existing Telegram messages may remain visible.

Teachers and administrators retain questions, follow-ups and confirmation of permitted changes. The Telegram Mini App continues to use the website session. No website roles change.

Run `cargo test --locked --manifest-path rust-telegram/Cargo.toml` with Node and the installed web dependencies. The worker tests cover menu recovery, staff conversations and bound buttons. The agent tests exercise phone grants, browser-linked Student catalogs with and without attendance, and live authorization at confirmation.
