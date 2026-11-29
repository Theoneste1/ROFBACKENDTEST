-- Moving a paper sent to the wrong test DISCARDS the marks given there (owner 2026-11-29: "Any coach discards + moves").
-- Those marks belong to the wrong test's questions; the move (coach or Administrator) records every one of them in its
-- audit entry before removing them. Inside a paper move only (rof.admin_paper_move, admin_paper_move_active() from
-- 20270108000000), six guards now also allow deleting the moved paper's question tasks (any state), assessments (with
-- marks), assessment versions, draft changes, decisions, and its COMPOSED final markings with their scores. Outside a
-- move nothing changes. No table, column or row changes; six functions are re-created.
-- Rollback: docs/migrations/20270110000000_move_discards_marks.rollback.sql (restores the six exactly).

CREATE OR REPLACE FUNCTION test_question_task_guard() RETURNS trigger AS $$
DECLARE
  ok boolean;
  pair text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- The one exception: an Administrator moving the answer to another test removes the FIRST tasks nobody ever took
    -- (NOT_STARTED, never claimed). Any work on a task (a claim, an assessment, an event, a decision) also keeps it by its
    -- foreign keys, which restrict deletion.
    -- Owner 2026-11-29 (20270110000000): inside a paper move (rof.admin_paper_move) every question task of the moved paper
    -- goes, whatever its state: its marks belong to the wrong test's questions (they are recorded in the move's audit).
    IF admin_paper_move_active() THEN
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

CREATE OR REPLACE FUNCTION test_question_assessment_guard() RETURNS trigger AS $$
DECLARE
  tk record;
  max_marks integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Only an EMPTY assessment (no marks; draft or abandoned) inside a paper move; versions and draft changes keep any
    -- other by their foreign keys.
    -- 20270110000000: inside a paper move any assessment of the moved paper goes (recorded in the move's audit).
    IF admin_paper_move_active() THEN RETURN OLD; END IF;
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
    -- 20270110000000: also the versions and draft changes of the moved paper's assessments (recorded in the move's audit).
    IF TG_TABLE_NAME IN ('TestTaskEvent', 'TestAssessmentVersion', 'TestMarkDraftChange') AND admin_paper_move_active() THEN RETURN OLD; END IF;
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

CREATE OR REPLACE FUNCTION test_question_decision_guard() RETURNS trigger AS $$
DECLARE
  first_task record;
  v record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- 20270110000000: the decisions of a paper moved to another test (inside the move only; recorded in its audit).
    IF admin_paper_move_active() THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'TestQuestionDecision is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- Allowed: superseding a current decision once; decidedById / supersededById becoming NULL (account deleted).
    IF (to_jsonb(NEW) - 'supersededAt' - 'supersededById' - 'supersedeReason' - 'decidedById')
       IS DISTINCT FROM (to_jsonb(OLD) - 'supersededAt' - 'supersededById' - 'supersedeReason' - 'decidedById')
       OR (NEW."decidedById" IS DISTINCT FROM OLD."decidedById" AND NEW."decidedById" IS NOT NULL)
       OR (OLD."supersededAt" IS NOT NULL AND (
             (NEW."supersededAt", NEW."supersedeReason") IS DISTINCT FROM (OLD."supersededAt", OLD."supersedeReason")
             OR (NEW."supersededById" IS DISTINCT FROM OLD."supersededById" AND NEW."supersededById" IS NOT NULL)))
       OR (OLD."supersededAt" IS NULL AND NEW."supersededAt" IS NULL AND NEW."supersededById" IS NOT NULL) THEN
      RAISE EXCEPTION 'TestQuestionDecision %: a decision is only superseded, once', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;
  SELECT t."id", t."round"::text AS round, q."maxMarks" INTO first_task
    FROM "TestQuestionTask" t JOIN "TestQuestion" q ON q."id" = t."questionId" WHERE t."id" = NEW."taskId";
  IF first_task.round <> 'FIRST' THEN
    RAISE EXCEPTION 'TestQuestionDecision: a decision belongs to the FIRST task' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."marks" > first_task."maxMarks" THEN
    RAISE EXCEPTION 'TestQuestionDecision: % marks exceed the question''s maximum of %', NEW."marks", first_task."maxMarks" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."supersededAt" IS NOT NULL THEN
    RAISE EXCEPTION 'TestQuestionDecision: created current only' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."sourceVersionId" IS NOT NULL THEN
    SELECT tv."marks", a."taskId", t."round"::text AS round, t."cycle", t."firstTaskId" INTO v
      FROM "TestAssessmentVersion" tv JOIN "TestQuestionAssessment" a ON a."id" = tv."assessmentId"
      JOIN "TestQuestionTask" t ON t."id" = a."taskId" WHERE tv."id" = NEW."sourceVersionId";
    IF v."marks" IS DISTINCT FROM NEW."marks" THEN
      RAISE EXCEPTION 'TestQuestionDecision: the marks must equal the source version''s (% vs %)', NEW."marks", v."marks" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."source" IN ('APPROVED_AS_MARKED', 'FIRST') AND v."taskId" <> NEW."taskId" THEN
      RAISE EXCEPTION 'TestQuestionDecision: % must come from the FIRST task''s assessment', NEW."source" USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."source" = 'SECOND' AND (v.round <> 'SECOND' OR v."firstTaskId" <> NEW."taskId" OR v."cycle" <> NEW."cycle") THEN
      RAISE EXCEPTION 'TestQuestionDecision: SECOND must come from that cycle''s second assessment' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION test_marking_guard() RETURNS trigger AS $$
DECLARE
  max_marks integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- 20270110000000: the COMPOSED (question-level) markings of a paper moved to another test, inside the move only.
    IF admin_paper_move_active() AND OLD."kind" = 'COMPOSED' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'TestMarking is never deleted' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (NEW."id", NEW."submissionId", NEW."kind", NEW."assignmentId", NEW."markerId", NEW."createdAt")
       IS DISTINCT FROM (OLD."id", OLD."submissionId", OLD."kind", OLD."assignmentId", OLD."markerId", OLD."createdAt") THEN
      RAISE EXCEPTION 'TestMarking %: its submission, kind, assignment and marker never change', OLD."id" USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF OLD."status" IN ('SUBMITTED', 'APPROVED')
       AND (NEW."totalMarks", NEW."comment", NEW."versionId") IS DISTINCT FROM (OLD."totalMarks", OLD."comment", OLD."versionId") THEN
      RAISE EXCEPTION 'TestMarking % is %: its marks are locked', OLD."id", OLD."status" USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;
  IF NEW."totalMarks" IS NOT NULL THEN
    SELECT t."maxMarks" INTO max_marks FROM "TestSubmission" s JOIN "Test" t ON t."id" = s."testId" WHERE s."id" = NEW."submissionId";
    IF NEW."totalMarks" > max_marks THEN
      RAISE EXCEPTION 'TestMarking %: % marks exceed the test''s maximum of %', NEW."id", NEW."totalMarks", max_marks USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION test_marking_score_guard() RETURNS trigger AS $$
DECLARE
  marking_status text;
  marking_test text;
  question_test text;
  question_max integer;
BEGIN
  -- 20270110000000: the scores of a COMPOSED marking removed by a paper move (inside the move only).
  IF TG_OP = 'DELETE' AND admin_paper_move_active()
     AND EXISTS (SELECT 1 FROM "TestMarking" m WHERE m."id" = OLD."markingId" AND m."kind" = 'COMPOSED') THEN
    RETURN OLD;
  END IF;
  SELECT m."status"::text, s."testId" INTO marking_status, marking_test
    FROM "TestMarking" m JOIN "TestSubmission" s ON s."id" = m."submissionId"
   WHERE m."id" = (CASE WHEN TG_OP = 'DELETE' THEN OLD."markingId" ELSE NEW."markingId" END);
  IF marking_status NOT IN ('DRAFT', 'RETURNED') THEN
    RAISE EXCEPTION 'TestMarking is %: its marks are locked', marking_status USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW."markingId", NEW."questionId") IS DISTINCT FROM (OLD."markingId", OLD."questionId") THEN
    RAISE EXCEPTION 'TestMarkingScore %: its marking and question never change', OLD."id" USING ERRCODE = 'insufficient_privilege';
  END IF;
  SELECT q."testId", q."maxMarks" INTO question_test, question_max FROM "TestQuestion" q WHERE q."id" = NEW."questionId";
  IF question_test IS DISTINCT FROM marking_test THEN
    RAISE EXCEPTION 'TestMarkingScore: question % is not a question of the marked test', NEW."questionId" USING ERRCODE = 'check_violation';
  END IF;
  IF NEW."marks" > question_max THEN
    RAISE EXCEPTION 'TestMarkingScore: % marks exceed the question''s maximum of %', NEW."marks", question_max USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$ LANGUAGE plpgsql;
