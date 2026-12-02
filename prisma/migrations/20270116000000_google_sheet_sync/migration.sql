-- Google Workspace integration, stage 3: spreadsheet → LMS synchronisation (runs, detected changes, editor hints) and
-- the per-spreadsheet sync lease / retry columns. Additive only: new enums and tables, four nullable or defaulted
-- columns on GoogleSheet; no existing row changes.

-- CreateEnum
CREATE TYPE "GoogleSyncRunStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED');

-- CreateEnum
CREATE TYPE "GoogleSyncOutcome" AS ENUM ('PENDING', 'APPLIED', 'PROPOSED', 'REJECTED', 'REVERTED', 'CONFLICT', 'FAILED', 'RESOLVED');

-- AlterTable
ALTER TABLE "GoogleSheet" ADD COLUMN     "lastSyncError" TEXT,
ADD COLUMN     "nextSyncAt" TIMESTAMP(3),
ADD COLUMN     "syncFailures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "syncLockedUntil" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "GoogleSyncRun" (
    "id" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" "GoogleSyncRunStatus" NOT NULL DEFAULT 'RUNNING',
    "rowsRead" INTEGER NOT NULL DEFAULT 0,
    "changesSeen" INTEGER NOT NULL DEFAULT 0,
    "applied" INTEGER NOT NULL DEFAULT 0,
    "proposed" INTEGER NOT NULL DEFAULT 0,
    "rejected" INTEGER NOT NULL DEFAULT 0,
    "conflicts" INTEGER NOT NULL DEFAULT 0,
    "failed" INTEGER NOT NULL DEFAULT 0,
    "lmsUpdates" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "GoogleSyncRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleSyncChange" (
    "id" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "runId" TEXT,
    "submissionId" TEXT,
    "studentId" TEXT,
    "columnKey" TEXT NOT NULL,
    "columnGroup" TEXT NOT NULL,
    "sheetValue" TEXT NOT NULL,
    "baselineValue" TEXT NOT NULL,
    "lmsValue" TEXT NOT NULL,
    "outcome" "GoogleSyncOutcome" NOT NULL DEFAULT 'PENDING',
    "message" TEXT,
    "editorLabel" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),
    "linkedId" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleSyncChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleEditorHint" (
    "id" TEXT NOT NULL,
    "spreadsheetId" TEXT NOT NULL,
    "email" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleEditorHint_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "GoogleSyncRun_sheetId_startedAt_idx" ON "GoogleSyncRun"("sheetId", "startedAt");

-- CreateIndex
CREATE INDEX "GoogleSyncRun_status_startedAt_idx" ON "GoogleSyncRun"("status", "startedAt");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleSyncChange_idempotencyKey_key" ON "GoogleSyncChange"("idempotencyKey");

-- CreateIndex
CREATE INDEX "GoogleSyncChange_sheetId_outcome_createdAt_idx" ON "GoogleSyncChange"("sheetId", "outcome", "createdAt");

-- CreateIndex
CREATE INDEX "GoogleSyncChange_outcome_createdAt_idx" ON "GoogleSyncChange"("outcome", "createdAt");

-- CreateIndex
CREATE INDEX "GoogleEditorHint_spreadsheetId_receivedAt_idx" ON "GoogleEditorHint"("spreadsheetId", "receivedAt");

