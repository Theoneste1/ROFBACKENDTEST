-- Archive a test (owner 2026-11-29): an archived test is hidden from every list and closed to new answers, and can be
-- restored. Three nullable columns and an index; no existing row changes (every test stays not archived).
-- Rollback: docs/migrations/20270111000000_test_archive.rollback.sql (refuses while any test is archived).

ALTER TABLE "Test" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "Test" ADD COLUMN "archivedById" TEXT;
ALTER TABLE "Test" ADD COLUMN "archiveReason" TEXT;

CREATE INDEX "Test_archivedAt_idx" ON "Test"("archivedAt");
