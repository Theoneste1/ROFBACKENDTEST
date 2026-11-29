-- Rollback for 20270107000000_decimal_marks (decimal marks; owner 2026-11-29).
-- Run manually, with approval, after a backup, and after deploying the previous application release (the current code
-- accepts marks with two decimals; the previous code only whole marks).
--
-- GUARDED: it refuses (and changes nothing) while ANY of the nine columns holds a mark with decimals — turning 7.25 into an
-- integer would silently change a student's mark. Such marks must first be corrected by the owner's decision (an
-- Administrator correction with a reason, which keeps the history); the rollback never rounds.
-- Otherwise every column returns to integer with exactly the same values (12.00 → 12).
--
-- Like the other rollbacks, this file does NOT edit Prisma's migration history. Afterwards:
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20270107000000_decimal_marks';
-- (not `prisma migrate resolve --rolled-back`; kit: rollback-history.)
BEGIN;

DO $$
DECLARE
  n bigint;
BEGIN
  SELECT (SELECT count(*) FROM "TestMarking"            WHERE "totalMarks" <> trunc("totalMarks"))
       + (SELECT count(*) FROM "TestMarkingScore"       WHERE "marks"      <> trunc("marks"))
       + (SELECT count(*) FROM "TestMarkChange"         WHERE "oldMarks" <> trunc("oldMarks") OR "newMarks" <> trunc("newMarks"))
       + (SELECT count(*) FROM "TestQuestionAssessment" WHERE "marks"      <> trunc("marks"))
       + (SELECT count(*) FROM "TestAssessmentVersion"  WHERE "marks"      <> trunc("marks"))
       + (SELECT count(*) FROM "TestMarkDraftChange"    WHERE "oldMarks" <> trunc("oldMarks") OR "newMarks" <> trunc("newMarks"))
       + (SELECT count(*) FROM "TestQuestionDecision"   WHERE "marks"      <> trunc("marks"))
    INTO n;
  IF n > 0 THEN
    RAISE EXCEPTION 'Rollback refused: % row(s) hold marks with decimals; converting them to whole numbers would change students'' marks.', n
      USING ERRCODE = 'check_violation';
  END IF;
END
$$;

ALTER TABLE "TestMarking"            ALTER COLUMN "totalMarks" TYPE integer USING "totalMarks"::integer;
ALTER TABLE "TestMarkingScore"       ALTER COLUMN "marks"      TYPE integer USING "marks"::integer;
ALTER TABLE "TestMarkChange"         ALTER COLUMN "oldMarks"   TYPE integer USING "oldMarks"::integer,
                                     ALTER COLUMN "newMarks"   TYPE integer USING "newMarks"::integer;
ALTER TABLE "TestQuestionAssessment" ALTER COLUMN "marks"      TYPE integer USING "marks"::integer;
ALTER TABLE "TestAssessmentVersion"  ALTER COLUMN "marks"      TYPE integer USING "marks"::integer;
ALTER TABLE "TestMarkDraftChange"    ALTER COLUMN "oldMarks"   TYPE integer USING "oldMarks"::integer,
                                     ALTER COLUMN "newMarks"   TYPE integer USING "newMarks"::integer;
ALTER TABLE "TestQuestionDecision"   ALTER COLUMN "marks"      TYPE integer USING "marks"::integer;

COMMIT;
