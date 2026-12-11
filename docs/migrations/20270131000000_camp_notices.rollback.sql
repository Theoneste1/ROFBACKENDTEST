-- Rollback of 20270131000000_camp_notices: notices, their recipients and e-mails, the attached-letter marker and the
-- publication's notifySchools flag, the split school e-mails' parts (history rows of parts 2+ are deleted). Notice e-mails (CampEmail kind NOTICE) are deleted; the enum value stays (PostgreSQL
-- cannot drop an enum value; it is unused afterwards). Refuses to run while a camp e-mail has no camp (a notice across camps).
DELETE FROM "CampEmail" WHERE "noticeId" IS NOT NULL;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "CampEmail" WHERE "campId" IS NULL) THEN
    RAISE EXCEPTION 'CampEmail rows without a camp remain.';
  END IF;
END $$;
-- Parts: only part 1 can stay under the previous unique index (later parts of a split school e-mail are history rows).
DELETE FROM "CampEmail" WHERE "part" > 1;
DROP INDEX "CampEmail_publicationId_schoolId_kind_recipient_part_key";
ALTER TABLE "CampEmail" DROP COLUMN "part";
CREATE UNIQUE INDEX "CampEmail_publicationId_schoolId_kind_recipient_key" ON "CampEmail"("publicationId", "schoolId", "kind", "recipient");
ALTER TABLE "CampEmail" DROP CONSTRAINT "CampEmail_noticeId_fkey";
DROP INDEX "CampEmail_noticeId_idx";
ALTER TABLE "CampEmail" DROP COLUMN "noticeId", DROP COLUMN "attach", ALTER COLUMN "campId" SET NOT NULL;
DROP TABLE "CampNoticeRecipient";
DROP TABLE "CampNotice";
DROP TYPE "CampNoticeRecipientKind";
ALTER TABLE "CampPublication" DROP COLUMN "notifySchools";
ALTER TABLE "EmailDelivery" DROP COLUMN "attachmentSource";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270131000000_camp_notices';
