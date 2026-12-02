# Google Workspace integration — examination papers in Google Drive (stage 2)

The students' papers already live in the LMS (answer pages in LMS storage, one `TestAnswerPage` and `FileObject` per
page, versions in `TestSubmissionVersion`). The integration puts a **working copy** of each paper into the round's
`Student Papers` folder so collaborators can open it from the spreadsheet without an LMS account.

**The original is never moved, changed, replaced or deleted.** The copier only reads the stored bytes and checks
each page against its recorded SHA-256 before using it.

## What is copied

- For every paper of the spreadsheet's examination: its **current version**, merged into one PDF —
  a cover line `Paper <public code> - version <n>`, the typed answer if any, then every answer page in page order
  (PDF pages as they are, JPEG and PNG photos fitted to A4).
- File name: `<public code> v<version>.pdf` — the public code, never the student's name (the spreadsheet row says
  whose paper it is).
- Pages in WebP, GIF or HEIC cannot be combined by the PDF library: such a paper is **SKIPPED** with the reason (open it
  in the LMS); nothing incomplete is uploaded.

## Traceability

Each copy is a `GoogleDrivePaperCopy` row: spreadsheet, paper (`submissionId`), version (`versionId`, number), public
code, the original page files (`pageFileIds`), `sourceSha256` (over the pages' SHA-256 and the typed answer), the
uploaded PDF's `pdfSha256`, the Drive file id and URL, status, attempts and last error. The Drive file also carries
`appProperties` `rofPaperCopy`, `rofSubmissionId`, `rofVersionId`, so a file can always be traced back from Drive.

## When copies are made

| Event | What happens |
|---|---|
| **Backfill** (spreadsheet → Papers → Copy papers) | every submitted paper is recorded and copied in the background |
| A new paper is submitted | the worker (every 2 minutes) records and copies it |
| A paper is replaced (new version) | a new `… v2.pdf` is uploaded; the older copy is marked `SUPERSEDED` and **kept** in Drive; the link moves to the new version |
| The same content again | reused, never uploaded twice |
| The server stops after uploading but before recording | the next run finds the uploaded file by its `appProperties` and records it (no duplicate) |
| Google fails (429, 5xx, network) | the call is retried at once (backoff); then the copy is `FAILED` with the reason and retried automatically after 1, 2, 4 … 32 minutes (6 attempts); a Super Administrator can **Retry** |
| A Drive copy is deleted | **Reconcile links** checks every copy, copies again what is missing and rewrites the links |

The worker needs `WORKERS_ENABLED` not `false`. Papers are copied only for **active** spreadsheets, only while
Google Workspace is connected, and never on a production instance before the data-protection review.

## Who can open the papers

The papers folder is shared (Viewer) with that spreadsheet's collaborators only, by name — never "anyone with the
link". Individual files carry no sharing of their own: access comes from the folder, and removing a collaborator
removes it. Shared Drive members (ROF administrators) see every folder.

## Limits

- The combined PDF of one paper must be under 80 MB; a larger one is `FAILED` with the reason.
- Copies are made one at a time (memory on the Render instance stays small).
