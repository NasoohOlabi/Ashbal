# Seed Ashbal from the consolidated workbooks

Use the private `.local/ashbal-seed/seed.json` as the reusable input. It contains versioned application records with stable IDs. The workbook archive retains source cells, formulas, cached values and their locations. Keep it with the reconciliation report so a disputed match or value can be traced without Excel. Store all of these files privately and outside Git.

## Validate and reset development

```powershell
bun run db:seed validate .local/ashbal-seed/seed.json
bun run db:seed reset-dev .local/ashbal-seed/seed.json
```

`validate` checks the file and relationships without connecting to Postgres. `reset-dev` replaces the local Compose roster, groups, courses, enrollments, student grants, grade receipts and event history in one transaction. It keeps Auth identities and staff access, including the dev administrator. It connects to `127.0.0.1:55432/ashbal` using the ignored local Compose settings. Reload the app after the command completes. Repeated resets restore the same seed IDs and facts.

To add the workbook assessments, manual points, or groups to a previously seeded local database, first apply migration 027 and run the relevant append commands.

```powershell
bun run db:seed append-points .local/ashbal-seed/seed.json
bun run db:seed append-groups .local/ashbal-seed/seed.json
```

Both commands are local-only and can be replayed. Points checks existing records for exact matches. Groups uses confirmed roster labels, preserves existing teacher assignments and memberships, and leaves imported groups available for teacher assignment under their course in Settings. The reconciliation report records unresolved student matches and original archive flags. Workbook archive flags are retained as source metadata for historical points and assessments.

## Seed an empty migrated target

Apply the current database migrations. Set `DATABASE_URL_UNPOOLED` privately using the intended target connection. For Railway, use the private access procedure in [Railway setup](railway-setup.md). Back up the target before applying a seed.

```powershell
bun run db:seed dry-run .local/ashbal-seed/seed.json
bun run db:seed apply .local/ashbal-seed/seed.json
```

The dry run exercises the writes and rolls back application rows. PostgreSQL sequence numbers may have gaps. Apply inserts the seed in one transaction. A target with roster, group, course or event data accepts a retry only when every seed record already exists. Replaying the same file preserves later edits and corrections. Historical teacher records preserve assignments and have no sign-in credentials. Grant access separately after verifying identity.

The seed reports when multiple active students share a normalized name and their optional `fatherName` values match or either is missing. Review the matching entries in the private seed and pass `--allow-duplicates` if they represent separate students. IDs still identify each imported record and its history.

The version 1 file contains `teachers`, `groups`, `students`, `courses`, `enrollments` and `events`. Teacher contact fields and group course IDs are supported. Older seeds without group course IDs use the closed **Imported roster** course. Existing attendance and memorization records keep their original credit. Keep disputed matches in the private archive and reconciliation report. The workbook seed represents the original import.
