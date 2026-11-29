-- Rollback for 20270108000000_admin_paper_move (owner 2026-11-29).
-- Run manually, with approval, after a backup, and after deploying the previous application release (the current code sets
-- rof.admin_paper_move to remove untouched tasks when an Administrator moves an answer).
--
-- It restores test_question_task_guard exactly as 20270101000100_question_marking defined it (tasks are never deleted)
-- and drops the helper admin_paper_move_active() (the migration's marker). Nothing is lost: answers moved meanwhile stay
-- moved (their untouched tasks were removed then; the audit log records it).
--
-- Like the other rollbacks, this file does NOT edit Prisma's migration history. Afterwards:
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20270108000000_admin_paper_move'
--     AND to_regproc('admin_paper_move_active') IS NULL;
BEGIN;

CREATE OR REPLACE FUNCTION test_question_task_guard() RETURNS trigger AS $$
DECLARE
  ok boolean;
  pair text;
BEGIN
  IF TG_OP = 'DELETE' THEN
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

-- The four history guards exactly as in 20270101000100_question_marking (no deletion at all).
CREATE OR REPLACE FUNCTION test_task_claim_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'TestTaskClaim is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW."id", NEW."taskId", NEW."coachId", NEW."method", NEW."claimedAt") IS DISTINCT FROM (OLD."id", OLD."taskId", OLD."coachId", OLD."method", OLD."claimedAt")
     OR (OLD."endedAt" IS NOT NULL AND ((NEW."endedAt", NEW."endReason", NEW."lastActiveAt") IS DISTINCT FROM (OLD."endedAt", OLD."endReason", OLD."lastActiveAt")
         OR (NEW."endedById" IS DISTINCT FROM OLD."endedById" AND NEW."endedById" IS NOT NULL))) THEN
    RAISE EXCEPTION 'TestTaskClaim %: only ending and activity are recorded', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION test_question_assessment_guard() RETURNS trigger AS $$
DECLARE
  tk record;
  max_marks integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'TestQuestionAssessment is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT t."status"::text AS status, t."claimId", t."holderId", q."maxMarks" INTO tk
    FROM "TestQuestionTask" t JOIN "TestQuestion" q ON q."id" = t."questionId" WHERE t."id" = NEW."taskId";
  IF TG_OP = 'INSERT' THEN
    IF tk.status <> 'IN_PROGRESS' OR tk."claimId" IS DISTINCT FROM NEW."openedByClaimId" OR tk."holderId" IS DISTINCT FROM NEW."markerId"
       OR NEW."status" <> 'DRAFT' OR NEW."marks" IS NOT NULL THEN
      RAISE EXCEPTION 'TestQuestionAssessment: a new assessment is empty and belongs to the task''s current claim and holder' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW."id", NEW."taskId", NEW."markerId", NEW."openedByClaimId", NEW."createdAt", NEW."guideFileId", NEW."promptVersion")
     IS DISTINCT FROM (OLD."id", OLD."taskId", OLD."markerId", OLD."openedByClaimId", OLD."createdAt", OLD."guideFileId", OLD."promptVersion") THEN
    RAISE EXCEPTION 'TestQuestionAssessment %: its identity never changes', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (NEW."marks", NEW."comment") IS DISTINCT FROM (OLD."marks", OLD."comment") THEN
    IF OLD."status" NOT IN ('DRAFT', 'RETURNED') OR NEW."status" NOT IN ('DRAFT', 'RETURNED', 'SUBMITTED')
       OR tk.status <> 'IN_PROGRESS' OR tk."holderId" IS DISTINCT FROM OLD."markerId" THEN
      RAISE EXCEPTION 'TestQuestionAssessment %: only its marker, holding the task, may change its marks', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF OLD."status" IN ('ABANDONED', 'SUPERSEDED') AND NEW."status" IS DISTINCT FROM OLD."status" THEN
    RAISE EXCEPTION 'TestQuestionAssessment %: an abandoned or superseded assessment never reopens', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NEW."marks" IS NOT NULL AND NEW."marks" > tk."maxMarks" THEN
    RAISE EXCEPTION 'TestQuestionAssessment: % marks exceed the question''s maximum of %', NEW."marks", tk."maxMarks" USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION question_marking_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- an actor column may become NULL (account deleted); nothing else changes (jsonb: no per-table field references)
  IF TG_TABLE_NAME IN ('TestMarkDraftChange', 'TestTaskEvent')
     AND (to_jsonb(NEW) - 'actorId') = (to_jsonb(OLD) - 'actorId')
     AND to_jsonb(NEW) -> 'actorId' = 'null'::jsonb THEN RETURN NEW; END IF;
  IF TG_TABLE_NAME = 'TestQuestionPromptHistory'
     AND (to_jsonb(NEW) - 'changedById') = (to_jsonb(OLD) - 'changedById')
     AND to_jsonb(NEW) -> 'changedById' = 'null'::jsonb THEN RETURN NEW; END IF;
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION test_paper_access_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% is never deleted', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - 'count' - 'lastAt') IS DISTINCT FROM (to_jsonb(OLD) - 'count' - 'lastAt') OR NEW."count" < OLD."count" THEN
    RAISE EXCEPTION '%: only the count and the last time change', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP FUNCTION admin_paper_move_active();

COMMIT;
