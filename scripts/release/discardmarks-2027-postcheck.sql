-- Discard wrong-test marks on a move (discardmarks-2027) release post-check (AFTER `prisma migrate deploy` of 20270110000000_move_discards_marks) (owner 2026-11-29): READ ONLY.
--
--   node scripts/release/rehearsal.mjs postcheck --release discardmarks-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/discardmarks-2027-postcheck.sql   (production, in the window)

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 1, 0: the coachmove-2027 and 20270110000000_move_discards_marks migrations applied; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270109000000_coach_paper_move'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS coachmove_applied,
       count(*) FILTER (WHERE migration_name >= '20270110000000')                              AS discardmarks_or_later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 6, 3: the six guards exist; the decision, marking and score guards now allow deletion inside a paper move only'
SELECT (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('test_question_task_guard', 'test_question_assessment_guard', 'question_marking_append_only',
                           'test_question_decision_guard', 'test_marking_guard', 'test_marking_score_guard')) AS guards,
       (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('test_question_decision_guard', 'test_marking_guard', 'test_marking_score_guard')
           AND prosrc LIKE '%admin_paper_move_active()%') AS new_allow_in_move;

\echo '== 3. compare: question tasks, assessments, versions, draft changes, decisions, markings, scores and submissions (MUST equal the pre-check: the migration changes no row)'
SELECT (SELECT count(*) FROM "TestQuestionTask")       AS tasks,
       (SELECT count(*) FROM "TestQuestionAssessment") AS assessments,
       (SELECT count(*) FROM "TestAssessmentVersion")  AS versions,
       (SELECT count(*) FROM "TestMarkDraftChange")    AS draft_changes,
       (SELECT count(*) FROM "TestQuestionDecision")   AS decisions,
       (SELECT count(*) FROM "TestMarking")            AS markings,
       (SELECT count(*) FROM "TestMarkingScore")       AS scores,
       (SELECT count(*) FROM "TestSubmission")         AS submissions;

ROLLBACK;
