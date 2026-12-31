# Assistant follow-ups after a rejected tool call

An authorized teacher asks about course attendance in **Messages → Site assistant** or in a private Telegram chat, then supplies a date. The shared agent uses the earlier question to resolve the course and reads live records. Grade questions use course scores when available. A student profile alone cannot verify grades.

If a later proposal includes an unavailable function, discard the whole proposal before dispatch. Retain the question, follow-up and verified results. Allow one correction with the same permissions, deadline and step budget. A second unavailable call ends inference. No provider retry follows a rate limit. Writes always require confirmation.

Run `cargo test --locked --manifest-path rust-agent/Cargo.toml` in the documented Docker environment. The `tool_recovery_` cases exercise an Arabic follow-up, rejected mixed batches, denied writes and limited tool catalogs. The provider tests verify throttle handling and the catalog test checks grade guidance in both languages. Run `node --test scripts/assistant-quality.test.mjs` to check the rolling version allowlist. Synthetic responses verify the harness behavior only.
