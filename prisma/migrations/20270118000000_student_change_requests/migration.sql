-- Google Workspace integration, stage 5: corrections of student details and new students proposed in a spreadsheet,
-- queued for an Administrator. Additive only: two enums, one table, indexes.

-- CreateEnum
CREATE TYPE "StudentChangeKind" AS ENUM ('NAME', 'SCHOOL', 'LEVEL', 'GENDER', 'NEW_STUDENT');

-- CreateEnum
CREATE TYPE "StudentChangeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "StudentChangeRequest" (
    "id" TEXT NOT NULL,
    "kind" "StudentChangeKind" NOT NULL,
    "status" "StudentChangeStatus" NOT NULL DEFAULT 'PENDING',
    "studentId" TEXT,
    "submissionId" TEXT,
    "sheetId" TEXT,
    "testId" TEXT,
    "current" JSONB NOT NULL,
    "proposed" JSONB NOT NULL,
    "duplicates" JSONB,
    "source" TEXT NOT NULL DEFAULT 'GOOGLE_SHEET',
    "requestedByLabel" TEXT NOT NULL,
    "syncChangeId" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudentChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StudentChangeRequest_status_createdAt_idx" ON "StudentChangeRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "StudentChangeRequest_studentId_kind_status_idx" ON "StudentChangeRequest"("studentId", "kind", "status");

