-- Coaches move a wrongly sent paper (owner 2026-11-29, before it is marked). The coach has OPENED a question of it (a claim,
-- an empty assessment, events, the coach's paper views), so that empty history is removed with the untouched tasks —
-- only inside a paper move (rof.admin_paper_move, helper admin_paper_move_active() from 20270108000000). An assessment only
-- when it has no marks and is DRAFT or ABANDONED; versions, draft changes and decisions still keep everything (their
-- guards and foreign keys). Nothing is created; four guards are re-created. Rollback:
-- docs/migrations/20270109000000_coach_paper_move.rollback.sql (restores the four exactly).

CREATE OR REPLACE FUNCTION test_task_claim_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Owner 2026-11-29: a paper sent to the wrong test, opened by a coach but never marked, moves with its empty history
    -- removed (inside the move only; the move is audited with what was removed).
    IF admin_paper_move_active() THEN RETURN OLD; END IF;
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
    -- Only an EMPTY assessment (no marks; draft or abandoned) inside a paper move; versions and draft changes keep any
    -- other by their foreign keys.
    IF admin_paper_move_active() AND OLD."marks" IS NULL AND OLD."status" IN ('DRAFT', 'ABANDONED') THEN RETURN OLD; END IF;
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
    -- The events of untouched questions removed by a paper move (inside the move only).
    IF TG_TABLE_NAME = 'TestTaskEvent' AND admin_paper_move_active() THEN RETURN OLD; END IF;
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
    -- The coach's paper views of a removed claim (inside a paper move only); staff views stay.
    IF TG_TABLE_NAME = 'TestPaperAccess' AND admin_paper_move_active() THEN RETURN OLD; END IF;
    RAISE EXCEPTION '% is never deleted', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF (to_jsonb(NEW) - 'count' - 'lastAt') IS DISTINCT FROM (to_jsonb(OLD) - 'count' - 'lastAt') OR NEW."count" < OLD."count" THEN
    RAISE EXCEPTION '%: only the count and the last time change', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;
