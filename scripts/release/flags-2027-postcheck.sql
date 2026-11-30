-- Suspected to Cheat / Coming to Camp (flags-2027) release post-check (AFTER `prisma migrate deploy` of
-- 20270113000000_submission_flags; owner 2026-11-30): READ ONLY.
--
--   node scripts/release/rehearsal.mjs postcheck --release flags-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/flags-2027-postcheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Lines marked "MUST" have to hold;
-- "compare" lines are compared with flags-2027-precheck.sql (section 3 must be equal).

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: the submission flags migration applied; nothing after it; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270113000000_submission_flags'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS flags_applied,
       count(*) FILTER (WHERE migration_name > '20270113000000_submission_flags')              AS later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 3, 0, 0, 0: the three tables exist and are empty (every paper Not assessed / Not decided; no coach access yet)'
SELECT (SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'
         AND table_name IN ('SubmissionFlag', 'MarksReportAccess', 'MarkChangeRequest')) AS new_tables,
       (SELECT count(*) FROM "SubmissionFlag") AS flag_rows,
       (SELECT count(*) FROM "MarksReportAccess") AS access_rows,
       (SELECT count(*) FROM "MarkChangeRequest") AS change_rows;

\echo '== 3. compare: submissions, approved/published submissions, users (unchanged by the migration)'
SELECT (SELECT count(*) FROM "TestSubmission")                                             AS submissions,
       (SELECT count(*) FROM "TestSubmission" WHERE "status" IN ('APPROVED', 'PUBLISHED'))  AS approved_or_published,
       (SELECT count(*) FROM "User")                                                        AS users;

ROLLBACK;
