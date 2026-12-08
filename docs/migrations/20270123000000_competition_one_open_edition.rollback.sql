-- Rollback of 20270123000000_competition_one_open_edition: removes the "one OPEN edition" index only. No data is changed.
DROP INDEX IF EXISTS "CompetitionEdition_one_open_key";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270123000000_competition_one_open_edition';
