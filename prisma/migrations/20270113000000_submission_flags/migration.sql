-- Suspected to Cheat and Coming to Camp (owner 2026-11-30, report §13): one optional row per submitted paper, written
-- only when staff record either field (no row = Not assessed / Not decided). Who decided and when, per field; the full
-- change history is the audit log (SUBMISSION_FLAG_CHANGED). Never changes marks or results.
-- Also (owner 2026-11-30): MarksReportAccess — a Coach may use one subject's marks report, switched on by its Head Coach or
-- an Administrator; MarkChangeRequest — a mark change a Coach proposes there, approved or rejected by the Head Coach
-- (a pending one changes nothing; at most one pending per paper and question).
-- Additive only: three new tables and three enums; no existing table or row changes.
-- Rollback: docs/migrations/20270113000000_submission_flags.rollback.sql (refuses while any row exists).

-- CreateEnum
CREATE TYPE "CheatingSuspicion" AS ENUM ('NOT_ASSESSED', 'YES', 'NO');

-- CreateEnum
CREATE TYPE "CampDecision" AS ENUM ('NOT_DECIDED', 'YES', 'NO');

-- CreateTable
CREATE TABLE "SubmissionFlag" (
    "submissionId" TEXT NOT NULL,
    "suspectedCheating" "CheatingSuspicion" NOT NULL DEFAULT 'NOT_ASSESSED',
    "cheatingNote" TEXT,
    "cheatingById" TEXT,
    "cheatingAt" TIMESTAMP(3),
    "comingToCamp" "CampDecision" NOT NULL DEFAULT 'NOT_DECIDED',
    "campById" TEXT,
    "campAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SubmissionFlag_pkey" PRIMARY KEY ("submissionId")
);

-- CreateIndex
CREATE INDEX "SubmissionFlag_suspectedCheating_idx" ON "SubmissionFlag"("suspectedCheating");

-- CreateIndex
CREATE INDEX "SubmissionFlag_comingToCamp_idx" ON "SubmissionFlag"("comingToCamp");

-- AddForeignKey
ALTER TABLE "SubmissionFlag" ADD CONSTRAINT "SubmissionFlag_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "TestSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubmissionFlag" ADD CONSTRAINT "SubmissionFlag_cheatingById_fkey" FOREIGN KEY ("cheatingById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubmissionFlag" ADD CONSTRAINT "SubmissionFlag_campById_fkey" FOREIGN KEY ("campById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- CreateEnum
CREATE TYPE "MarkChangeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN');

-- CreateTable
CREATE TABLE "MarksReportAccess" (
    "coachId" TEXT NOT NULL,
    "disciplineId" TEXT NOT NULL,
    "grantedById" TEXT,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

CONSTRAINT "MarksReportAccess_pkey" PRIMARY KEY ("coachId","disciplineId")
);

-- CreateTable
CREATE TABLE "MarkChangeRequest" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "oldMarks" DECIMAL(7,2) NOT NULL,
    "newMarks" DECIMAL(7,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "MarkChangeStatus" NOT NULL DEFAULT 'PENDING',
    "requestedById" TEXT,
    "decidedById" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decisionNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

CONSTRAINT "MarkChangeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "MarksReportAccess_disciplineId_idx" ON "MarksReportAccess"("disciplineId");

-- CreateIndex
CREATE INDEX "MarkChangeRequest_status_createdAt_idx" ON "MarkChangeRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "MarkChangeRequest_submissionId_idx" ON "MarkChangeRequest"("submissionId");

-- AddForeignKey
ALTER TABLE "MarksReportAccess" ADD CONSTRAINT "MarksReportAccess_coachId_fkey" FOREIGN KEY ("coachId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarksReportAccess" ADD CONSTRAINT "MarksReportAccess_disciplineId_fkey" FOREIGN KEY ("disciplineId") REFERENCES "Discipline"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarksReportAccess" ADD CONSTRAINT "MarksReportAccess_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarkChangeRequest" ADD CONSTRAINT "MarkChangeRequest_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "TestSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarkChangeRequest" ADD CONSTRAINT "MarkChangeRequest_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "TestQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarkChangeRequest" ADD CONSTRAINT "MarkChangeRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MarkChangeRequest" ADD CONSTRAINT "MarkChangeRequest_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- At most one PENDING proposal per paper and question.
CREATE UNIQUE INDEX "MarkChangeRequest_one_pending" ON "MarkChangeRequest"("submissionId", "questionId") WHERE "status" = 'PENDING';

-- Marks within range (the approval checks the question's maximum again).
ALTER TABLE "MarkChangeRequest" ADD CONSTRAINT "MarkChangeRequest_marks_range" CHECK ("newMarks" >= 0 AND "oldMarks" >= 0);
