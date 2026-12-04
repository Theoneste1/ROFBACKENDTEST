-- Google Workspace integration, stage 2: working copies of submitted papers in Google Drive. Additive only: one enum,
-- one table, indexes and a foreign key to GoogleSheet. Original papers (TestAnswerPage, FileObject, storage) are untouched.

-- CreateEnum
CREATE TYPE "GooglePaperCopyStatus" AS ENUM ('PENDING', 'COPYING', 'COPIED', 'FAILED', 'SKIPPED', 'SUPERSEDED');

-- CreateTable
CREATE TABLE "GoogleDrivePaperCopy" (
    "id" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "versionId" TEXT NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "publicCode" TEXT NOT NULL,
    "pageFileIds" TEXT[],
    "sourceSha256" TEXT NOT NULL,
    "pdfSha256" TEXT,
    "driveFileId" TEXT,
    "driveUrl" TEXT,
    "status" "GooglePaperCopyStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "copiedAt" TIMESTAMP(3),

    CONSTRAINT "GoogleDrivePaperCopy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GoogleDrivePaperCopy_status_nextAttemptAt_idx" ON "GoogleDrivePaperCopy"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "GoogleDrivePaperCopy_sheetId_submissionId_idx" ON "GoogleDrivePaperCopy"("sheetId", "submissionId");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleDrivePaperCopy_sheetId_versionId_key" ON "GoogleDrivePaperCopy"("sheetId", "versionId");

-- AddForeignKey
ALTER TABLE "GoogleDrivePaperCopy" ADD CONSTRAINT "GoogleDrivePaperCopy_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "GoogleSheet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

