-- Rollback of 20270113000000_submission_flags (Suspected to Cheat / Coming to Camp, owner 2026-11-30).
-- Guarded: refuses while any flag is recorded, so no staff decision is silently lost (the audit log keeps the history).
-- Run in one transaction; afterwards the migration's row is gone from "_prisma_migrations".

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "MarkChangeRequest") THEN
    RAISE EXCEPTION 'rollback refused: % proposed mark change(s) recorded', (SELECT count(*) FROM "MarkChangeRequest");
  END IF;
  IF EXISTS (SELECT 1 FROM "MarksReportAccess") THEN
    RAISE EXCEPTION 'rollback refused: % coach marks-report access grant(s) recorded', (SELECT count(*) FROM "MarksReportAccess");
  END IF;
  IF EXISTS (SELECT 1 FROM "SubmissionFlag") THEN
    RAISE EXCEPTION 'rollback refused: % paper(s) have Suspected to Cheat / Coming to Camp recorded',
      (SELECT count(*) FROM "SubmissionFlag");
  END IF;
END $$;
DROP TABLE "MarkChangeRequest";
DROP TABLE "MarksReportAccess";
DROP TABLE "SubmissionFlag";
DROP TYPE "MarkChangeStatus";
DROP TYPE "CampDecision";
DROP TYPE "CheatingSuspicion";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270113000000_submission_flags';
COMMIT;
