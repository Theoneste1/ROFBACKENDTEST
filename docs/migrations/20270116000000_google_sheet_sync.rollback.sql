-- Rollback of 20270116000000_google_sheet_sync (Google Workspace integration, stage 3: synchronisation).
-- Guarded: refuses while a change from a spreadsheet awaits a decision (PENDING, FAILED or CONFLICT not resolved).
-- The run and change history is otherwise dropped (the audit log keeps every applied change).
-- Deploy the previous application release first. Run in one transaction.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "GoogleSyncChange" WHERE "outcome" IN ('PENDING', 'FAILED', 'CONFLICT')) THEN
    RAISE EXCEPTION 'rollback refused: % spreadsheet change(s) still await a decision',
      (SELECT count(*) FROM "GoogleSyncChange" WHERE "outcome" IN ('PENDING', 'FAILED', 'CONFLICT'));
  END IF;
END $$;
DROP TABLE "GoogleEditorHint";
DROP TABLE "GoogleSyncChange";
DROP TABLE "GoogleSyncRun";
DROP TYPE "GoogleSyncOutcome";
DROP TYPE "GoogleSyncRunStatus";
ALTER TABLE "GoogleSheet" DROP COLUMN "syncLockedUntil", DROP COLUMN "nextSyncAt", DROP COLUMN "syncFailures", DROP COLUMN "lastSyncError";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270116000000_google_sheet_sync';
COMMIT;
