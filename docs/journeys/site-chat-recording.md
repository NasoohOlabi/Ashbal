# J42 and J44 — Website chat recording and quality review

Sign in to an active account and ask a question in **Messages → Site assistant**. The server checks the account, chat revision and available space, then commits the question to the existing private chat before inference. Each saved message advances the revision. The reply and its optional quality event commit before the response goes out. Approval tokens never enter history.

Open the chat from a second session while the answer is pending. The question is already visible. If the turn stops there, reopening shows the unanswered question. It has no feedback control and the site does not replay it. Deleting a chat while an answer is pending prevents a late reply from restoring it. Sensitive input remains excluded.

The maintenance review reads only the website quality view in a single read-only command. It never scans deployments, service logs or chat text. An unanswered question is visible to its owner in history and is outside the completed-reply counts.

## Checks

- On a migrated disposable database, run `cargo test --locked --manifest-path rust-sync/Cargo.toml -- --include-ignored assistant::tests` in the documented Docker environment. The tests reopen a new chat and an existing chat between transactions, check stale delivery after deletion, and cover private inputs, feedback, authorization and confirmations.
- Run `node --test scripts/assistant-quality.test.mjs` to check the single website read, prior checkpoint compatibility, throttle handling and failed publication. These tests use synthetic data.
