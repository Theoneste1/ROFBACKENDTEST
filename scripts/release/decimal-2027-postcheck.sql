-- Decimal marks (decimal-2027) release post-check (AFTER `prisma migrate deploy` of 20270107000000_decimal_marks: marks
-- given may have two decimals; owner 2026-11-29): READ ONLY.
--
--   node scripts/release/rehearsal.mjs postcheck --release decimal-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/decimal-2027-postcheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Lines marked "MUST" have to hold;
-- "compare" lines are compared with decimal-2027-precheck.sql (section 3 must be equal).

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: the decimal marks migration applied; nothing after it; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270107000000_decimal_marks'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS decimal_applied,
       count(*) FILTER (WHERE migration_name > '20270107000000_decimal_marks')                 AS later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 0, 9: the nine marks columns are numeric(7,2) now'
SELECT count(*) FILTER (WHERE data_type = 'integer') AS integer_columns,
       count(*) FILTER (WHERE data_type = 'numeric') AS numeric_columns
  FROM information_schema.columns
 WHERE table_schema = 'public'
   AND (table_name, column_name) IN (('TestMarking', 'totalMarks'), ('TestMarkingScore', 'marks'), ('TestMarkChange', 'oldMarks'),
       ('TestMarkChange', 'newMarks'), ('TestQuestionAssessment', 'marks'), ('TestAssessmentVersion', 'marks'),
       ('TestMarkDraftChange', 'oldMarks'), ('TestMarkDraftChange', 'newMarks'), ('TestQuestionDecision', 'marks'));

\echo '== 3. compare: rows and sums of every marks column, unchanged by the migration'
SELECT (SELECT count(*) || ' / ' || coalesce(sum("totalMarks"), 0)::numeric(12,2) FROM "TestMarking")                                   AS markings,
       (SELECT count(*) || ' / ' || coalesce(sum("marks"), 0)::numeric(12,2) FROM "TestMarkingScore")                                    AS scores,
       (SELECT count(*) || ' / ' || coalesce(sum("oldMarks"), 0)::numeric(12,2) || ' / ' || coalesce(sum("newMarks"), 0)::numeric(12,2) FROM "TestMarkChange")      AS mark_changes,
       (SELECT count(*) || ' / ' || coalesce(sum("marks"), 0)::numeric(12,2) FROM "TestQuestionAssessment")                              AS assessments,
       (SELECT count(*) || ' / ' || coalesce(sum("marks"), 0)::numeric(12,2) FROM "TestAssessmentVersion")                               AS assessment_versions,
       (SELECT count(*) || ' / ' || coalesce(sum("oldMarks"), 0)::numeric(12,2) || ' / ' || coalesce(sum("newMarks"), 0)::numeric(12,2) FROM "TestMarkDraftChange") AS draft_changes,
       (SELECT count(*) || ' / ' || coalesce(sum("marks"), 0)::numeric(12,2) FROM "TestQuestionDecision")                                AS decisions;

ROLLBACK;
