-- Google Workspace integration (2027-01; owner decisions 2026-12-01), stage 1: the connection, Drive folders,
-- spreadsheets bound to a test (year, programme, round), collaborators, row baselines, and the six-stage camp selection.
-- Additive only: new enums, tables, indexes and foreign keys; no existing table, column or row changes.

-- CreateEnum
CREATE TYPE "GoogleConnectionStatus" AS ENUM ('CONNECTED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "GoogleSheetStatus" AS ENUM ('GENERATING', 'ACTIVE', 'FAILED', 'PAUSED', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "GoogleCollaboratorRole" AS ENUM ('VIEWER', 'COMMENTER', 'EDITOR');

-- CreateEnum
CREATE TYPE "GoogleCollaboratorStatus" AS ENUM ('ACTIVE', 'REMOVED', 'FAILED');

-- CreateEnum
CREATE TYPE "CampSelectionStatus" AS ENUM ('NOT_ASSESSED', 'SUSPECTED_CANDIDATE', 'RECOMMENDED', 'SELECTED', 'CONFIRMED', 'NOT_SELECTED');

-- CreateTable
CREATE TABLE "GoogleWorkspaceConnection" (
    "id" TEXT NOT NULL,
    "status" "GoogleConnectionStatus" NOT NULL,
    "sharedDriveId" TEXT NOT NULL,
    "sharedDriveName" TEXT NOT NULL,
    "rootFolderId" TEXT NOT NULL,
    "rootFolderName" TEXT NOT NULL,
    "serviceAccountEmail" TEXT NOT NULL,
    "folderTemplate" TEXT NOT NULL DEFAULT '{year} Olympiad/{programme}/{round}',
    "papersFolderName" TEXT NOT NULL DEFAULT 'Student Papers',
    "changesPageToken" TEXT,
    "lastChangesCheckAt" TIMESTAMP(3),
    "lastReconciledAt" TIMESTAMP(3),
    "connectedById" TEXT,
    "connectedAt" TIMESTAMP(3) NOT NULL,
    "disconnectedById" TEXT,
    "disconnectedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleWorkspaceConnection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleDriveFolder" (
    "id" TEXT NOT NULL,
    "sharedDriveId" TEXT NOT NULL,
    "pathKey" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "driveFolderId" TEXT NOT NULL,
    "parentDriveFolderId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleDriveFolder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleSheet" (
    "id" TEXT NOT NULL,
    "spreadsheetId" TEXT,
    "spreadsheetUrl" TEXT,
    "tabId" INTEGER,
    "title" TEXT NOT NULL,
    "testId" TEXT NOT NULL,
    "disciplineId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "roundLabel" TEXT NOT NULL,
    "roundFolderId" TEXT,
    "papersFolderId" TEXT,
    "status" "GoogleSheetStatus" NOT NULL DEFAULT 'GENERATING',
    "layout" JSONB,
    "editableGroups" JSONB NOT NULL,
    "protectionIds" JSONB,
    "rowCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "generatedAt" TIMESTAMP(3),
    "lastSyncedAt" TIMESTAMP(3),
    "lastReconciledAt" TIMESTAMP(3),
    "dirtyAt" TIMESTAMP(3),

    CONSTRAINT "GoogleSheet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleSheetCollaborator" (
    "id" TEXT NOT NULL,
    "sheetId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "GoogleCollaboratorRole" NOT NULL,
    "groups" TEXT[],
    "status" "GoogleCollaboratorStatus" NOT NULL DEFAULT 'ACTIVE',
    "drivePermissionId" TEXT,
    "papersPermissionId" TEXT,
    "lastError" TEXT,
    "addedById" TEXT,
    "removedById" TEXT,
    "removedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleSheetCollaborator_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GoogleSheetRow" (
    "sheetId" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "values" JSONB NOT NULL,
    "writtenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GoogleSheetRow_pkey" PRIMARY KEY ("sheetId","submissionId")
);

-- CreateTable
CREATE TABLE "SubmissionCampSelection" (
    "submissionId" TEXT NOT NULL,
    "status" "CampSelectionStatus" NOT NULL DEFAULT 'NOT_ASSESSED',
    "selectionRemarks" TEXT,
    "selectionDate" TIMESTAMP(3),
    "remarks" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT,
    "updatedVia" TEXT NOT NULL DEFAULT 'LMS',
    "updatedByLabel" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SubmissionCampSelection_pkey" PRIMARY KEY ("submissionId")
);

-- CreateIndex
CREATE UNIQUE INDEX "GoogleDriveFolder_driveFolderId_key" ON "GoogleDriveFolder"("driveFolderId");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleDriveFolder_sharedDriveId_pathKey_key" ON "GoogleDriveFolder"("sharedDriveId", "pathKey");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleSheet_spreadsheetId_key" ON "GoogleSheet"("spreadsheetId");

-- CreateIndex
CREATE INDEX "GoogleSheet_status_idx" ON "GoogleSheet"("status");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleSheet_testId_year_roundLabel_key" ON "GoogleSheet"("testId", "year", "roundLabel");

-- CreateIndex
CREATE UNIQUE INDEX "GoogleSheetCollaborator_sheetId_email_key" ON "GoogleSheetCollaborator"("sheetId", "email");

-- CreateIndex
CREATE INDEX "SubmissionCampSelection_status_idx" ON "SubmissionCampSelection"("status");

-- AddForeignKey
ALTER TABLE "GoogleSheet" ADD CONSTRAINT "GoogleSheet_testId_fkey" FOREIGN KEY ("testId") REFERENCES "Test"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleSheet" ADD CONSTRAINT "GoogleSheet_disciplineId_fkey" FOREIGN KEY ("disciplineId") REFERENCES "Discipline"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleSheetCollaborator" ADD CONSTRAINT "GoogleSheetCollaborator_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "GoogleSheet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GoogleSheetRow" ADD CONSTRAINT "GoogleSheetRow_sheetId_fkey" FOREIGN KEY ("sheetId") REFERENCES "GoogleSheet"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubmissionCampSelection" ADD CONSTRAINT "SubmissionCampSelection_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "TestSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

