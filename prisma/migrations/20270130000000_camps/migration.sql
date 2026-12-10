-- Olympiad camps (owner 2026-12-10): a camp is no longer one subject's ("Olympiad December camp": every subject
-- together); each invited camper keeps their own subject, any active student may be invited, and the camp staff record
-- each camper's stream. The owner confirmed that no camp invitation has been sent yet: this migration REFUSES to run if
-- one exists, so no invitation can ever be lost. The camp details already filled in per subject become camps.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "CampInvitation") THEN
    RAISE EXCEPTION 'CampInvitation has rows: this migration expects no camp invitation to have been sent yet.';
  END IF;
END $$;

-- CreateTable
CREATE TABLE "Camp" (
    "id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "campName" TEXT NOT NULL,
    "campDates" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "reportingDate" TEXT NOT NULL,
    "reportingTime" TEXT NOT NULL,
    "confirmationDeadline" TIMESTAMP(3) NOT NULL,
    "referencePrefix" TEXT NOT NULL DEFAULT 'ROF/CAMP',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Camp_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Camp_year_idx" ON "Camp"("year");

-- The camp details filled in per subject become camps (same details).
INSERT INTO "Camp" ("id", "year", "campName", "campDates", "venue", "reportingDate", "reportingTime", "confirmationDeadline", "referencePrefix", "updatedById", "updatedAt")
SELECT md5(random()::text || clock_timestamp()::text || "disciplineId")::uuid::text, "year", "campName", "campDates", "venue", "reportingDate", "reportingTime",
       "confirmationDeadline", "referencePrefix", "updatedById", "updatedAt"
FROM "CampInvitationCamp";

-- An invitation belongs to a camp; the subject is the camper's; the selected paper is optional; the stream is new.
DROP INDEX "CampInvitation_studentId_disciplineId_year_key";
DROP INDEX "CampInvitation_disciplineId_year_idx";
ALTER TABLE "CampInvitation" DROP COLUMN "year",
    ADD COLUMN "campId" TEXT NOT NULL,
    ADD COLUMN "stream" TEXT,
    ALTER COLUMN "submissionId" DROP NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "CampInvitation_studentId_campId_key" ON "CampInvitation"("studentId", "campId");

-- CreateIndex
CREATE INDEX "CampInvitation_campId_idx" ON "CampInvitation"("campId");

-- CreateIndex
CREATE INDEX "CampInvitation_disciplineId_idx" ON "CampInvitation"("disciplineId");

-- AddForeignKey
ALTER TABLE "CampInvitation" ADD CONSTRAINT "CampInvitation_campId_fkey" FOREIGN KEY ("campId") REFERENCES "Camp"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- The per-subject camp details are replaced by "Camp".
DROP TABLE "CampInvitationCamp";
