-- Owner 2026-12-09: the language of a competition resource (English or Kinyarwanda). Existing resources are English.
-- CreateEnum
CREATE TYPE "CompetitionResourceLanguage" AS ENUM ('ENGLISH', 'KINYARWANDA');

-- AlterTable
ALTER TABLE "CompetitionResource" ADD COLUMN     "language" "CompetitionResourceLanguage" NOT NULL DEFAULT 'ENGLISH';

-- CreateIndex
CREATE INDEX "CompetitionResource_language_idx" ON "CompetitionResource"("language");
