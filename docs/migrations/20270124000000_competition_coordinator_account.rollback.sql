-- Rollback of 20270124000000_competition_coordinator_account: drops only the link to the teacher account. The
-- coordinator's copied name, e-mail and phone stay on every registration. Run before rolling back older migrations.
ALTER TABLE "CompetitionRegistration" DROP CONSTRAINT IF EXISTS "CompetitionRegistration_coordinatorUserId_fkey";
DROP INDEX IF EXISTS "CompetitionRegistration_coordinatorUserId_idx";
ALTER TABLE "CompetitionRegistration" DROP COLUMN IF EXISTS "coordinatorUserId";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270124000000_competition_coordinator_account';
