---
name: customize-masjid
description: Change or evaluate one Ashbal masjid's branding, content or deployment-specific behavior. Use for logos, palettes, names and requests to make a feature vary between sites.
---

# Customize a masjid

Read [the ownership guide](../../../docs/masjid-customization.md) and resolve the target from its origin and `sites/*/site.json`. Treat a screenshot as evidence of the affected surface. Check which public artwork is approved before importing it. Keep photos of people, contact information and registration QR codes out of builds.

Decide whether the request belongs to a site, a course, a user or the shared product. For an existing supported variation edit only the profile and its assets. A new variation needs a concrete consumer and explicit default behavior for existing deployments. Trace public, signed-in, print, offline, MCP and Telegram consumers that actually use the value. Use semantic tokens and complete localized names. Never branch a screen by deployment slug or overwrite source files during build.

For visual work run the [profile checks](../../../docs/masjid-customization.md#build-and-verification) and the relevant [Halaqa paths](../verify-halaqa/SKILL.md). Inspect both languages, dark and light, compact and full logos, and an unchanged control. Confirm the selected build contains its own launcher IDs and public assets. Report what stayed shared, any new operator action, and verification by origin. Use [onboard-masjid](../onboard-masjid/SKILL.md) when a separate project is requested.
