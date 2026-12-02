-- Rollback of 20270117000000_mark_change_request_source (Google Workspace integration, stage 4).
-- Guarded: refuses while a spreadsheet mark-change request is PENDING (it would lose where it came from).
-- Decided requests keep their marks history; only the three columns and the index are removed.
-- Deploy the previous application release first. Run in one transaction.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "MarkChangeRequest" WHERE "source" = 'GOOGLE_SHEET' AND "status" = 'PENDING') THEN
    RAISE EXCEPTION 'rollback refused: % spreadsheet mark-change request(s) await a decision',
      (SELECT count(*) FROM "MarkChangeRequest" WHERE "source" = 'GOOGLE_SHEET' AND "status" = 'PENDING');
  END IF;
END $$;
DROP INDEX "MarkChangeRequest_submissionId_questionId_status_idx";
ALTER TABLE "MarkChangeRequest" DROP COLUMN "source", DROP COLUMN "sheetId", DROP COLUMN "requestedByLabel";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270117000000_mark_change_request_source';
COMMIT;
