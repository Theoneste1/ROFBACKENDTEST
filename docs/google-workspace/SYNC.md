# Google Workspace integration — synchronisation (stage 3)

Collaborators edit the spreadsheet; the LMS picks the changes up by itself. Nobody exports or imports files.
The LMS database stays the source of truth.

## How a change travels

1. **Detection** (whichever comes first):
   - the **Drive change list**, checked every minute: an edited spreadsheet is marked "awaiting sync";
   - the optional **Apps Script notice** (`apps-script/Code.gs`): "read spreadsheet X now";
   - the **reconciliation** of every active spreadsheet every 30 minutes, which catches anything missed;
   - **Sync now** on the Google Workspace page.
2. **Reading**: the backend reads the whole spreadsheet through the Sheets API. A notice carries no cell values and is
   never trusted for data.
3. **Matching**: rows are matched by the hidden row id (the LMS submission id), never by row number — sorting,
   filtering, moving rows and pasting blocks change nothing.
4. **Deciding** each cell (baseline = what the LMS last wrote or accepted):

| Spreadsheet | LMS | Result |
|---|---|---|
| unchanged | unchanged | nothing |
| unchanged | changed | the LMS value is written to the spreadsheet |
| changed | unchanged | a **spreadsheet edit** — see the next table |
| changed | changed to the same value | accepted |
| changed | changed to another value | **conflict**: the LMS value is kept and written back, the row's Sync status says CONFLICT, the conflict is listed for a Super Administrator |

5. **Spreadsheet edits by column group**:

| Group | Columns | Result |
|---|---|---|
| CAMP | Camp status, Selection remarks | saved in the LMS (version-checked); the selection date is set by the LMS |
| REMARKS | Remarks | saved in the LMS |
| MARKS | Q1 … Qn | stage 4: a mark-change request for a Head Coach or Administrator |
| IDENTITY | name, school, level, gender | stage 5: a proposal for an Administrator |
| protected | row id, Student ID, programme, examination, round, total, maximum, marking status, paper link, dates, sync status | undone (the LMS value is restored) |

   Invalid values (e.g. an unknown camp status) are refused and undone with the reason in **Sync status**.
   A group switched off for the spreadsheet (**Columns**) is undone for everyone.
6. **Writing back**: only the cells that must change are written; **Sync status** says what happened in that row;
   **Last updated (LMS)** shows when the LMS last changed the row.

## Repeated events, failures, retries

- Every edit is recorded once: its idempotency key is (spreadsheet, row id, column, previous value, new value).
  Two notices, a repeated run or a crash never apply it twice or create a duplicate.
- Only one run per spreadsheet at a time (a lease in the database, safe with several instances).
- **Google unavailable**: the run fails, the spreadsheet stays "awaiting sync" and is retried after 1, 2, 4 … 30
  minutes; the error is shown on the Google Workspace page.
- **Database unavailable for one edit**: the edit is recorded FAILED and retried on the next run (at most 5 times);
  its row says it will be retried.
- **Deleted rows** are restored at the bottom; the LMS never deletes a student or a paper because of a spreadsheet.
- **New rows** typed without a row id are recorded and not accepted (stage 5 adds a proposal queue).
- **Header row changed** (renamed or moved columns): the run stops with the reason; regenerate the spreadsheet.
- **Questions of the examination changed**: regenerate the spreadsheet (unsynchronised edits are read first).
- A collaborator who types into a cell in the one or two seconds while the LMS writes that same row may see the
  cell reset; nothing wrong is saved, and they type it again.

## Who made a change

Google discloses an editor's address reliably only for accounts of the ROF Workspace domain
(`GOOGLE_VERIFIED_EDITOR_DOMAIN`). A change is attributed to a person only when the Apps Script notice reported
exactly one such editor since the last run; it is then checked against that person's column groups. Otherwise it is
recorded as **"Google Sheets editor (identity not verified)"** — never attributed to someone who may not have made it.
Column protection (protected ranges) limits who can type in which column; the backend checks every change again.

## Conflicts

**Google Workspace → Conflicts** shows each conflict with the spreadsheet value, the LMS value and the previous value.
**Keep the LMS value** closes it; **Apply the spreadsheet value** (camp selection and remarks only) writes it to the
LMS as the Super Administrator, audited. Marks and student details have their own approval steps.

## Camp selection in the LMS

`GET / PUT /api/v1/admin/camp-selection/:submissionId` (Administrators; a Head Coach for the subjects they head):
the same six stages and remarks, version-checked (409 when someone changed it meanwhile). It never changes a mark;
"Coming to Camp" and "Suspected to Cheat" stay separate as before. A change made here reaches the spreadsheets at their
next synchronisation (they are marked "awaiting sync" at once).

## The Apps Script notice (optional)

See the header of `apps-script/Code.gs`. Its secret is kept in the script's **Script properties** and in Render's
`GOOGLE_SHEETS_NOTIFY_SECRET` — never in source code. The backend accepts a notice only with a valid HMAC signature,
within 5 minutes, each nonce once; it then reads the spreadsheet itself.
