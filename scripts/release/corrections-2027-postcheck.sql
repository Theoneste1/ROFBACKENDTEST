-- Corrections-2027 release post-check (AFTER `prisma migrate deploy` of 20270104000000_admin_test_corrections:
-- Administrators correct a test at any stage; owner 2026-11-28): READ ONLY.
--
--   node scripts/release/rehearsal.mjs postcheck --release corrections-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/corrections-2027-postcheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Lines marked "MUST" have to hold;
-- "compare" lines are compared with corrections-2027-precheck.sql (section 3 must be equal).

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: the corrections migration applied; nothing after it; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270104000000_admin_test_corrections'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS corrections_applied,
       count(*) FILTER (WHERE migration_name > '20270104000000_admin_test_corrections')       AS later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 1, 2: the helper exists; the two guards exist (re-created)'
SELECT (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'admin_mark_rescale_active') AS helper,
       (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('test_question_structure_guard', 'test_max_marks_guard'))                                    AS guards;

\echo '== 3. compare: tests, questions, submissions, markings and decisions, unchanged by the migration'
SELECT (SELECT count(*) FROM "Test")                 AS tests,
       (SELECT sum("maxMarks") FROM "Test")          AS test_max_total,
       (SELECT count(*) FROM "TestQuestion")         AS questions,
       (SELECT count(*) FROM "TestSubmission")       AS submissions,
       (SELECT count(*) FROM "TestMarking")          AS markings,
       (SELECT count(*) FROM "TestQuestionDecision") AS decisions;

ROLLBACK;
