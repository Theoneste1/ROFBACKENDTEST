-- Competitions (owner 2026-12-08): the competition date and information for registered schools on an edition, used by
-- the confirmation e-mail. Additive only: two nullable columns on CompetitionEdition; no existing row is changed.

-- AlterTable
ALTER TABLE "CompetitionEdition" ADD COLUMN     "competitionDate" TIMESTAMP(3),
ADD COLUMN     "schoolInformation" TEXT;
