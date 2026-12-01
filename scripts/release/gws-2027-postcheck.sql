-- Google Workspace integration (gws-2027) release post-check (AFTER `prisma migrate deploy` of the five migrations
-- 20270114000000 … 20270118000000; owner decisions 2026-12-01): READ ONLY.
--
--   node scripts/release/rehearsal.mjs postcheck --release gws-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/gws-2027-postcheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Lines marked "MUST" have to hold;
-- "compare" lines are compared with gws-2027-precheck.sql (section 3 must be equal).

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 5, 0, 0: the five Google Workspace migrations applied; nothing after them; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name IN ('20270114000000_google_workspace', '20270115000000_google_drive_paper_copies', '20270116000000_google_sheet_sync', '20270117000000_mark_change_request_source', '20270118000000_student_change_requests')
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS gws_applied,
       count(*) FILTER (WHERE migration_name > '20270118000000_student_change_requests')       AS later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 11, 0, 0, 0, 0: the new tables exist; no connection, spreadsheet, camp selection or student request yet'
SELECT (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'
         AND table_name IN ('GoogleDriveFolder', 'GoogleDrivePaperCopy', 'GoogleEditorHint', 'GoogleSheet', 'GoogleSheetCollaborator', 'GoogleSheetRow', 'GoogleSyncChange', 'GoogleSyncRun', 'GoogleWorkspaceConnection', 'StudentChangeRequest', 'SubmissionCampSelection')) AS new_tables,
       (SELECT count(*) FROM "GoogleWorkspaceConnection") AS connections,
       (SELECT count(*) FROM "GoogleSheet") AS sheets,
       (SELECT count(*) FROM "SubmissionCampSelection") AS camp_selections,
       (SELECT count(*) FROM "StudentChangeRequest") AS student_requests;

\echo '== 3. compare: submissions, approved/published submissions, mark change requests, users (unchanged by the migrations)'
SELECT (SELECT count(*) FROM "TestSubmission")                                             AS submissions,
       (SELECT count(*) FROM "TestSubmission" WHERE "status" IN ('APPROVED', 'PUBLISHED'))  AS approved_or_published,
       (SELECT count(*) FROM "MarkChangeRequest")                                           AS mark_change_requests,
       (SELECT count(*) FROM "User")                                                        AS users;

\echo '== 4. MUST be 0: every existing mark change request is marked as made in the LMS'
SELECT count(*) AS not_lms FROM "MarkChangeRequest" WHERE "source" <> 'LMS';

ROLLBACK;
