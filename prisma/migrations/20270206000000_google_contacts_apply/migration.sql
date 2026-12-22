-- Google Contacts sync PR 2 (owner 2026-12-14): apply approved changes, undo, automatic saving, remembered skips.
-- Additive only: new enum values, new nullable columns, new tables.

-- AlterEnum
ALTER TYPE "GoogleContactsRunKind" ADD VALUE 'AUTO';

-- CreateEnum
CREATE TYPE "GoogleContactsChangeKind" AS ENUM ('CREATED', 'RENAMED');

-- CreateEnum
CREATE TYPE "GoogleContactsChangeStatus" AS ENUM ('DONE', 'UNDONE', 'KEPT', 'UNDO_FAILED');

-- AlterTable
ALTER TABLE "GoogleContactsConnection" ADD COLUMN "autoSync" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "lastAutoSyncAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "GoogleContactsRun" ADD COLUMN "sourceRunId" TEXT,
ADD COLUMN "undoStartedAt" TIMESTAMP(3),
ADD COLUMN "undoneAt" TIMESTAMP(3),
ADD COLUMN "undoneById" TEXT;

-- AlterTable
ALTER TABLE "GoogleContactsProposal" ADD COLUMN "choice" TEXT,
ADD COLUMN "chosenById" TEXT,
ADD COLUMN "chosenAt" TIMESTAMP(3),
ADD COLUMN "result" TEXT,
ADD COLUMN "resultDetail" TEXT,
ADD COLUMN "appliedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "GoogleContactsChange" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "proposalId" TEXT,
    "kind" "GoogleContactsChangeKind" NOT NULL,
    "status" "GoogleContactsChangeStatus" NOT NULL DEFAULT 'DONE',
    "resourceName" TEXT NOT NULL,
    "etagAfter" TEXT,
    "schoolName" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "newName" TEXT NOT NULL,
    "previousName" TEXT,
    "previousNames" JSONB,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),

    CONSTRAINT "GoogleContactsChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleContactsSkip" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "schoolKey" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "schoolName" TEXT NOT NULL,
    "fullName" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleContactsSkip_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GoogleContactsRun_sourceRunId_idx" ON "GoogleContactsRun"("sourceRunId");

-- CreateIndex
CREATE INDEX "GoogleContactsChange_runId_status_idx" ON "GoogleContactsChange"("runId", "status");

-- CreateIndex
CREATE INDEX "GoogleContactsChange_resourceName_idx" ON "GoogleContactsChange"("resourceName");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleContactsSkip_phone_schoolKey_label_fullName_key" ON "GoogleContactsSkip"("phone", "schoolKey", "label", "fullName");

-- AddForeignKey
ALTER TABLE "GoogleContactsRun" ADD CONSTRAINT "GoogleContactsRun_sourceRunId_fkey" FOREIGN KEY ("sourceRunId") REFERENCES "GoogleContactsRun"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleContactsProposal" ADD CONSTRAINT "GoogleContactsProposal_chosenById_fkey" FOREIGN KEY ("chosenById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleContactsChange" ADD CONSTRAINT "GoogleContactsChange_runId_fkey" FOREIGN KEY ("runId") REFERENCES "GoogleContactsRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleContactsSkip" ADD CONSTRAINT "GoogleContactsSkip_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
