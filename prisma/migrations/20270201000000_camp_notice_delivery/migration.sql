-- December Camp review fixes (2026-12-12):
--  1. School reminders are claimed atomically: one row per camp and school (CampSchoolReminder), claimed with a
--     conditional upsert, so concurrent requests on any number of backend instances never queue the same reminder twice.
--  2. A notice covers every camp of its invitations (CampNoticeCamp) instead of one nullable campId.
--  3. A notice's recipients are queued one at a time (CampNoticeRecipient.queuedAt, claimed in the same transaction as
--     the queueing), retried by the worker; one e-mail per recipient, address and part (unique index).
-- Existing data is carried over before anything is dropped.

-- CreateTable
CREATE TABLE "CampNoticeCamp" (
    "noticeId" TEXT NOT NULL,
    "campId" TEXT NOT NULL,

    CONSTRAINT "CampNoticeCamp_pkey" PRIMARY KEY ("noticeId","campId")
);
CREATE INDEX "CampNoticeCamp_campId_idx" ON "CampNoticeCamp"("campId");
ALTER TABLE "CampNoticeCamp" ADD CONSTRAINT "CampNoticeCamp_noticeId_fkey" FOREIGN KEY ("noticeId") REFERENCES "CampNotice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CampNoticeCamp" ADD CONSTRAINT "CampNoticeCamp_campId_fkey" FOREIGN KEY ("campId") REFERENCES "Camp"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Every existing notice keeps its camp(s): its single camp, and the camps of its invitations (notices across camps).
INSERT INTO "CampNoticeCamp" ("noticeId", "campId")
SELECT "id", "campId" FROM "CampNotice" WHERE "campId" IS NOT NULL
UNION
SELECT n."id", i."campId" FROM "CampNotice" n JOIN "CampInvitation" i ON i."id" = ANY (n."invitationIds")
ON CONFLICT DO NOTHING;

-- The single camp column is replaced by the links above.
ALTER TABLE "CampNotice" DROP CONSTRAINT "CampNotice_campId_fkey";
ALTER TABLE "CampNotice" DROP COLUMN "campId",
ADD COLUMN "queuedAt" TIMESTAMP(3);
CREATE INDEX "CampNotice_queuedAt_idx" ON "CampNotice"("queuedAt");

-- Recipients: queued one at a time. Existing notices were queued in full when they were sent.
ALTER TABLE "CampNoticeRecipient" ADD COLUMN "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "lastError" TEXT,
ADD COLUMN "queuedAt" TIMESTAMP(3);
CREATE INDEX "CampNoticeRecipient_queuedAt_idx" ON "CampNoticeRecipient"("queuedAt");
UPDATE "CampNotice" SET "queuedAt" = "createdAt";
UPDATE "CampNoticeRecipient" r SET "queuedAt" = n."createdAt" FROM "CampNotice" n WHERE n."id" = r."noticeId";

-- One e-mail per notice recipient, address and part.
ALTER TABLE "CampEmail" ADD COLUMN "noticeRecipientId" TEXT;
CREATE UNIQUE INDEX "CampEmail_noticeRecipientId_recipient_part_key" ON "CampEmail"("noticeRecipientId", "recipient", "part");
ALTER TABLE "CampEmail" ADD CONSTRAINT "CampEmail_noticeRecipientId_fkey" FOREIGN KEY ("noticeRecipientId") REFERENCES "CampNoticeRecipient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- School reminders: one claim row per camp and school; the reminders already sent start the interval.
CREATE TABLE "CampSchoolReminder" (
    "campId" TEXT NOT NULL,
    "schoolId" TEXT NOT NULL,
    "lastRemindedAt" TIMESTAMP(3) NOT NULL,
    "reminderCount" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "CampSchoolReminder_pkey" PRIMARY KEY ("campId","schoolId")
);
ALTER TABLE "CampSchoolReminder" ADD CONSTRAINT "CampSchoolReminder_campId_fkey" FOREIGN KEY ("campId") REFERENCES "Camp"("id") ON DELETE CASCADE ON UPDATE CASCADE;
INSERT INTO "CampSchoolReminder" ("campId", "schoolId", "lastRemindedAt", "reminderCount")
SELECT "campId", "schoolId", MAX("createdAt"), COUNT(DISTINCT date_trunc('minute', "createdAt"))::int
FROM "CampEmail" WHERE "kind" = 'SCHOOL_REMINDER' AND "campId" IS NOT NULL AND "schoolId" IS NOT NULL
GROUP BY "campId", "schoolId";
