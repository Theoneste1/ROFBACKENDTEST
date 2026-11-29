-- Decimal marks (owner 2026-11-29): the marks a marker GIVES may have up to two decimals (7.25). The maxima of tests and
-- questions stay whole numbers (Test.maxMarks, TestQuestion.maxMarks unchanged).
--
-- Nine columns change from integer to numeric(7,2). Widening only: every existing whole value is kept exactly (12 → 12.00);
-- CHECK constraints (>= 0, IS DISTINCT FROM) and the question-marking triggers and functions compare and add these
-- columns as numbers, so none needs to change (no trigger names these columns in a column list or WHEN clause, no view or
-- index uses them). Each ALTER rewrites its table under a short exclusive lock (small tables).
-- Rollback: docs/migrations/20270107000000_decimal_marks.rollback.sql (refuses while any mark has decimals).

ALTER TABLE "TestMarking"            ALTER COLUMN "totalMarks" TYPE numeric(7,2);
ALTER TABLE "TestMarkingScore"       ALTER COLUMN "marks"      TYPE numeric(7,2);
ALTER TABLE "TestMarkChange"         ALTER COLUMN "oldMarks"   TYPE numeric(7,2),
                                     ALTER COLUMN "newMarks"   TYPE numeric(7,2);
ALTER TABLE "TestQuestionAssessment" ALTER COLUMN "marks"      TYPE numeric(7,2);
ALTER TABLE "TestAssessmentVersion"  ALTER COLUMN "marks"      TYPE numeric(7,2);
ALTER TABLE "TestMarkDraftChange"    ALTER COLUMN "oldMarks"   TYPE numeric(7,2),
                                     ALTER COLUMN "newMarks"   TYPE numeric(7,2);
ALTER TABLE "TestQuestionDecision"   ALTER COLUMN "marks"      TYPE numeric(7,2);
