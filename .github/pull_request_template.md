## Summary

Describe the user problem and resulting behavior. Link the task/specification ID.

## Evidence

- [ ] `bun run verify` passed. Include relevant verification feature paths. Run `bun run verify:release` for release promotion.
- [ ] Real user path and side effects exercised; attach sanitized evidence.
- [ ] No credentials, personal data or private access links in changes/history/artifacts.
- [ ] Work log records Asia/Damascus date, reason, verification and limitations.

- [ ] For UI changes, link the work-log visual review, before/after evidence and regression test. Confirm independent approval and no outstanding visual defects.

## Merge danger

State behavioral/security risks, provider checks still needed and rollback steps.
One coherent change; target `main` for all changes during the v0.1.0 development release. Nightly builds and deployments are disabled.
