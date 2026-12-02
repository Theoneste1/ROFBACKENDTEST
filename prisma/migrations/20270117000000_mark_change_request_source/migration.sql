-- Google Workspace integration, stage 4: mark changes proposed in a spreadsheet become PENDING MarkChangeRequests.
-- Additive only: three columns (source defaults to LMS for every existing row) and one index.

-- AlterTable
ALTER TABLE "MarkChangeRequest" ADD COLUMN     "requestedByLabel" TEXT,
ADD COLUMN     "sheetId" TEXT,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'LMS';

-- CreateIndex
CREATE INDEX "MarkChangeRequest_submissionId_questionId_status_idx" ON "MarkChangeRequest"("submissionId", "questionId", "status");

