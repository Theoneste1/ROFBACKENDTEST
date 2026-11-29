-- Rollback for 20270104000000_admin_test_corrections (Administrator test corrections; owner 2026-11-28).
-- Run manually, with approval, after a backup, and after deploying the previous application release (the current code
-- sets rof.admin_mark_rescale to change maxima after marking started; the previous code never does).
--
-- It restores the two structure guards exactly as 20270101000100_question_marking defined them, then drops the helper
-- admin_mark_rescale_active() (the migration's marker). Nothing is lost: no
-- table, column or row was added by the migration. Marks rescaled meanwhile stay (they are ordinary ADJUSTED decisions
-- and COMPOSED / ADJUSTMENT markings, with their history), and the maxima stay as corrected.
--
-- Like the other rollbacks, this file does NOT edit Prisma's migration history. Afterwards:
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20270104000000_admin_test_corrections'
--     AND to_regproc('admin_mark_rescale_active') IS NULL;
-- (guarded: nothing is deleted while the helper still exists; not `prisma migrate resolve --rolled-back`; kit: rollback-history.)
BEGIN;

CREATE OR REPLACE FUNCTION test_question_structure_guard() RETURNS trigger AS $$
DECLARE
  tid text := CASE WHEN TG_OP = 'DELETE' THEN OLD."testId" ELSE NEW."testId" END;
  has_submissions boolean;
  correction boolean := coalesce(current_setting('rof.question_structure_correction', true), '') = 'on';
  mode text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."testId" IS DISTINCT FROM OLD."testId" THEN
    RAISE EXCEPTION 'TestQuestion %: a question never moves to another test', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  SELECT EXISTS (SELECT 1 FROM "TestSubmission" s WHERE s."testId" = tid) INTO has_submissions;
  IF TG_OP <> 'UPDATE' OR (NEW."order", NEW."maxMarks") IS DISTINCT FROM (OLD."order", OLD."maxMarks") THEN
    IF has_submissions AND (NOT correction OR question_marking_started(tid)) THEN
      RAISE EXCEPTION 'Test %: its questions (number, order, marks) are frozen once students have submitted', tid USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."prompt" IS DISTINCT FROM OLD."prompt" THEN
    SELECT t."markingMode"::text INTO mode FROM "Test" t WHERE t."id" = tid;
    IF mode = 'QUESTION' AND has_submissions AND coalesce(current_setting('rof.question_wording_correction', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Test %: in question marking a question''s wording is frozen once students have submitted', tid USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION test_max_marks_guard() RETURNS trigger AS $$
BEGIN
  IF NEW."maxMarks" IS DISTINCT FROM OLD."maxMarks"
     AND EXISTS (SELECT 1 FROM "TestSubmission" s WHERE s."testId" = NEW."id")
     AND (coalesce(current_setting('rof.question_structure_correction', true), '') <> 'on' OR question_marking_started(NEW."id")) THEN
    RAISE EXCEPTION 'Test %: its maximum is frozen once students have submitted', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP FUNCTION admin_mark_rescale_active();

COMMIT;
