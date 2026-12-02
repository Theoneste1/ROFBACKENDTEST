# Google Workspace integration

Google Sheets and a ROF Shared Drive as a collaborative working surface for student records, examination marks,
papers and camp selection. **The LMS database stays the source of truth**; every change from a spreadsheet goes
through the backend, which checks it again. Off until `GOOGLE_WORKSPACE_ENABLED=true`.

| Document | For |
|---|---|
| [SETUP.md](SETUP.md) | Google Cloud project, service account, scopes, Shared Drive, Render variables, connecting, spreadsheets, collaborators, live check, troubleshooting |
| [PAPERS.md](PAPERS.md) | working copies of examination papers in Drive (stage 2) |
| [SYNC.md](SYNC.md) | synchronisation, conflicts, retries, editor identity, camp selection, the Apps Script notice (stage 3) |
| [MARKS.md](MARKS.md) | mark changes from a spreadsheet → pending requests for a Head Coach / Administrator (stage 4) |
| [STUDENTS.md](STUDENTS.md) | student details and new students → the Administrators' approval queue (stage 5) |
| [DATA-PROTECTION.md](DATA-PROTECTION.md) | requirements under Rwanda Law No. 058/2021 awaiting ROF's review |
| [apps-script/Code.gs](apps-script/Code.gs) | the optional change notice |
| [../operations/RELEASE-GWS-2027.md](../operations/RELEASE-GWS-2027.md) | the database release (five additive migrations) |

## Environment variables (backend, Render)

| Variable | Required | Meaning |
|---|---|---|
| `GOOGLE_WORKSPACE_ENABLED` | yes, to use it | `true` turns the routes, workers and capability `googleWorkspace` on |
| `GOOGLE_SERVICE_ACCOUNT_KEY_BASE64` | yes | the service account JSON key, base64 (secret) |
| `GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED` | production only | `true` only after the data-protection review; until then a production instance refuses real student data |
| `GOOGLE_SHEETS_NOTIFY_SECRET` | optional | the Apps Script notice secret (32+ characters) |
| `GOOGLE_VERIFIED_EDITOR_DOMAIN` | optional | default `rwandaolympiadfoundation.org` |
| `WORKERS_ENABLED` | — | must not be `false` on the instance that copies papers and synchronises |

## Field permissions (initial configuration)

| Columns | Group | From the spreadsheet |
|---|---|---|
| Row ID, Student ID, programme, examination, round, total, maximum, marking status, paper link, selection date, last updated, sync status | protected | never (undone) |
| Student name, school code, school name, level, gender | IDENTITY | proposal → Administrator (stage 5) |
| Q1 … Qn | MARKS | pending request → Head Coach / Administrator (stage 4) |
| Camp status, selection remarks | CAMP | applied (stage 3) |
| Remarks | REMARKS | applied (stage 3) |

The Super Administrator decides, per spreadsheet, which groups accept edits (**Columns**) and, per collaborator,
which groups they may edit. Protected ranges in the sheet enforce it for typing; the backend checks every change again.

## Production activation checklist

Nothing below is done by the code; each step needs the owner's approval.

1. ROF's legal and data-protection review is complete and recorded in [DATA-PROTECTION.md](DATA-PROTECTION.md).
2. Production Google Cloud project, service account and ROF Shared Drive created (SETUP.md §2–3); external sharing
   settings of the Shared Drive match the review's decision.
3. `scripts/google-workspace-live-check.ts` passed against the **test** Shared Drive (real Google behaviour).
4. The frontend Google Workspace pages merged and deployed with the backend.
5. Database release `gws-2027` rehearsed on a Neon branch, then applied in a release window
   ([RELEASE-GWS-2027.md](../operations/RELEASE-GWS-2027.md)). It requires flags-2027 (and everything before it) to be
   applied first.
6. Render variables set: `GOOGLE_WORKSPACE_ENABLED=true`, `GOOGLE_SERVICE_ACCOUNT_KEY_BASE64`,
   `GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED=true`, optionally `GOOGLE_SHEETS_NOTIFY_SECRET`.
7. Connect the Shared Drive; generate **one** spreadsheet first; check rows, marks, totals, links and protections;
   add one ROF collaborator; make one camp edit and one mark edit; check the conflict and approval pages.
8. Then the other spreadsheets, papers backfill, external collaborators.

## Backup and recovery

- The LMS database is the source of truth: the normal database backups cover every decision. Drive holds copies.
- A spreadsheet that is damaged (columns deleted, header changed) is **regenerated**: unsynchronised edits are read
  first, then the spreadsheet is rewritten from the LMS (same file).
- A paper copy deleted in Drive is restored by **Reconcile links** (copied again from the original).
- Disconnecting deletes nothing in Drive; reconnecting the same Shared Drive resumes.
- Rolling back the database release: `docs/migrations/2027011*_*.rollback.sql`, newest first (guarded: each refuses
  while it would lose pending work).
