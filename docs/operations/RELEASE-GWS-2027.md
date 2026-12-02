# gws-2027 release: the five Google Workspace migrations after flags-2027

**Not approved for production.** Every production step needs the owner's separate approval. Production must already
hold flags-2027 and every release before it (as of 2026-12-01 production is 13 migrations behind `main`; those
releases come first).

| # | Migration | What it adds | Rollback (`docs/migrations/`) |
|---|---|---|---|
| 1 | `20270114000000_google_workspace` | connection, Drive folders, spreadsheets, collaborators, row baselines, `SubmissionCampSelection` | `…google_workspace.rollback.sql` (refuses while camp selections exist) |
| 2 | `20270115000000_google_drive_paper_copies` | `GoogleDrivePaperCopy` | `…google_drive_paper_copies.rollback.sql` (refuses while copies are recorded) |
| 3 | `20270116000000_google_sheet_sync` | sync runs, changes, editor hints; 4 columns on `GoogleSheet` | `…google_sheet_sync.rollback.sql` (refuses while changes await a decision) |
| 4 | `20270117000000_mark_change_request_source` | `MarkChangeRequest.source` (default `LMS`), `sheetId`, `requestedByLabel`, an index | `…mark_change_request_source.rollback.sql` (refuses while spreadsheet requests are pending) |
| 5 | `20270118000000_student_change_requests` | `StudentChangeRequest` | `…student_change_requests.rollback.sql` (refuses while requests are pending) |

All five are additive: new tables, enums and indexes, nullable or defaulted columns; no existing row is changed.
`scripts/release/releases.mjs` lists them as the release `gws-2027`; its tests check the list against
`prisma/migrations`.

## Rehearsal (never production)

As in `RELEASE-POST-PHASE1.md` §1, with `--release gws-2027`: check-target, precheck (`scripts/release/gws-2027-precheck.sql`:
flags-2027 applied, nothing after it, none of the new tables), deploy, diff, postcheck (`gws-2027-postcheck.sql`: the
five applied, the new tables empty, section 3 counts equal to the precheck), rollback, rollback-history, deploy again.

## Production window

1. Dump production. 2. Pre-check (read only), every MUST holds. 3. `npx prisma migrate deploy` lists exactly the five
names. 4. Post-check (read only). 5. Merge `develop` → `main` (the deploy) only after the migrations. 6. The feature stays
off until `GOOGLE_WORKSPACE_ENABLED=true` is set separately (see `docs/google-workspace/README.md`, activation checklist).
