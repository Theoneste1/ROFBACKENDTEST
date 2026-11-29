-- Administrator test corrections (owner 2026-11-28): Administrators and Super Administrators correct a test at any stage,
-- including after marking has started. Marks are never rewritten: a change of a question's (or the test's) maximum after
-- marking adds NEW versions (an ADJUSTED question decision, a new COMPOSED or ADJUSTMENT final marking) with the marks
-- scaled proportionally, and keeps every earlier mark as history. Only the two structure guards change: the order and the
-- maximum of EXISTING questions, and the test maximum, may now change after marking started inside such a correction
-- (transaction-local rof.admin_mark_rescale = 'on', set only by TestCorrectionsService for an Administrator, read through
-- admin_mark_rescale_active()). Adding or removing a question once marking has started stays refused. No table, column
-- or row changes.
-- Rollback: docs/migrations/20270104000000_admin_test_corrections.rollback.sql (restores both functions as they were).

-- Inside an Administrator's correction transaction (TestCorrectionsService), and only there.
CREATE OR REPLACE FUNCTION admin_mark_rescale_active() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('rof.admin_mark_rescale', true), '') = 'on'
$$;

CREATE OR REPLACE FUNCTION test_question_structure_guard() RETURNS trigger AS $$
DECLARE
  tid text := CASE WHEN TG_OP = 'DELETE' THEN OLD."testId" ELSE NEW."testId" END;
  has_submissions boolean;
  correction boolean := coalesce(current_setting('rof.question_structure_correction', true), '') = 'on';
  rescale boolean := admin_mark_rescale_active();
  mode text;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW."testId" IS DISTINCT FROM OLD."testId" THEN
    RAISE EXCEPTION 'TestQuestion %: a question never moves to another test', OLD."id" USING ERRCODE = 'check_violation';
  END IF;
  SELECT EXISTS (SELECT 1 FROM "TestSubmission" s WHERE s."testId" = tid) INTO has_submissions;
  IF TG_OP <> 'UPDATE' OR (NEW."order", NEW."maxMarks") IS DISTINCT FROM (OLD."order", OLD."maxMarks") THEN
    -- An Administrator's rescale changes the order and maximum of existing questions, never their number.
    IF has_submissions AND NOT (rescale AND TG_OP = 'UPDATE') AND (NOT correction OR question_marking_started(tid)) THEN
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
     AND NOT admin_mark_rescale_active()
     AND (coalesce(current_setting('rof.question_structure_correction', true), '') <> 'on' OR question_marking_started(NEW."id")) THEN
    RAISE EXCEPTION 'Test %: its maximum is frozen once students have submitted', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;
