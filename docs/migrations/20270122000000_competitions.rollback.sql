-- Rollback of 20270122000000_competitions (Competitions, owner 2026-12-08).
-- Guarded: refuses while any registration or resource exists (they are records of schools and files that would be
-- lost). Export them first and remove them only with the owner's approval, after a backup.
-- The FilePurpose value COMPETITION_RESOURCE stays: PostgreSQL cannot drop an enum value (the migration adds it with
-- IF NOT EXISTS, so a re-deploy is safe). Stored competition files are not touched here; once the tables are gone the
-- nightly orphan cleanup would remove their FileObjects, so keep the previous release's cleanup disabled or delete them
-- deliberately.
-- Deploy the previous application release first. Run in one transaction.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "CompetitionRegistration") OR EXISTS (SELECT 1 FROM "CompetitionResource") THEN
    RAISE EXCEPTION 'rollback refused: % competition registration(s) and % resource(s) exist',
      (SELECT count(*) FROM "CompetitionRegistration"), (SELECT count(*) FROM "CompetitionResource");
  END IF;
END $$;
DROP TABLE "CompetitionResourceFileVersion";
DROP TABLE "CompetitionResource";
DROP TABLE "CompetitionRegistrationStatusChange";
DROP TABLE "CompetitionRegistration";
DROP TABLE "CompetitionEdition";
DROP TYPE "CompetitionResourceFileKind";
DROP TYPE "CompetitionResourceStatus";
DROP TYPE "CompetitionResourceType";
DROP TYPE "CompetitionSubject";
DROP TYPE "CompetitionCategory";
DROP TYPE "CompetitionSchoolType";
DROP TYPE "CompetitionContactRole";
DROP TYPE "CompetitionRegistrationStatus";
DROP TYPE "CompetitionEditionStatus";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270122000000_competitions';
COMMIT;
