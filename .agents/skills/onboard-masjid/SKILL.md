---
name: onboard-masjid
description: Plan, provision or verify an independent Ashbal Railway project for a new masjid, including database initialization, initial administrator handoff and optional workers. Use for a new deployment or a multi-project rollout.
---

# Onboard a masjid

Read [deployment decisions](../../../docs/masjid-customization.md) and [Railway setup](../../../docs/railway-setup.md). Separate planning from authorized provisioning. Resolve the requested workspace, slug, domain and integrations. Check existing resources first so retries resume the same project. Confirm the project and environment before each write. Stop on a conflicting domain, database owner or project ID. Never reuse the CLI's last target implicitly.

1. For a new authorized deployment reserve its domain, provision isolated private Postgres and establish backup ownership. Record the public identity and non-secret verification target via [customize-masjid](../customize-masjid/SKILL.md). Keep billing decisions and optional worker creation within the request.
2. Configure web and any requested worker from the same main revision with Wait for CI. Match `ASHBAL_SITE` across services, match the canonical web origin, and keep the bot callback separate. Generate independent secrets and use private inputs. Never share a bot token, device session or volume across projects.
3. Verify the target database and applied migration state. Follow the runbook in order. Never reset a populated target, seed another masjid's data or replay a bootstrap blindly. Use the [private account bootstrap](../../../docs/railway-setup.md#private-cli-inputs) only for the confirmed first administrator. Keep signup unprivileged.
4. Check `bun run verify:live -- --site <slug> --sha <merged-sha> --wait 300` separately for each affected project (pass `--wait <seconds>` since the script defaults to `0`, and use one `--site <slug>` or explicit service, origin, or project flags, never both, preserving deployment isolation). Confirm empty or expected aggregate counts, correct bilingual branding and access denial before staff handoff. Keep live traces off. Use synthetic data for captured proof. Check bot health without sending messages.

Report project, origin, services, revision, migration and administrator status, provider checks and rollback. On failure preserve data and volumes, identify the last working image and resume at the failed step. Do not recreate the project to repair a profile.
