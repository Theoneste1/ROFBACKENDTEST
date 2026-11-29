-- Coach paper move (coachmove-2027) release pre-check (BEFORE `prisma migrate deploy` of 20270109000000_coach_paper_move) (owner 2026-11-29): READ ONLY.
--
--   node scripts/release/rehearsal.mjs precheck --release coachmove-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/coachmove-2027-precheck.sql   (production, in the window)

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: the move-2027 migration applied; 20270109000000_coach_paper_move not yet; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270108000000_admin_paper_move'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS move_applied,
       count(*) FILTER (WHERE migration_name >= '20270109000000')                              AS coachmove_or_later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 4, 0: the four history guards allow deletion inside a paper move (not yet)'
SELECT (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('test_task_claim_guard', 'test_question_assessment_guard', 'question_marking_append_only', 'test_paper_access_guard')) AS guards,
       (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('test_task_claim_guard', 'test_question_assessment_guard', 'question_marking_append_only', 'test_paper_access_guard')
           AND prosrc LIKE '%admin_paper_move_active()%') AS allow_in_move;

\echo '== 3. compare: question tasks, claims, assessments, events, paper views and submissions, unchanged by the migration'
SELECT (SELECT count(*) FROM "TestQuestionTask")       AS tasks,
       (SELECT count(*) FROM "TestTaskClaim")          AS claims,
       (SELECT count(*) FROM "TestQuestionAssessment") AS assessments,
       (SELECT count(*) FROM "TestTaskEvent")          AS events,
       (SELECT count(*) FROM "TestPaperAccess")        AS paper_views,
       (SELECT count(*) FROM "TestSubmission")         AS submissions;

ROLLBACK;
