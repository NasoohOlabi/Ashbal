# Quick tour

## Role and path

An enrolled student starts on **My attendance**. A teacher starts on **Dashboard**. Select **Quick tour** in the heading, then use **Next** and **Back** to follow the highlighted destinations. The invitation’s × dismisses it without starting. **Skip tour**, Escape, an outside click or **Finish** closes the dialog. The compass stays in the same header for replay.

## Expected result

The invitation leaves the page usable. Each step describes an enabled destination in the current language. Hidden or disabled destinations drop out, including homework without assignments. A course without points omits points and student homework. No step navigates, submits a form or changes records. The dialog keeps keyboard focus and the original URL.

Dismissal stores only the marker `seen` per signed-in user and role in local storage on this device. Copy and order changes appear on replay without prompting everyone again. If storage is unavailable, the compass still works. Administrators and guardians have separate workflows and receive no invitation.

## Maintenance checklist

1. For a changed workflow, edit the affected role’s `en` and `ar` text together in [catalog.ts](../../src/walkthrough/catalog.ts). Put the first useful action first. Move an entry to change teaching order. The title comes from the control’s accessible label or visible text.
2. For a new top-level destination, use its existing `Tab` or `WorkspaceView` key in that catalog and spread `{...tourTarget('points')}` with the matching key on the real button or link in [WorkspaceNavigation](../../src/WorkspaceNavigation.tsx). Keep permissions, feature flags and disabled state on the control. Remove both entries when retiring a destination. Avoid copying route URLs, positions, selectors or permission logic into the tour.
3. Keep the fully enabled role fixtures in [the navigation test](../../tests/walkthrough.test.mjs) and [the browser journey](../../e2e/walkthrough.spec.ts) representative. If a capability is conditional, exercise the unavailable case too. The navigation test compares real links and buttons against the catalog and rejects missing, duplicate or unreferenced steps. The browser test follows the catalog order and checks focus, overlap, overflow, replay and course flags.

## Executable checks

- `bun run test tests/walkthrough.test.mjs`
- `./.agents/skills/verify-halaqa/drive.ps1 -Label quick-tour-review -Spec e2e/walkthrough.spec.ts` with a fresh label. Inspect the English and Arabic home, steps and replay attachments in all three projects.
- `bun run verify:offline e2e/walkthrough.spec.ts` to start and skip a tour after disconnecting, then reconnect and finish it.
