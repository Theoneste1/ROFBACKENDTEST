-- Rollback of 20270130000000_camps: back to one camp per subject and the previous invitation table. Refuses to run while
-- camp invitations exist (export them first: the old structure cannot hold assignments, publications or school e-mails).
-- Camps of a subject become that subject's camp details again (the newest per subject); camps for every subject are lost.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "CampInvitation") THEN
    RAISE EXCEPTION 'CampInvitation has rows: export them first; this rollback cannot keep them.';
  END IF;
END $$;

CREATE TABLE "CampInvitationCamp" (
    "disciplineId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "campName" TEXT NOT NULL,
    "campDates" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "reportingDate" TEXT NOT NULL,
    "reportingTime" TEXT NOT NULL,
    "confirmationDeadline" TIMESTAMP(3) NOT NULL,
    "referencePrefix" TEXT NOT NULL DEFAULT 'ROF/CAMP',
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CampInvitationCamp_pkey" PRIMARY KEY ("disciplineId")
);
ALTER TABLE "CampInvitationCamp" ADD CONSTRAINT "CampInvitationCamp_disciplineId_fkey" FOREIGN KEY ("disciplineId") REFERENCES "Discipline"("id") ON DELETE CASCADE ON UPDATE CASCADE;
INSERT INTO "CampInvitationCamp" ("disciplineId", "year", "campName", "campDates", "venue", "reportingDate", "reportingTime", "confirmationDeadline", "referencePrefix", "updatedById", "updatedAt")
SELECT DISTINCT ON ("disciplineId") "disciplineId", "year", "campName", "campDates", "venue", "reportingDate", "reportingTime", "confirmationDeadline", "referencePrefix", "updatedById", "updatedAt"
FROM "Camp" WHERE "disciplineId" IS NOT NULL ORDER BY "disciplineId", "updatedAt" DESC;

DROP TABLE "CampEmail";
ALTER TABLE "CampInvitation" DROP CONSTRAINT "CampInvitation_campId_fkey", DROP CONSTRAINT "CampInvitation_schoolId_fkey",
  DROP CONSTRAINT "CampInvitation_publicationId_fkey", DROP CONSTRAINT "CampInvitation_disciplineId_fkey";
DROP INDEX "CampInvitation_studentId_campId_key";
DROP INDEX "CampInvitation_campId_status_idx";
DROP INDEX "CampInvitation_schoolId_status_idx";
DROP INDEX "CampInvitation_disciplineId_idx";
DROP INDEX "CampInvitation_publicationId_idx";
ALTER TABLE "CampInvitation"
  DROP COLUMN "arrivalPeriod", DROP COLUMN "assignedAt", DROP COLUMN "assignedById", DROP COLUMN "campId", DROP COLUMN "declineReason",
  DROP COLUMN "lastReminderAt", DROP COLUMN "publicationId", DROP COLUMN "publishedAt", DROP COLUMN "publishedById", DROP COLUMN "reminderCount",
  DROP COLUMN "schoolId", DROP COLUMN "status", DROP COLUMN "stream",
  ADD COLUMN "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, ADD COLUMN "sentById" TEXT, ADD COLUMN "studentDeliveryId" TEXT,
  ADD COLUMN "teacherDeliveryIds" TEXT[], ADD COLUMN "teacherEmails" TEXT[], ADD COLUMN "tokenHash" TEXT NOT NULL, ADD COLUMN "year" INTEGER NOT NULL,
  ALTER COLUMN "submissionId" SET NOT NULL, ALTER COLUMN "referenceNumber" SET NOT NULL, ALTER COLUMN "templateSubject" SET NOT NULL,
  ALTER COLUMN "templateBody" SET NOT NULL, ALTER COLUMN "values" SET NOT NULL, ALTER COLUMN "studentEmail" SET NOT NULL;
CREATE UNIQUE INDEX "CampInvitation_tokenHash_key" ON "CampInvitation"("tokenHash");
CREATE INDEX "CampInvitation_disciplineId_year_idx" ON "CampInvitation"("disciplineId", "year");
CREATE UNIQUE INDEX "CampInvitation_studentId_disciplineId_year_key" ON "CampInvitation"("studentId", "disciplineId", "year");
ALTER TABLE "CampInvitation" ADD CONSTRAINT "CampInvitation_disciplineId_fkey" FOREIGN KEY ("disciplineId") REFERENCES "Discipline"("id") ON DELETE CASCADE ON UPDATE CASCADE;
DROP TABLE "CampPublication";
DROP TABLE "Camp";
DROP TYPE "CampEmailKind";
DROP TYPE "CampInvitationStatus";
DROP TYPE "CampArrivalMode";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270130000000_camps';
