-- Rollback of 20270115000000_google_drive_paper_copies (Google Workspace integration, stage 2: paper copies in Drive).
-- Guarded: refuses while any copy is recorded (the link between a Drive file and its original paper would be lost).
-- The PDF copies in Google Drive and the ORIGINAL papers in LMS storage are NOT touched by this rollback.
-- Deploy the previous application release first. Run in one transaction.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "GoogleDrivePaperCopy") THEN
    RAISE EXCEPTION 'rollback refused: % paper copy record(s) exist', (SELECT count(*) FROM "GoogleDrivePaperCopy");
  END IF;
END $$;
DROP TABLE "GoogleDrivePaperCopy";
DROP TYPE "GooglePaperCopyStatus";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270115000000_google_drive_paper_copies';
COMMIT;
