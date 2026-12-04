# Google Workspace integration — student details and new students (stage 5)

Owner decisions 4 and 5 (2026-12-01): collaborators may **propose** corrections of a student's name, school, school
code, level and gender, and **propose new students**. Nothing is applied from the spreadsheet; an Administrator
approves or rejects every proposal in the LMS.

## Corrections of an existing student

| Column | Accepted values | On approval |
|---|---|---|
| Student name | first name(s) and last name (the last word is the last name) | the account's name (UsersService) |
| School code | an existing, active school's 6-digit code | a school change through the **student–school affiliation workflow**: a new PENDING claim, verified as any other |
| School name | the exact name of one active school (if several schools share it, the code is required) | as above |
| Level | S1 … S6 | the grade, with the division and current-year enrolment (UsersService) |
| Gender | Female / Male | the account's gender |

- Invalid values are refused with the reason in the row's **Sync status**; the cell returns to the LMS value.
- A valid value becomes a `StudentChangeRequest` (PENDING) with the student's values at that moment; the cell returns
  to the LMS value and the row says it awaits an Administrator. A newer value replaces an older pending one; the same
  value again changes nothing.
- **Approval** is refused (409 `STUDENT_CHANGED_SINCE_REQUEST`) if the student's details changed in the LMS after the
  request was made. It runs exactly as an Administrator's edit of the account, with the same rules and audit entries.
  The school is never written directly: the affiliation workflow decides.

## New students

A row typed or pasted **below the data, without a row id**, is read as a proposed new student:

- required: name (first and last), an existing active school (code, or unique name), level S1 … S6; gender optional;
- possible duplicates are listed (students with the same first and last name, any school);
- nothing is created. The row's **Sync status** says it was sent for approval, or why it was refused.

**Approval** (Administrators): the student's **e-mail is required** — the account is created by invitation (the
student sets a password from the e-mail; the school is a PENDING claim; the account joins the spreadsheet's
programme). When duplicates were listed, the Administrator must confirm "not a duplicate" (otherwise 409
`POSSIBLE_DUPLICATE`), or reject the request. The new student has no submission for the examination, so the row is
not tied to the LMS: delete it from the spreadsheet once handled.

## Where to decide

`GET /api/v1/admin/student-change-requests?status=PENDING` (Administrators and Super Administrators; `users.manage`).
`POST …/:id/approve` (optional note; e-mail, username and duplicate confirmation for new students) and
`POST …/:id/reject` (reason required). Head Coaches, Coaches and collaborators cannot decide. Every proposal and
decision is audited (`STUDENT_CHANGE_REQUESTED`, `STUDENT_CHANGE_APPROVED`, `STUDENT_CHANGE_REJECTED`).
