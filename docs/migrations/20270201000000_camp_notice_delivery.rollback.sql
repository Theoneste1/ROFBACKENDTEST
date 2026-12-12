-- Rollback of 20270201000000_camp_notice_delivery: back to one nullable campId per notice and notices queued in one go.
-- Loses: the school reminder claims (the interval is then read from the reminder e-mails again by the previous code),
-- each notice's links to more than one camp (a notice across camps gets campId NULL, as before), and the per-recipient
-- queueing state. Refuses while a notice is not fully queued (finish or withdraw it first: a recipient would be lost).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "CampNoticeRecipient" WHERE "queuedAt" IS NULL AND "withdrawnAt" IS NULL) THEN
    RAISE EXCEPTION 'A camp notice is still being queued: let the worker finish it first.';
  END IF;
END $$;
DROP TABLE "CampSchoolReminder";
ALTER TABLE "CampEmail" DROP CONSTRAINT "CampEmail_noticeRecipientId_fkey";
DROP INDEX "CampEmail_noticeRecipientId_recipient_part_key";
ALTER TABLE "CampEmail" DROP COLUMN "noticeRecipientId";
DROP INDEX "CampNoticeRecipient_queuedAt_idx";
ALTER TABLE "CampNoticeRecipient" DROP COLUMN "attempts", DROP COLUMN "lastError", DROP COLUMN "queuedAt";
DROP INDEX "CampNotice_queuedAt_idx";
ALTER TABLE "CampNotice" DROP COLUMN "queuedAt", ADD COLUMN "campId" TEXT;
UPDATE "CampNotice" n SET "campId" = c."campId"
FROM (SELECT "noticeId", MIN("campId") AS "campId" FROM "CampNoticeCamp" GROUP BY "noticeId" HAVING COUNT(*) = 1) c WHERE c."noticeId" = n."id";
ALTER TABLE "CampNotice" ADD CONSTRAINT "CampNotice_campId_fkey" FOREIGN KEY ("campId") REFERENCES "Camp"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
DROP TABLE "CampNoticeCamp";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270201000000_camp_notice_delivery';
