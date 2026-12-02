# Google Workspace integration — setup

For the person who manages ROF's Google Workspace and the Render backend. Start with a **test** Google Cloud project
and a **test** Shared Drive with **dummy** data (owner decision 6). Real student data is blocked on production instances
until ROF's data-protection review is recorded (see [DATA-PROTECTION.md](DATA-PROTECTION.md)).

## 1. How it works (one paragraph)

The LMS acts as one Google **service account**. It creates folders and native Google Sheets inside one ROF
**Shared Drive**, shares individual spreadsheets with named Google accounts, and reads them back to synchronise
changes. Google never connects to the database; every change goes through the backend, which checks it again.
No Google credential ever reaches the frontend, a spreadsheet, Apps Script source code, logs or GitHub.

## 2. Google Cloud project (once per environment: test first, production later)

1. Sign in to <https://console.cloud.google.com> with a ROF Workspace administrator account.
2. Create a project, e.g. `rof-lms-test` (production later: `rof-lms`). No billing account is needed for these APIs.
3. **APIs & Services → Library**: enable **Google Drive API** and **Google Sheets API**.
4. **IAM & Admin → Service Accounts → Create service account**: name `rof-lms-sync`. Grant it **no** project roles.
5. Open the service account → **Keys → Add key → Create new key → JSON**. A file downloads. Treat it like a password:
   - do not e-mail it, put it in a chat, commit it, or store it in Drive;
   - base64-encode it on your computer (PowerShell): `[Convert]::ToBase64String([IO.File]::ReadAllBytes("key.json"))`
     (macOS / Linux: `base64 -w0 key.json`);
   - paste the result into Render as a secret (section 4), then delete the downloaded file.
6. If the organisation policy "Disable service account key creation" blocks step 5, a Workspace super administrator
   grants an exception for this project only.

Scopes the backend requests (nothing more):

| Scope | Why |
|---|---|
| `https://www.googleapis.com/auth/drive` | create folders and files in the Shared Drive, share them with named people, list changes |
| `https://www.googleapis.com/auth/spreadsheets` | write and read the spreadsheets, protected ranges, row metadata |

Domain-wide delegation is **not** used: the service account never acts as any person.

## 3. Shared Drive

1. In Google Drive: **Shared drives → New** → e.g. `ROF LMS (test)`.
2. **Manage members**: add the service account e-mail (`rof-lms-sync@<project>.iam.gserviceaccount.com`) as
   **Content manager**. Keep other members to the few ROF administrators who must see everything (Shared Drive members
   see every file, and Managers can edit protected ranges).
3. **Shared drive settings**: allow sharing with people outside ROF **only if** external collaborators are approved
   (DATA-PROTECTION.md); keep "Allow people who aren't shared drive members to access files" on for that case; keep
   link sharing to "Restricted". The LMS never creates "anyone with the link" permissions.
4. Copy the Shared Drive id from its URL: `https://drive.google.com/drive/folders/<THIS-PART>`.

## 4. Backend environment (Render → the API service → Environment)

| Variable | Value | Notes |
|---|---|---|
| `GOOGLE_WORKSPACE_ENABLED` | `true` | off (unset) by default; while off every route answers 404 `FEATURE_DISABLED` |
| `GOOGLE_SERVICE_ACCOUNT_KEY_BASE64` | the base64 text from step 2.5 | **secret**; never in `.env` files committed to Git |
| `GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED` | unset / `false` | set to `true` on production **only** after ROF's legal and data-protection review |
| `GOOGLE_SHEETS_NOTIFY_SECRET` | 32+ random characters | optional Apps Script change notice (stage 3, SYNC.md) |
| `GOOGLE_VERIFIED_EDITOR_DOMAIN` | `rwandaolympiadfoundation.org` | the default; editors on this domain are identified by Google reliably |

`WORKERS_ENABLED` must not be `false` on the instance that synchronises (stage 3) and copies papers (stage 2).
Save → Render redeploys. The capability `googleWorkspace` then appears in `GET /api/v1`.

## 5. Connect in the LMS (Super Administrator)

Admin portal → **Google Workspace** (or `PUT /api/v1/admin/google-workspace/connection`):

- **Shared Drive id** (step 3.4);
- **Root folder name** (default `ROF LMS`) — everything the LMS creates goes inside it;
- **Folder template** (default `{year} Olympiad/{programme}/{round}`) — `{year}`, `{programme}`, `{round}`, `{test}`
  are replaced; each round folder gets a papers folder (default `Student Papers`).

Connecting checks that the service account can open the Shared Drive and creates the root folder once. Reconnecting
reuses it. **Disconnect** stops synchronisation and copying and deletes nothing in Drive; "also revoke access" removes
every collaborator's access to spreadsheets and papers folders.

## 6. Create a spreadsheet

**Google Workspace → New spreadsheet**: choose a published examination, the year and the examination round (e.g.
`Round 3`). One spreadsheet per examination, year and round. It is generated in the background:

```
ROF LMS/
  2026 Olympiad/
    Mathematics/
      Round 3/
        Mathematics Round 3 2026 - Student Records   (Google Sheet)
        Student Papers/                              (stage 2)
```

Columns: a hidden row id (the submission id — never edit), Student ID (the LMS user id), student name, school code,
school name, level (S1–S6), gender, Olympiad level, programme, examination, round, **one column per question** from
the examination (`Q1 (max 10)` …), total (computed by the LMS: shown only when every question has an approved mark),
maximum, marking status, paper link, camp status, selection remarks, selection date, remarks, last updated, sync status.

If the examination's questions change later, use **Regenerate**.

## 7. Collaborators

On a spreadsheet: **Collaborators → Add**: a Google account e-mail, a role (**Viewer**, **Commenter**, **Editor**) and,
for editors, the column groups they may edit:

| Group | Columns | What an edit does |
|---|---|---|
| `IDENTITY` | name, school code, school name, level, gender | a proposal for an Administrator (stage 5) |
| `MARKS` | Q1 … Qn | a mark-change request for a Head Coach / Administrator (stage 4) |
| `CAMP` | camp status, selection remarks | applied (stage 3) |
| `REMARKS` | remarks | applied (stage 3) |

Each collaborator gets access to that spreadsheet and **Viewer** on that round's papers folder only — never to other
spreadsheets. Columns outside their groups are protected ranges; the backend checks every change again anyway.
**Columns** on the spreadsheet switches a whole group off for everyone.

## 8. Verify against real Google (test Shared Drive)

```
GOOGLE_SERVICE_ACCOUNT_KEY_BASE64=… GOOGLE_TEST_SHARED_DRIVE_ID=… GOOGLE_TEST_COLLABORATOR_EMAIL=you@example.org npx tsx scripts/google-workspace-live-check.ts
```

It works inside one new folder `LMS live check …` and proves the Google behaviour the automated tests can only model
(row metadata following sorted rows, RAW vs formula writes, protected ranges, uploads, restricted sharing, the change
list). Delete that folder afterwards.

## 9. Troubleshooting

| Message | Cause / fix |
|---|---|
| 404 `FEATURE_DISABLED` | `GOOGLE_WORKSPACE_ENABLED` is not `true` on this instance |
| 503 `GOOGLE_NOT_CONFIGURED` | the key variable is missing or is not a base64 JSON key |
| 400 `SHARED_DRIVE_NOT_ACCESSIBLE` | wrong id, or the service account is not a member of the Shared Drive |
| 403 `DATA_PROTECTION_REVIEW_PENDING` | production instance without `GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED=true` |
| 409 `SHEET_EXISTS` | a spreadsheet for that examination, year and round exists already |
| spreadsheet `FAILED` | its `lastError` says what Google answered; fix it, then **Regenerate** (the same file is reused) |
| 502 `GOOGLE_REQUEST_FAILED` | Google refused or failed; nothing changed in the LMS; retry |

Google API calls are retried automatically on 429 and 5xx with exponential backoff.
