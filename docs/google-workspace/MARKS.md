# Google Workspace integration — mark corrections from a spreadsheet (stage 4)

Owner decision 2 (2026-12-01): **every mark change that comes from Google Sheets is a pending request.** Nothing in
marking, results or rankings changes until a person with the authority decides in the LMS.

## What happens when someone types a mark in Q1 … Qn

1. The synchronisation reads the cell and validates it: a number from 0 to the question's maximum, at most two
   decimals (`7.25`). Text, formulas, `11` on a question out of 10, `5.555` are refused with the reason.
2. The LMS reads the question's **approved** mark (paper marking: the approved final marking; question marking: the
   current Head Coach decision).
   - **No approved mark yet** (not marked, under review, returned, awaiting second marking): refused — the question is
     still in the marking workflow, and corrections go through marking (coach assignments, Head Coach review, second
     marking are untouched).
   - **Approved**: a `MarkChangeRequest` is created with status **PENDING**, `source = GOOGLE_SHEET`, the spreadsheet,
     the original approved mark, the proposed mark, and the editor's identity only when Google verified it.
     A newer value for the same paper and question replaces (withdraws) an older pending one; the same value again
     changes nothing.
3. The cell goes back to the approved mark; the row's **Sync status** says "change of Q1 from 7 to 8.5 sent for
   approval". The spreadsheet's own totals are never read: the **Total marks** column is computed by the LMS
   (the marks report rules: shown only when every question is approved, exact hundredths).

## Deciding

`GET /api/v1/admin/marks-reports/mark-changes?status=PENDING` lists them (source, requester, old and new marks).

| Who | May decide |
|---|---|
| Head Coach | requests for papers of the subjects they head |
| Administrator / Super Administrator | every request |
| Coach, Teacher, Student | no |

- **Approve** (`POST …/mark-changes/:id/approve`, optional note): applied exactly like a correction from the marks
  report — question marking: the approved decision is superseded by an `ADJUSTED` one and the final marking is
  recomposed; paper marking: a new `ADJUSTMENT` final marking, the change logged in `TestMarkChange`. Every earlier
  mark stays in the history. Refused (409 `MARK_CHANGED_SINCE_REQUEST`) when the approved mark is no longer the one the
  request started from — the decision would be based on an old mark.
- **Reject** (`POST …/mark-changes/:id/reject`, reason required): the approved mark stays.
- A published result changes only through an approval, as with any correction; the request says when the result is
  published.

Every request and decision is in the audit log (`MARK_CHANGE_REQUESTED`, `MARK_CHANGE_APPROVED`,
`MARK_CHANGE_REJECTED`). After an approval the examination's spreadsheets are marked for synchronisation and show the
new approved mark and total.
