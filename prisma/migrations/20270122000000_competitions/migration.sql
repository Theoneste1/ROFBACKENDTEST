-- Competitions (owner 2026-12-08): a school's registration per competition edition (public form, no account), its status
-- history, and competition resources (question paper + optional marking guide, with every replaced file kept as a version).
-- Additive only: nine new enums, five new empty tables, one new FilePurpose value; nothing existing changes.
-- IF NOT EXISTS: PostgreSQL cannot drop an enum value, so the rollback keeps COMPETITION_RESOURCE and a re-deploy must not
-- add it again. The new value is not used in this migration.
-- One registration per school per edition: UNIQUE ("editionId", "schoolKey"). Student counts are checked below.
-- Rollback: docs/migrations/20270122000000_competitions.rollback.sql

-- CreateEnum
CREATE TYPE "CompetitionEditionStatus" AS ENUM ('DRAFT', 'OPEN', 'CLOSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "CompetitionRegistrationStatus" AS ENUM ('SUBMITTED', 'UNDER_REVIEW', 'NEEDS_CORRECTION', 'APPROVED', 'REJECTED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "CompetitionContactRole" AS ENUM ('TEACHER', 'HEAD_TEACHER', 'DEPUTY_HEAD_TEACHER', 'DIRECTOR_OF_STUDIES', 'OTHER');

-- CreateEnum
CREATE TYPE "CompetitionSchoolType" AS ENUM ('PUBLIC', 'GOVERNMENT_AIDED', 'PRIVATE');

-- CreateEnum
CREATE TYPE "CompetitionCategory" AS ENUM ('PRIMARY', 'JUNIOR', 'SENIOR');

-- CreateEnum
CREATE TYPE "CompetitionSubject" AS ENUM ('MATHEMATICS', 'PHYSICS', 'COMPUTING');

-- CreateEnum
CREATE TYPE "CompetitionResourceType" AS ENUM ('MODEL_QUESTIONS', 'PAST_PAPER', 'OTHER');

-- CreateEnum
CREATE TYPE "CompetitionResourceStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "CompetitionResourceFileKind" AS ENUM ('QUESTION_PAPER', 'MARKING_GUIDE');

-- AlterEnum
ALTER TYPE "FilePurpose" ADD VALUE IF NOT EXISTS 'COMPETITION_RESOURCE';

-- CreateTable
CREATE TABLE "CompetitionEdition" (
    "id" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "name" TEXT NOT NULL,
    "status" "CompetitionEditionStatus" NOT NULL DEFAULT 'DRAFT',
    "registrationOpensAt" TIMESTAMP(3) NOT NULL,
    "registrationClosesAt" TIMESTAMP(3) NOT NULL,
    "closedMessage" TEXT,
    "lastSequence" INTEGER NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompetitionEdition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetitionRegistration" (
    "id" TEXT NOT NULL,
    "editionId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "schoolId" TEXT,
    "schoolKey" TEXT NOT NULL,
    "schoolName" TEXT NOT NULL,
    "schoolCode" TEXT,
    "schoolProvince" TEXT NOT NULL,
    "schoolDistrict" TEXT NOT NULL,
    "schoolSector" TEXT NOT NULL,
    "schoolCell" TEXT,
    "proposedSchoolName" TEXT,
    "proposedSchoolCode" TEXT,
    "proposedProvince" TEXT,
    "proposedDistrict" TEXT,
    "proposedSector" TEXT,
    "proposedCell" TEXT,
    "schoolType" "CompetitionSchoolType" NOT NULL,
    "contactFirstName" TEXT NOT NULL,
    "contactLastName" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "contactPhone" TEXT NOT NULL,
    "contactRole" "CompetitionContactRole" NOT NULL,
    "contactRoleOther" TEXT,
    "headTeacherFirstName" TEXT NOT NULL,
    "headTeacherLastName" TEXT NOT NULL,
    "headTeacherEmail" TEXT NOT NULL,
    "headTeacherPhone" TEXT NOT NULL,
    "coordinatorFirstName" TEXT NOT NULL,
    "coordinatorLastName" TEXT NOT NULL,
    "coordinatorEmail" TEXT NOT NULL,
    "coordinatorPhone" TEXT NOT NULL,
    "coordinatorTestDeliveryEmail" TEXT NOT NULL,
    "schoolBankName" TEXT,
    "schoolAccountNumber" TEXT,
    "coordinatorBankName" TEXT,
    "coordinatorAccountNumber" TEXT,
    "primaryP5P6" INTEGER NOT NULL,
    "juniorS1S3" INTEGER NOT NULL,
    "seniorS4S5" INTEGER NOT NULL,
    "totalStudents" INTEGER NOT NULL,
    "comments" TEXT,
    "additionalInfo" TEXT,
    "status" "CompetitionRegistrationStatus" NOT NULL DEFAULT 'SUBMITTED',
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "response" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompetitionRegistration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetitionRegistrationStatusChange" (
    "id" TEXT NOT NULL,
    "registrationId" TEXT NOT NULL,
    "fromStatus" "CompetitionRegistrationStatus",
    "toStatus" "CompetitionRegistrationStatus" NOT NULL,
    "reason" TEXT,
    "changedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompetitionRegistrationStatusChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetitionResource" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "category" "CompetitionCategory" NOT NULL,
    "subject" "CompetitionSubject" NOT NULL,
    "type" "CompetitionResourceType" NOT NULL,
    "academicYear" INTEGER NOT NULL,
    "editionId" TEXT,
    "status" "CompetitionResourceStatus" NOT NULL DEFAULT 'DRAFT',
    "questionPaperId" TEXT NOT NULL,
    "markingGuideId" TEXT,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT,
    "publishedAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CompetitionResource_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompetitionResourceFileVersion" (
    "id" TEXT NOT NULL,
    "resourceId" TEXT NOT NULL,
    "kind" "CompetitionResourceFileKind" NOT NULL,
    "fileId" TEXT NOT NULL,
    "replacedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replacedById" TEXT,

    CONSTRAINT "CompetitionResourceFileVersion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CompetitionEdition_year_key" ON "CompetitionEdition"("year");

-- CreateIndex
CREATE INDEX "CompetitionEdition_status_idx" ON "CompetitionEdition"("status");

-- CreateIndex
CREATE UNIQUE INDEX "CompetitionRegistration_reference_key" ON "CompetitionRegistration"("reference");

-- CreateIndex
CREATE UNIQUE INDEX "CompetitionRegistration_idempotencyKey_key" ON "CompetitionRegistration"("idempotencyKey");

-- CreateIndex
CREATE INDEX "CompetitionRegistration_editionId_status_idx" ON "CompetitionRegistration"("editionId", "status");

-- CreateIndex
CREATE INDEX "CompetitionRegistration_editionId_submittedAt_idx" ON "CompetitionRegistration"("editionId", "submittedAt");

-- CreateIndex
CREATE INDEX "CompetitionRegistration_editionId_schoolProvince_schoolDist_idx" ON "CompetitionRegistration"("editionId", "schoolProvince", "schoolDistrict");

-- CreateIndex
CREATE INDEX "CompetitionRegistration_schoolId_idx" ON "CompetitionRegistration"("schoolId");

-- CreateIndex
CREATE INDEX "CompetitionRegistration_schoolCode_idx" ON "CompetitionRegistration"("schoolCode");

-- CreateIndex
CREATE INDEX "CompetitionRegistration_proposedSchoolCode_idx" ON "CompetitionRegistration"("proposedSchoolCode");

-- CreateIndex
CREATE UNIQUE INDEX "CompetitionRegistration_editionId_schoolKey_key" ON "CompetitionRegistration"("editionId", "schoolKey");

-- CreateIndex
CREATE UNIQUE INDEX "CompetitionRegistration_editionId_sequence_key" ON "CompetitionRegistration"("editionId", "sequence");

-- CreateIndex
CREATE INDEX "CompetitionRegistrationStatusChange_registrationId_createdA_idx" ON "CompetitionRegistrationStatusChange"("registrationId", "createdAt");

-- CreateIndex
CREATE INDEX "CompetitionResource_status_category_subject_academicYear_idx" ON "CompetitionResource"("status", "category", "subject", "academicYear");

-- CreateIndex
CREATE INDEX "CompetitionResource_editionId_idx" ON "CompetitionResource"("editionId");

-- CreateIndex
CREATE INDEX "CompetitionResource_questionPaperId_idx" ON "CompetitionResource"("questionPaperId");

-- CreateIndex
CREATE INDEX "CompetitionResource_markingGuideId_idx" ON "CompetitionResource"("markingGuideId");

-- CreateIndex
CREATE INDEX "CompetitionResourceFileVersion_resourceId_kind_replacedAt_idx" ON "CompetitionResourceFileVersion"("resourceId", "kind", "replacedAt");

-- CreateIndex
CREATE INDEX "CompetitionResourceFileVersion_fileId_idx" ON "CompetitionResourceFileVersion"("fileId");

-- AddForeignKey
ALTER TABLE "CompetitionRegistration" ADD CONSTRAINT "CompetitionRegistration_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES "CompetitionEdition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionRegistration" ADD CONSTRAINT "CompetitionRegistration_schoolId_fkey" FOREIGN KEY ("schoolId") REFERENCES "School"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionRegistrationStatusChange" ADD CONSTRAINT "CompetitionRegistrationStatusChange_registrationId_fkey" FOREIGN KEY ("registrationId") REFERENCES "CompetitionRegistration"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionResource" ADD CONSTRAINT "CompetitionResource_editionId_fkey" FOREIGN KEY ("editionId") REFERENCES "CompetitionEdition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionResource" ADD CONSTRAINT "CompetitionResource_questionPaperId_fkey" FOREIGN KEY ("questionPaperId") REFERENCES "FileObject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionResource" ADD CONSTRAINT "CompetitionResource_markingGuideId_fkey" FOREIGN KEY ("markingGuideId") REFERENCES "FileObject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionResourceFileVersion" ADD CONSTRAINT "CompetitionResourceFileVersion_resourceId_fkey" FOREIGN KEY ("resourceId") REFERENCES "CompetitionResource"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionResourceFileVersion" ADD CONSTRAINT "CompetitionResourceFileVersion_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "FileObject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Student counts: each 0 or more, the total their sum and more than 0 (the application checks 0..5000 each).
ALTER TABLE "CompetitionRegistration" ADD CONSTRAINT "CompetitionRegistration_counts_check"
  CHECK ("primaryP5P6" >= 0 AND "juniorS1S3" >= 0 AND "seniorS4S5" >= 0
         AND "totalStudents" = "primaryP5P6" + "juniorS1S3" + "seniorS4S5" AND "totalStudents" > 0);

-- An edition closes after it opens.
ALTER TABLE "CompetitionEdition" ADD CONSTRAINT "CompetitionEdition_window_check"
  CHECK ("registrationClosesAt" > "registrationOpensAt");
