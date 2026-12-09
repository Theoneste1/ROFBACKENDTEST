-- Rollback of 20270127000000_competition_resource_language: drops the language of every competition resource (all
-- resources are shown in every language again). No other data is changed.
DROP INDEX IF EXISTS "CompetitionResource_language_idx";
ALTER TABLE "CompetitionResource" DROP COLUMN IF EXISTS "language";
DROP TYPE IF EXISTS "CompetitionResourceLanguage";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270127000000_competition_resource_language';
