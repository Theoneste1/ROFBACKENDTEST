# Google Workspace integration — pull requests

`gh` is not installed on this machine, so the PRs are not opened yet. Open each one from its link and paste its section.
Backend PRs are **stacked**: each one's base is the previous stage. When a stage is merged into `develop`, retarget the
next PR to `develop`. Nothing goes to `main`; no production migration; the feature is off until
`GOOGLE_WORKSPACE_ENABLED=true`.

**Status:** branches pushed; no PR opened, nothing merged. Awaiting review and approval before any PR is opened or merged.

**Merge order:** 1 → 2 → 3 → 4 → 5 (backend, each into `develop` in turn; after each merge, retarget the next PR to
`develop`), then 6 (frontend, into `develop`). Never into `main`.

| # | Repo | Source branch | Latest commit | Target |
|---|---|---|---|---|
| 1 | Theoneste1/ROFBACKENDTEST | `feat/gws-1-connection-sheets` | `f94a537` | `develop` |
| 2 | Theoneste1/ROFBACKENDTEST | `feat/gws-2-paper-copies` | `2991484` | `feat/gws-1-connection-sheets` (then `develop`) |
| 3 | Theoneste1/ROFBACKENDTEST | `feat/gws-3-sheet-sync` | `8fbf0f4` | `feat/gws-2-paper-copies` (then `develop`) |
| 4 | Theoneste1/ROFBACKENDTEST | `feat/gws-4-mark-requests` | `fa90d7c` | `feat/gws-3-sheet-sync` (then `develop`) |
| 5 | Theoneste1/ROFBACKENDTEST | `feat/gws-5-identity-queue` | `8904f26` | `feat/gws-4-mark-requests` (then `develop`) |
| 6 | Theoneste1/ROFFRONTENDTEST | `feat/gws-6-admin-dashboard` | `1098d1d` | `develop` |

Links to open each PR (when approved):

| # | Repo | Branch | Base | Open |
|---|---|---|---|---|
| 1 | backend | `feat/gws-1-connection-sheets` | `develop` | https://github.com/Theoneste1/ROFBACKENDTEST/compare/develop...feat/gws-1-connection-sheets?expand=1 |
| 2 | backend | `feat/gws-2-paper-copies` | stage 1 | https://github.com/Theoneste1/ROFBACKENDTEST/compare/feat/gws-1-connection-sheets...feat/gws-2-paper-copies?expand=1 |
| 3 | backend | `feat/gws-3-sheet-sync` | stage 2 | https://github.com/Theoneste1/ROFBACKENDTEST/compare/feat/gws-2-paper-copies...feat/gws-3-sheet-sync?expand=1 |
| 4 | backend | `feat/gws-4-mark-requests` | stage 3 | https://github.com/Theoneste1/ROFBACKENDTEST/compare/feat/gws-3-sheet-sync...feat/gws-4-mark-requests?expand=1 |
| 5 | backend | `feat/gws-5-identity-queue` | stage 4 | https://github.com/Theoneste1/ROFBACKENDTEST/compare/feat/gws-4-mark-requests...feat/gws-5-identity-queue?expand=1 |
| 6 | frontend | `feat/gws-6-admin-dashboard` | `develop` | https://github.com/Theoneste1/ROFFRONTENDTEST/compare/develop...feat/gws-6-admin-dashboard?expand=1 |

**Frontend note:** frontend `develop` was fast-forwarded to `main` on 2026-12-02 with the owner's approval
(`3588357 → 74afa45`, no force); PR 6 shows only its own commit.

**Regression evidence (all PRs):** backend unit 1,521/1,521; the five Google Workspace e2e suites 54/54 and the
marks-report e2e suite pass; release-kit tests 106/106; lint, typecheck, route coverage (614/614), API snapshot tests pass.
The complete e2e suite could not be finished on the local machine (embedded single-connection Postgres): 10 concurrency-heavy
suites time out there **on clean `develop` too** (54 failures on develop vs 65 on the branch, same files, mostly 30 s
timeouts and dropped connections) — CI with real PostgreSQL is the authority for those.

---

## PR 1 — feat(google-workspace): stage 1 — Shared Drive connection, spreadsheet generation, collaborators

**What:** Super Administrator routes `/api/v1/admin/google-workspace` (settings.manageSystem): connect / disconnect the ROF
Shared Drive (configurable folder template), spreadsheets per examination / year / round (stored on `GoogleSheet`; `Test`
unchanged), editable column groups, collaborators (Viewer / Commenter / Editor on one spreadsheet + Viewer on its papers
folder; restricted sharing, never "anyone with the link").

**How:** service-account REST client for Drive v3 / Sheets v4 (JWT signed with `node:crypto`, no new dependency), retries
429 / 5xx with exponential backoff. Rows generated from the marks report computation: one column per `TestQuestion`, approved
marks only, official total; values written RAW (no formula injection); hidden row id = `TestSubmission.id` + ROW developer
metadata (survives sorting); protected ranges per column group; folders and file idempotent (restart-safe).

**Migration:** `20270114000000_google_workspace` — additive (connection, folders, sheets, collaborators, row baselines,
`SubmissionCampSelection` six-stage camp status) + guarded rollback.

**Security:** credentials only in `GOOGLE_SERVICE_ACCOUNT_KEY_BASE64` (never in the DB, frontend, logs); production instances
refuse real student data until `GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED=true`; Super Administrators only; every action audited.

**Tests:** unit (layout rules, REST client: JWT signature, retries, error hygiene, sharing); e2e with an in-memory Google fake
(9). Guard specs, generated API docs and the approved API snapshot updated (additive).

**Limitations / setup:** real Google not exercised (no test credentials) — `scripts/google-workspace-live-check.ts` is ready;
docs `docs/google-workspace/SETUP.md`, `DATA-PROTECTION.md`.

## PR 2 — feat(google-workspace): stage 2 — working copies of examination papers in Google Drive

**What:** every paper's current version merged into one PDF (cover with the public code, typed answer, pages in order) and
uploaded to the round's "Student Papers" folder as `<public code> v<n>.pdf`; the Paper link column filled. Backfill,
automatic copying of new versions (worker every 2 min), versioning (old copy kept, link moves), duplicate prevention, retry
with backoff, unsupported formats skipped with the reason, link reconciliation.

**Originals:** only read (new `StorageService.read`), checked against their SHA-256; never moved, changed or deleted —
asserted byte-for-byte in the e2e test.

**Migration:** `20270115000000_google_drive_paper_copies` (one table, one enum) + guarded rollback.

**Fix included:** pdf-lib reads a pooled Node Buffer from offset 0; pages are copied into their own ArrayBuffer.

**Tests:** unit (PDF building) + e2e (9).

## PR 3 — feat(google-workspace): stage 3 — spreadsheet ↔ LMS synchronisation, six-stage camp selection

**What:** the backend reads each spreadsheet itself and compares every cell three ways (baseline, sheet, LMS). Camp status,
selection remarks and remarks are applied (version-checked); protected columns, switched-off groups and invalid values are
reverted with the reason; a cell changed on both sides is a CONFLICT (LMS kept, listed for resolution). Rows matched by id,
never row number. Deleted rows restored; unkeyed rows recorded. Idempotent (one record per edit), one run per sheet (DB lease),
retry with backoff. Detection: Drive change list (1 min), optional HMAC-signed Apps Script notice (public route; carries no
trusted data; 5-minute window, nonce replay protection), reconciliation (30 min), Sync now. Editor identity only when Google
verifies it (single ROF-domain editor). Camp selection also in the LMS: `GET/PUT /admin/camp-selection/:submissionId`.

**Migration:** `20270116000000_google_sheet_sync` + guarded rollback.

**Tests:** unit (three-way rule, idempotency keys, HMAC) + e2e (20 scenarios).

## PR 4 — feat(google-workspace): stage 4 — mark changes from a spreadsheet become pending requests

**What:** owner decision 2 — a Q1…Qn edit is validated and becomes a PENDING `MarkChangeRequest` (only for approved marks;
questions still in marking are refused). The subject's Head Coach or an Administrator approves / rejects
(`POST /admin/marks-reports/mark-changes/:id/approve|reject`); approval re-checks the approved mark (409 if it changed) and
applies it through the same code as a marks-report correction (refactored into one shared `adjust()`), history kept, totals
in exact hundredths. The existing coach correction behaves exactly as before (its e2e suite passes unchanged).

**Fix included:** numeric cells are read without rounding (5.555 is refused, not rounded into 5.56).

**Migration:** `20270117000000_mark_change_request_source` (3 columns, existing rows `source = LMS`) + guarded rollback.

**Tests:** e2e in both marking modes (9).

## PR 5 — feat(google-workspace): stage 5 — student details and new students go to an Administrator approval queue; gws-2027 release kit

**What:** owner decisions 4 and 5 — name, school, level and gender edits, and new rows, become PENDING
`StudentChangeRequest`s. Administrators decide (`/admin/student-change-requests`, users.manage; ADMIN / SUPER_ADMIN only).
Approval goes through `UsersService.update` (a school change is a claim in the affiliation workflow, never a direct
`schoolId`) or, for a new student, `UserProvisioningService.invite` (e-mail required, duplicates must be confirmed).

**Fix included:** key-order-independent JSON comparison (jsonb reorders keys).

**Release kit:** `gws-2027` (all five migrations) in `scripts/release/releases.mjs` with read-only pre/post-check SQL; older
releases' runner tests updated; `docs/operations/RELEASE-GWS-2027.md`. **Not approved for production.**

**Migration:** `20270118000000_student_change_requests` + guarded rollback.

**Tests:** e2e (7); release-kit tests 106/106.

## PR 6 — feat(google-workspace): stage 6 — Google Workspace administration pages (frontend)

**What:** `/admin/google-workspace` (Super Administrators: totals, alerts, connection, spreadsheets with columns,
collaborators, papers, runs; changes & conflicts with resolution), `/admin/student-requests` (Administrators), Approve /
Reject for spreadsheet mark requests in the marks report's Mark changes panel (Head Coaches and Administrators). Navigation,
help topics, capability `googleWorkspace`.

**Tests:** unit (visibility, labels, form checks); typecheck, lint, production build. Browser check against the real backend
on a scratch database with dummy data: no horizontal overflow at 390 px and 1440 px on every page and panel.

**Known:** `tests/pdf-worker.test.mjs` fails on this machine on clean `main` too (pre-existing, unrelated).
