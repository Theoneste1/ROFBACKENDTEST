-- Suspected to Cheat / Coming to Camp (flags-2027) release pre-check (BEFORE `prisma migrate deploy` of
-- 20270113000000_submission_flags; owner 2026-11-30): READ ONLY.
--
--   node scripts/release/rehearsal.mjs precheck --release flags-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/flags-2027-precheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Lines marked "MUST" have to hold;
-- "compare" lines are compared with flags-2027-postcheck.sql right after the migration.

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: profiles-2027 applied; nothing from 20270113000000 on; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270112000000_student_public_profiles'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS profiles_applied,
       count(*) FILTER (WHERE migration_name >= '20270113000000')                              AS flags_or_later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 0: the three new tables do not exist yet'
SELECT count(*) AS new_tables FROM information_schema.tables
 WHERE table_schema = 'public' AND table_name IN ('SubmissionFlag', 'MarksReportAccess', 'MarkChangeRequest');

\echo '== 3. compare: submissions, approved/published submissions, users (unchanged by the migration)'
SELECT (SELECT count(*) FROM "TestSubmission")                                             AS submissions,
       (SELECT count(*) FROM "TestSubmission" WHERE "status" IN ('APPROVED', 'PUBLISHED'))  AS approved_or_published,
       (SELECT count(*) FROM "User")                                                        AS users;

ROLLBACK;
