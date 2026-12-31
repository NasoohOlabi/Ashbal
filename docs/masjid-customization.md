# Customizing a masjid deployment

One shared main branch ships to independent Railway projects. Each project owns its web origin, Postgres, sign-in identities, integrations, volumes and backups. All sites receive shared fixes. A deployment selects one public profile at build time with `ASHBAL_SITE`. The original Al-Bouti deployment can keep the variable unset. Set it explicitly for every new project and on each worker that displays the identity.

## Decide where a request belongs

| Who changes it and when                | Owner                                                | Examples                                                                                                                                    |
| -------------------------------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Operator at launch or a rebrand        | Reviewed `sites/<slug>/site.json` and local assets   | Bilingual public name, compact Arabic label, canonical public origin, palette, mark shape and icons                                         |
| Operator at provisioning or rotation   | Project or service variables and private storage     | Authentication origin, database, signing keys, Telegram bot, WhatsApp pairing, provider enablement and budgets                              |
| Administrator during a term            | Existing server-authorized course and roster records | Courses, enrollment, staff assignments, attendance thresholds, grading and point visibility                                                 |
| Individual user                        | Existing preferences                                 | Language, light/dark/device, remembered course and device-specific state                                                                    |
| Product maintainers across deployments | Shared code, migrations and tests                    | Role approval, student privacy, event ordering, offline recovery, authentication, attendance meanings, status colors, accessibility and RTL |

Use the smallest owner that can maintain the value. A site name is independent of every course row. A different logo needs no course migration. A request to change one class's rules belongs in course settings. A new capability needs a concrete use case, server enforcement, a safe default, recovery and tests before adding a switch. Avoid conditions on mosque names, hostnames or slugs in feature code. Keep product terminology such as Ashbal separate from the public name.

### Why build profiles

The browser needs the identity before React loads, when signed out and when reopening offline. The launcher, station, QR renderer, invitations, MCP consent and Telegram linking must agree. A profile provides one reviewable revision and rollback point for those consumers. The cost is a rebuild for a rebrand. Separate environment strings make bilingual copy and artwork easy to drift apart. A database-only identity would need a public bootstrap path, asset storage, cache versioning and unavailable-database behavior on every surface. Per-masjid forks would require repeating each fix.

Al-Bouti's existing public identity is captured as the first profile. No data seed, schema change or reset is required for either existing project. Never copy the first database to bootstrap a second site. If several operators request the same starting curriculum, offer an explicit previewable template of **empty course definitions** with stable import keys, conflict reporting and a repeat-safe apply. Keep students, accounts, assignments, events, photos, messages, credentials and provider state out of templates. Check what existing migrations already create before adding defaults.

### What to add later

Keep seasonal announcements, public course descriptions, registration dates and contact details out of the identity profile. If staff need to publish frequently, add a dedicated bilingual editor under approved administrator access. Use typed fields, draft and published revisions, a mobile preview, optimistic concurrency, audit history, rollback and a public projection limited to approved fields. Empty or expired content should hide that section. Never publish roster or staff data implicitly. Make public leaderboards a separate privacy decision with server-side visibility rules. The current landing copy and Dawn features remain shared.

Start with guided operator provisioning and existing administrator screens. An in-app onboarding checklist becomes worthwhile when administrators perform setup without the operator. Derive progress from actual records, allow resume and skip optional integrations. First show the site and language, then create the first course, assign staff, enroll learners and verify attendance. Only an already approved administrator can enter setup. Never grant ownership to the first visitor. Keep infrastructure, secrets and database migrations outside that flow.

## Add or change a profile

1. Select the directory by a lowercase hyphenated slug. Use the existing [olive profile](../sites/al-bouti/site.json) or [blue profile](../sites/sayyid-alkawnain/site.json) as the field guide. Write complete display names in the desired word order. The compact Arabic name must fit on a 320px sign-in screen. Use a canonical HTTPS origin without a trailing slash. Changing the origin requires the [separate origin migration](railway-setup.md#changing-the-public-origin), including offline drafts and OAuth clients.
2. Choose a reviewed palette and a mark treatment independently. For a circular seal use a square 512×512 `512.png` with the complete outer ring inside the frame. For natural calligraphy supply `mark-light.png` and `mark-dark.png` for their respective surfaces. Run `node scripts/render-pwa-icons.mjs <slug>` when artwork changes. Review the small favicon, Apple icon and padded maskable version. Keep only approved public artwork. Do not copy reference photographs, registration flyers, phone numbers or QR codes into the site.
3. Keep the verification target in a separate `railway.json` beside the profile. Record the non-secret project UUID and production service names, web first. The live checker reads this file locally. Reserve the project and domain before committing a new deployment target. For a local design exploration the profile alone suffices.
4. Run the checks below. Review the selected site and an unchanged control. Deploy through the normal PR and Wait for CI process. With shared code, check each project separately even when only one site changes appearance.

### Build and verification

In PowerShell, scope the selector to the command's process or restore its previous value afterward. Run from the repository root.

```powershell
$previous = $env:ASHBAL_SITE
try {
  $env:ASHBAL_SITE = 'sayyid-alkawnain'
  bun run verify:ui e2e/site.spec.ts
  bun run check:artifact
} finally {
  $env:ASHBAL_SITE = $previous
}
bun run verify
bun run verify:live -- --sha <merged-sha> --site al-bouti
bun run verify:live -- --sha <merged-sha> --site sayyid-alkawnain
```

[Profile validation and assets](../scripts/site.ts) drive Vite and the PDF renderer. [Shared copy](../shared/site.ts) imports the selected public data. [Rust](../rust-common/build.rs) reads the same file at compile time for MCP and Telegram. The service worker hashes the emitted icons and both manifests. No application source is rewritten. Restart development builds when the profile changes. A deployment selector never grants access or establishes the trusted request origin. The web and Telegram processes use their own configured web origin for student links.

For a new palette, define semantic light and dark colors in [palettes.css](../src/brand/palettes.css), register the browser and splash colors in the build module and review the standalone consent and Telegram HTML. Keep the named palette reusable. Verify text contrast, focus, loading, dark startup and status differentiation. New profiles using an existing palette need no CSS. Per-site HTML, CSS, scripts and arbitrary external asset URLs are outside the profile contract.

### Operator handoff and recovery

Use [Railway setup](railway-setup.md#deployment) for isolation, ordered migrations, backups and private administrator bootstrap. Compare the web service's `BETTER_AUTH_URL` and the bot's `ASHBAL_ORIGIN` to the profile. A bot callback has its own origin. Give each project an independent secret set and a separate bot and volume when enabled. Check each release SHA, anonymous health, title, mark, palette, both launcher identities and account access. Verify service permissions before issuing real invitations. A passed web check alone cannot establish bot delivery or installed-device behavior.

For wrong branding, confirm the project, selector and deployed SHA first. Correct the selector and rebuild the affected services, or revert the profile and artwork together through a PR. Keep the existing origin, manifests' IDs, volumes and database. Allow the normal safe PWA update cycle. Never clear offline storage to force a visual update. For a shared regression, check the rollback on each project. Record the last verified revision and remaining provider checks per deployment.
