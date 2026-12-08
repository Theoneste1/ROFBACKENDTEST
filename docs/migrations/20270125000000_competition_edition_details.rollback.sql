-- Rollback of 20270125000000_competition_edition_details: drops the two optional edition columns (the competition date and
-- the information for schools are lost; export them first if needed). No other data is changed.
ALTER TABLE "CompetitionEdition" DROP COLUMN IF EXISTS "competitionDate";
ALTER TABLE "CompetitionEdition" DROP COLUMN IF EXISTS "schoolInformation";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270125000000_competition_edition_details';
