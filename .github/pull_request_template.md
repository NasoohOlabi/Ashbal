## Summary

Describe the user problem and resulting behavior. Link the task/specification ID.

## Evidence

- [ ] `bun run verify` passed. Include relevant verification feature paths. Run `bun run verify:release` for release promotion.
- [ ] Real user path and side effects exercised; attach sanitized evidence.
- [ ] No credentials, personal data or private access links in changes/history/artifacts.

## Visual review (UI changes only)

Follow [the review procedure](https://github.com/NasoohOlabi/Ashbal/blob/main/CONTRIBUTING.md#visual-review). Run `bash scripts/check-ui-review.sh origin/main HEAD --revision` for the reviewed commit. Replace the placeholders below or remove this section for non-UI changes.

- UI placement — <existing controls and reason for placement>
- UI evidence — EN/AR desktop, portrait, 800×360 before/after <artifact location and regression test>
- UI approved — <full UI commit SHA> <independent reviewer and findings>

## Merge danger

State behavioral/security risks, provider checks still needed and rollback steps.
One coherent change; target `main` for all changes during the v0.1.0 development release. Nightly builds and deployments are disabled.
