-- Google Workspace integration (gws-2027) release pre-check (BEFORE `prisma migrate deploy` of the five migrations
-- 20270114000000 … 20270118000000; owner decisions 2026-12-01): READ ONLY.
--
--   node scripts/release/rehearsal.mjs precheck --release gws-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/gws-2027-precheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Lines marked "MUST" have to hold;
-- "compare" lines are compared with gws-2027-postcheck.sql right after the migrations.

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: flags-2027 applied; nothing from 20270114000000 on; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270113000000_submission_flags'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS flags_applied,
       count(*) FILTER (WHERE migration_name >= '20270114000000')                              AS gws_or_later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 0: none of the new tables exists yet'
SELECT count(*) AS new_tables FROM information_schema.tables
 WHERE table_schema = 'public' AND table_name IN ('GoogleDriveFolder', 'GoogleDrivePaperCopy', 'GoogleEditorHint', 'GoogleSheet', 'GoogleSheetCollaborator', 'GoogleSheetRow', 'GoogleSyncChange', 'GoogleSyncRun', 'GoogleWorkspaceConnection', 'StudentChangeRequest', 'SubmissionCampSelection');

\echo '== 3. compare: submissions, approved/published submissions, mark change requests, users (unchanged by the migrations)'
SELECT (SELECT count(*) FROM "TestSubmission")                                             AS submissions,
       (SELECT count(*) FROM "TestSubmission" WHERE "status" IN ('APPROVED', 'PUBLISHED'))  AS approved_or_published,
       (SELECT count(*) FROM "MarkChangeRequest")                                           AS mark_change_requests,
       (SELECT count(*) FROM "User")                                                        AS users;

ROLLBACK;
