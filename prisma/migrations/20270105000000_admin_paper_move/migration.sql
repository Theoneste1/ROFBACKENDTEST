-- Administrators move an answer to another test after its questions were prepared for marking (owner 2026-11-29).
-- An answer whose questions were only PREPARED (FIRST tasks NOT_STARTED, never taken by any coach: no claim, assessment,
-- event or decision) carries no marking work; moving it removes those untouched tasks, and the Head Coach prepares the
-- questions again in the correct test. Only inside an Administrator's move (transaction-local rof.admin_paper_move = 'on',
-- read through admin_paper_move_active(), set only by SubmissionReassignmentService). A task anyone took, marked or
-- decided stays undeletable (this guard, and the foreign keys of its claims, assessments, events and decisions).
-- No table, column or row changes. Rollback: docs/migrations/20270105000000_admin_paper_move.rollback.sql.

CREATE OR REPLACE FUNCTION admin_paper_move_active() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT coalesce(current_setting('rof.admin_paper_move', true), '') = 'on'
$$;

CREATE OR REPLACE FUNCTION test_question_task_guard() RETURNS trigger AS $$
DECLARE
  ok boolean;
  pair text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- The one exception: an Administrator moving the answer to another test removes the FIRST tasks nobody ever took
    -- (NOT_STARTED, never claimed). Any work on a task (a claim, an assessment, an event, a decision) also keeps it by its
    -- foreign keys, which restrict deletion.
    IF admin_paper_move_active() AND OLD."round" = 'FIRST' AND OLD."status" = 'NOT_STARTED' AND OLD."claimId" IS NULL
       AND OLD."holderId" IS NULL AND OLD."reservedForId" IS NULL THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'TestQuestionTask is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT EXISTS (SELECT 1 FROM "TestSubmission" s JOIN "Test" t ON t."id" = s."testId" JOIN "TestQuestion" q ON q."testId" = t."id"
                    WHERE s."id" = NEW."submissionId" AND q."id" = NEW."questionId" AND t."markingMode" = 'QUESTION') INTO ok;
    IF NOT ok THEN
      RAISE EXCEPTION 'TestQuestionTask: the question must belong to the paper''s test, in question marking' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."round" = 'SECOND' AND NOT EXISTS (
         SELECT 1 FROM "TestQuestionTask" f WHERE f."id" = NEW."firstTaskId" AND f."round" = 'FIRST'
            AND f."submissionId" = NEW."submissionId" AND f."questionId" = NEW."questionId") THEN
      RAISE EXCEPTION 'TestQuestionTask: a SECOND task belongs to the FIRST task of the same answer' USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" NOT IN ('NOT_STARTED', 'IN_PROGRESS') THEN
      RAISE EXCEPTION 'TestQuestionTask: created NOT_STARTED (or IN_PROGRESS by an assignment)' USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    IF (NEW."id", NEW."submissionId", NEW."questionId", NEW."round", NEW."cycle", NEW."firstTaskId", NEW."createdAt")
       IS DISTINCT FROM (OLD."id", OLD."submissionId", OLD."questionId", OLD."round", OLD."cycle", OLD."firstTaskId", OLD."createdAt") THEN
      RAISE EXCEPTION 'TestQuestionTask %: its identity never changes', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NEW."currentCycle" < OLD."currentCycle" OR NEW."currentCycle" > OLD."currentCycle" + 1 THEN
      RAISE EXCEPTION 'TestQuestionTask %: the cycle only goes up by one', OLD."id" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."status" IS DISTINCT FROM OLD."status" THEN
      pair := NEW."round"::text || ':' || OLD."status"::text || '>' || NEW."status"::text;
      IF pair NOT IN (
        'FIRST:NOT_STARTED>IN_PROGRESS', 'FIRST:IN_PROGRESS>NOT_STARTED', 'FIRST:IN_PROGRESS>SUBMITTED', 'FIRST:IN_PROGRESS>RETURNED',
        'FIRST:RETURNED>IN_PROGRESS', 'FIRST:SUBMITTED>UNDER_REVIEW', 'FIRST:UNDER_REVIEW>SUBMITTED',
        'FIRST:SUBMITTED>APPROVED', 'FIRST:UNDER_REVIEW>APPROVED', 'FIRST:SUBMITTED>RETURNED', 'FIRST:UNDER_REVIEW>RETURNED',
        'FIRST:SUBMITTED>AWAITING_SECOND', 'FIRST:UNDER_REVIEW>AWAITING_SECOND', 'FIRST:AWAITING_SECOND>APPROVED',
        'FIRST:AWAITING_SECOND>SUBMITTED', 'FIRST:APPROVED>RETURNED', 'FIRST:APPROVED>SUBMITTED',
        'SECOND:NOT_STARTED>IN_PROGRESS', 'SECOND:IN_PROGRESS>NOT_STARTED', 'SECOND:IN_PROGRESS>SUBMITTED', 'SECOND:IN_PROGRESS>RETURNED',
        'SECOND:RETURNED>IN_PROGRESS', 'SECOND:SUBMITTED>RETURNED', 'SECOND:SUBMITTED>CLOSED',
        'SECOND:NOT_STARTED>CANCELLED', 'SECOND:IN_PROGRESS>CANCELLED', 'SECOND:RETURNED>CANCELLED') THEN
        RAISE EXCEPTION 'TestQuestionTask %: % is not an allowed transition', OLD."id", pair USING ERRCODE = 'check_violation';
      END IF;
    END IF;
  END IF;
  IF NEW."round" = 'SECOND' AND NEW."holderId" IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW."holderId" IS DISTINCT FROM OLD."holderId")
     AND EXISTS (SELECT 1 FROM "TestQuestionAssessment" a WHERE a."taskId" = NEW."firstTaskId" AND a."markerId" = NEW."holderId") THEN
    RAISE EXCEPTION 'TestQuestionTask %: a first marker may not take the second assessment', NEW."id" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

