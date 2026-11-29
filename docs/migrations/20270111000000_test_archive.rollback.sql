-- Rollback of 20270111000000_test_archive (archive a test, owner 2026-11-29).
-- Guarded: refuses while any test is archived (restore them first), so no archived test silently reappears.
-- Run in one transaction; afterwards delete the migration's row from "_prisma_migrations".

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "Test" WHERE "archivedAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'rollback refused: % test(s) are archived; restore them first',
      (SELECT count(*) FROM "Test" WHERE "archivedAt" IS NOT NULL);
  END IF;
END $$;
DROP INDEX IF EXISTS "Test_archivedAt_idx";
ALTER TABLE "Test" DROP COLUMN "archiveReason";
ALTER TABLE "Test" DROP COLUMN "archivedById";
ALTER TABLE "Test" DROP COLUMN "archivedAt";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270111000000_test_archive';
COMMIT;
