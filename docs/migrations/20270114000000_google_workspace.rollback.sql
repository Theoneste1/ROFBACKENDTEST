-- Rollback of 20270114000000_google_workspace (Google Workspace integration, stage 1).
-- Guarded: refuses while any camp selection or remark is recorded, so no staff decision is silently lost. The
-- spreadsheets and folders in Google Drive are NOT touched by this rollback (they stay in the ROF Shared Drive).
-- Deploy the previous application release first. Run in one transaction; afterwards the migration's row is gone.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "SubmissionCampSelection") THEN
    RAISE EXCEPTION 'rollback refused: % paper(s) have a camp selection or remarks recorded', (SELECT count(*) FROM "SubmissionCampSelection");
  END IF;
END $$;
DROP TABLE "GoogleSheetRow";
DROP TABLE "GoogleSheetCollaborator";
DROP TABLE "GoogleSheet";
DROP TABLE "GoogleDriveFolder";
DROP TABLE "GoogleWorkspaceConnection";
DROP TABLE "SubmissionCampSelection";
DROP TYPE "CampSelectionStatus";
DROP TYPE "GoogleCollaboratorStatus";
DROP TYPE "GoogleCollaboratorRole";
DROP TYPE "GoogleSheetStatus";
DROP TYPE "GoogleConnectionStatus";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270114000000_google_workspace';
COMMIT;
