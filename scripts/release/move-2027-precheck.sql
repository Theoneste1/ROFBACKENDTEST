-- Move-2027 release pre-check (BEFORE `prisma migrate deploy` of 20270108000000_admin_paper_move: Administrators
-- move answers whose questions were only prepared; owner 2026-11-29): READ ONLY.
--
--   node scripts/release/rehearsal.mjs precheck --release move-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/move-2027-precheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Lines marked "MUST" have to hold;
-- "compare" lines are compared with move-2027-postcheck.sql right after the migration.

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: the decimal-2027 migration applied; nothing from 20270108000000 on; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270107000000_decimal_marks'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS decimal_applied,
       count(*) FILTER (WHERE migration_name >= '20270108000000')                              AS move_or_later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 0, 1: the helper does not exist yet; the task guard exists'
SELECT (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'admin_paper_move_active') AS helper,
       (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname = 'test_question_task_guard')                                                                     AS guards;

\echo '== 3. compare: tests, questions, submissions, markings and decisions, unchanged by the migration'
SELECT (SELECT count(*) FROM "Test")                 AS tests,
       (SELECT sum("maxMarks") FROM "Test")          AS test_max_total,
       (SELECT count(*) FROM "TestQuestion")         AS questions,
       (SELECT count(*) FROM "TestSubmission")       AS submissions,
       (SELECT count(*) FROM "TestMarking")          AS markings,
       (SELECT count(*) FROM "TestQuestionDecision") AS decisions,
       (SELECT count(*) FROM "TestQuestionTask")     AS question_tasks;

ROLLBACK;
