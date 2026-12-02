# Google Workspace integration — data-protection requirements

**Status: awaiting ROF's legal and data-protection review. This document does not claim legal compliance.** It lists
what Rwanda's Law No. 058/2021 of 13/10/2021 relating to the protection of personal data and privacy (the "DPP Law")
and its supervisory authority (NCSA, Data Protection and Privacy Office) are likely to require for this integration, so
that ROF's legal adviser can confirm, correct and complete it. Article references must be verified against the
official text before they are relied on.

## What the integration processes

| Data | Where it goes | Who sees it |
|---|---|---|
| Student identity: LMS id, name, school, level (S1–S6), gender | Google Sheets in the ROF Shared Drive | ROF Shared Drive members; collaborators of that spreadsheet |
| Question marks, totals, marking status | the same spreadsheets | the same |
| Camp selection, selection remarks, remarks | the same spreadsheets | the same |
| Examination papers (copies of the students' answer pages) | PDFs in the round's papers folder | Shared Drive members; that spreadsheet's collaborators |

Most students are **children** (secondary school). Google stores this data on servers that may be **outside Rwanda**.
Collaborators may be **outside ROF** and use personal Google accounts.

## Requirements to settle before real data is used

1. **Legal basis for processing** (DPP Law, lawful processing): document the basis for using student data for
   examination administration and camp selection, and whether it covers sharing with external collaborators.
2. **Children's data and parental consent**: the DPP Law has specific rules for personal data of children (persons
   under 16 in the Law's definitions — verify); determine whether consent of a parent or guardian is required for this
   processing, how it is obtained and recorded, and how it is withdrawn.
3. **Registration with the supervisory authority**: confirm ROF's registration as a data controller with NCSA and that
   this processing (and Google as processor) is covered.
4. **Storage outside Rwanda / cross-border transfer**: the DPP Law restricts storing personal data outside Rwanda
   unless the controller holds a valid authorisation from the supervisory authority (verify the exact article and
   procedure). Determine whether ROF needs that authorisation for Google Workspace, or a data-residency arrangement.
5. **Processor agreement**: Google Workspace's Cloud Data Processing Addendum must be accepted for the ROF Workspace
   account; confirm it meets the DPP Law's controller–processor requirements.
6. **External collaborators**: written confidentiality undertakings; access only to the spreadsheets of their task
   (the LMS enforces per-spreadsheet sharing); preference for ROF-managed accounts over personal accounts; a named ROF
   owner for each collaborator; removal of access when the task ends (the LMS can revoke all access at once).
7. **Data minimisation**: the spreadsheets carry no contact details, dates of birth, guardian data or bank details.
   Decide whether names are necessary for each collaborator group (marking may not need them).
8. **Retention and deletion**: a retention period per year/round for spreadsheets and paper copies in Drive, and who
   deletes them. Disconnecting the integration does **not** delete Drive files.
9. **Security and access control**: restricted sharing only (no "anyone with the link"), Shared Drive membership kept
   to a few administrators, 2-step verification for every ROF account and recommended for collaborators, Drive audit
   logs retained, the service account key held only in Render secrets.
10. **Data-subject rights**: how a student or parent's request to access, correct or delete data reaches the Drive
    copies as well as the LMS.
11. **Breach response**: who is notified, and within what time limit, if a spreadsheet or paper is shared wrongly.

## How the LMS enforces the decision

- On any instance running with `NODE_ENV=production`, creating spreadsheets, copying papers and adding collaborators
  are refused (403 `DATA_PROTECTION_REVIEW_PENDING`) until `GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED=true` is set.
  Development and test instances are expected to hold dummy data only.
- Every connection, spreadsheet, collaborator change and synchronised change is in the LMS audit log.
- Edits by people Google cannot identify reliably are never attributed to a named person.

## Sign-off

| Item | Decision | By | Date |
|---|---|---|---|
| Legal basis | | | |
| Parental consent | | | |
| Registration / authorisation for storage outside Rwanda | | | |
| Processor agreement | | | |
| External collaborators allowed (who, which accounts) | | | |
| Retention period | | | |
| `GOOGLE_WORKSPACE_DATA_PROTECTION_APPROVED=true` on production | | | |
