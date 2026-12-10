-- Rollback of 20270130000000_camps: back to one camp per subject. Refuses to run while camp invitations exist (they
-- belong to camps that the old structure cannot hold). The camps themselves are dropped: re-enter each subject's camp
-- details after the rollback.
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

ALTER TABLE "CampInvitation" DROP CONSTRAINT "CampInvitation_campId_fkey";
DROP INDEX "CampInvitation_studentId_campId_key";
DROP INDEX "CampInvitation_campId_idx";
DROP INDEX "CampInvitation_disciplineId_idx";
ALTER TABLE "CampInvitation" DROP COLUMN "campId", DROP COLUMN "stream", ADD COLUMN "year" INTEGER NOT NULL, ALTER COLUMN "submissionId" SET NOT NULL;
CREATE INDEX "CampInvitation_disciplineId_year_idx" ON "CampInvitation"("disciplineId", "year");
CREATE UNIQUE INDEX "CampInvitation_studentId_disciplineId_year_key" ON "CampInvitation"("studentId", "disciplineId", "year");

DROP TABLE "Camp";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270130000000_camps';
