-- December Camp management (owner 2026-12-10/11): camps (optionally one subject's: Mathematics, Physics or Computing
-- December Camp), students assigned individually or in bulk (draft invitations), reviewed, then published in the
-- background with one consolidated e-mail per school; the students confirm attendance and arrival in the LMS.
-- The owner confirmed that no camp invitation has been sent yet: this migration REFUSES to run if one exists, so no
-- invitation can ever be lost. The camp details already filled in per subject become camps of that subject.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "CampInvitation") THEN
    RAISE EXCEPTION 'CampInvitation has rows: this migration expects no camp invitation to have been sent yet.';
  END IF;
END $$;

-- CreateEnum
CREATE TYPE "CampArrivalMode" AS ENUM ('EXACT_TIME', 'PERIODS');

-- CreateEnum
CREATE TYPE "CampInvitationStatus" AS ENUM ('ASSIGNED', 'QUEUED', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "CampEmailKind" AS ENUM ('STUDENT_INVITATION', 'STUDENT_RESEND', 'STUDENT_REMINDER', 'STUDENT_CONFIRMATION', 'SCHOOL_INVITATION', 'SCHOOL_REMINDER');

-- CreateTable
CREATE TABLE "Camp" (
    "id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "campName" TEXT NOT NULL,
    "disciplineId" TEXT,
    "campDates" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "reportingDate" TEXT NOT NULL,
    "reportingTime" TEXT NOT NULL,
    "arrivalMode" "CampArrivalMode" NOT NULL DEFAULT 'EXACT_TIME',
    "arrivalPeriods" TEXT[],
    "departure" TEXT,
    "arrivalInstructions" TEXT,
    "additionalInstructions" TEXT,
    "whatToBring" TEXT[],
    "confirmationDeadline" TIMESTAMP(3) NOT NULL,
    "referencePrefix" TEXT NOT NULL DEFAULT 'ROF/CAMP',
    "signatoryName" TEXT,
    "signatoryTitle" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Camp_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Camp_year_idx" ON "Camp"("year");

-- The camp details filled in per subject become camps of that subject (same details).
INSERT INTO "Camp" ("id", "year", "campName", "disciplineId", "campDates", "venue", "reportingDate", "reportingTime", "arrivalPeriods", "whatToBring",
                    "confirmationDeadline", "referencePrefix", "updatedById", "updatedAt")
SELECT md5(random()::text || clock_timestamp()::text || "disciplineId")::uuid::text, "year", "campName", "disciplineId", "campDates", "venue",
       "reportingDate", "reportingTime", ARRAY[]::TEXT[], ARRAY[]::TEXT[], "confirmationDeadline", "referencePrefix", "updatedById", "updatedAt"
FROM "CampInvitationCamp";

-- DropForeignKey
ALTER TABLE "CampInvitation" DROP CONSTRAINT "CampInvitation_disciplineId_fkey";

-- DropForeignKey
ALTER TABLE "CampInvitationCamp" DROP CONSTRAINT "CampInvitationCamp_disciplineId_fkey";

-- DropIndex
DROP INDEX "CampInvitation_disciplineId_year_idx";

-- DropIndex
DROP INDEX "CampInvitation_studentId_disciplineId_year_key";

-- DropIndex
DROP INDEX "CampInvitation_tokenHash_key";

-- AlterTable (the table is empty: checked above)
ALTER TABLE "CampInvitation" DROP COLUMN "sentAt",
DROP COLUMN "sentById",
DROP COLUMN "studentDeliveryId",
DROP COLUMN "teacherDeliveryIds",
DROP COLUMN "teacherEmails",
DROP COLUMN "tokenHash",
DROP COLUMN "year",
ADD COLUMN     "arrivalPeriod" TEXT,
ADD COLUMN     "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN     "assignedById" TEXT,
ADD COLUMN     "campId" TEXT NOT NULL,
ADD COLUMN     "declineReason" TEXT,
ADD COLUMN     "lastReminderAt" TIMESTAMP(3),
ADD COLUMN     "publicationId" TEXT,
ADD COLUMN     "publishedAt" TIMESTAMP(3),
ADD COLUMN     "publishedById" TEXT,
ADD COLUMN     "reminderCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "schoolId" TEXT,
ADD COLUMN     "status" "CampInvitationStatus" NOT NULL DEFAULT 'ASSIGNED',
ADD COLUMN     "stream" TEXT,
ALTER COLUMN "submissionId" DROP NOT NULL,
ALTER COLUMN "referenceNumber" DROP NOT NULL,
ALTER COLUMN "templateSubject" DROP NOT NULL,
ALTER COLUMN "templateBody" DROP NOT NULL,
ALTER COLUMN "values" DROP NOT NULL,
ALTER COLUMN "studentEmail" DROP NOT NULL;

-- CreateTable
CREATE TABLE "CampPublication" (
    "id" TEXT NOT NULL,
    "campId" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "total" INTEGER NOT NULL,
    "processed" INTEGER NOT NULL DEFAULT 0,
    "schoolRecipients" JSONB NOT NULL,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "CampPublication_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampEmail" (
    "id" TEXT NOT NULL,
    "campId" TEXT NOT NULL,
    "kind" "CampEmailKind" NOT NULL,
    "invitationId" TEXT,
    "schoolId" TEXT,
    "publicationId" TEXT,
    "recipient" TEXT NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "studentCount" INTEGER,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampEmail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CampPublication_campId_idx" ON "CampPublication"("campId");

-- CreateIndex
CREATE INDEX "CampPublication_finishedAt_idx" ON "CampPublication"("finishedAt");

-- CreateIndex
CREATE UNIQUE INDEX "CampEmail_deliveryId_key" ON "CampEmail"("deliveryId");

-- CreateIndex
CREATE INDEX "CampEmail_campId_kind_idx" ON "CampEmail"("campId", "kind");

-- CreateIndex
CREATE INDEX "CampEmail_invitationId_idx" ON "CampEmail"("invitationId");

-- CreateIndex
CREATE INDEX "CampEmail_schoolId_idx" ON "CampEmail"("schoolId");

-- CreateIndex
CREATE UNIQUE INDEX "CampEmail_publicationId_schoolId_kind_recipient_key" ON "CampEmail"("publicationId", "schoolId", "kind", "recipient");

-- CreateIndex
CREATE INDEX "CampInvitation_campId_status_idx" ON "CampInvitation"("campId", "status");

-- CreateIndex
CREATE INDEX "CampInvitation_schoolId_status_idx" ON "CampInvitation"("schoolId", "status");

-- CreateIndex
CREATE INDEX "CampInvitation_disciplineId_idx" ON "CampInvitation"("disciplineId");

-- CreateIndex
CREATE INDEX "CampInvitation_publicationId_idx" ON "CampInvitation"("publicationId");

-- CreateIndex
CREATE UNIQUE INDEX "CampInvitation_studentId_campId_key" ON "CampInvitation"("studentId", "campId");

-- AddForeignKey
ALTER TABLE "Camp" ADD CONSTRAINT "Camp_disciplineId_fkey" FOREIGN KEY ("disciplineId") REFERENCES "Discipline"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampPublication" ADD CONSTRAINT "CampPublication_campId_fkey" FOREIGN KEY ("campId") REFERENCES "Camp"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampInvitation" ADD CONSTRAINT "CampInvitation_campId_fkey" FOREIGN KEY ("campId") REFERENCES "Camp"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampInvitation" ADD CONSTRAINT "CampInvitation_disciplineId_fkey" FOREIGN KEY ("disciplineId") REFERENCES "Discipline"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampInvitation" ADD CONSTRAINT "CampInvitation_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampInvitation" ADD CONSTRAINT "CampInvitation_publicationId_fkey" FOREIGN KEY ("publicationId") REFERENCES "CampPublication"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampEmail" ADD CONSTRAINT "CampEmail_campId_fkey" FOREIGN KEY ("campId") REFERENCES "Camp"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampEmail" ADD CONSTRAINT "CampEmail_invitationId_fkey" FOREIGN KEY ("invitationId") REFERENCES "CampInvitation"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- The per-subject camp details are replaced by "Camp".
-- DropTable
DROP TABLE "CampInvitationCamp";

