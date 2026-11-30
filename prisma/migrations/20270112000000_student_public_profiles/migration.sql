-- Student public profiles (owner 2026-11-29): a student's profile settings (bio, per-field visibility with protective
-- defaults: the name HIDDEN, everything else STAFF; not discoverable), official achievements and milestones entered by
-- ROF staff, and correction requests. Additive only: three new tables and four enums; no existing table or row changes.
-- Rollback: docs/migrations/20270112000000_student_public_profiles.rollback.sql (refuses while any row exists).

-- CreateEnum
CREATE TYPE "ProfileVisibility" AS ENUM ('STUDENTS', 'STAFF', 'HIDDEN');

-- CreateEnum
CREATE TYPE "StudentAchievementKind" AS ENUM ('AWARD', 'QUALIFICATION', 'TEAM_SELECTION', 'PARTICIPATION', 'OTHER');

-- CreateEnum
CREATE TYPE "StudentAchievementStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "ProfileCorrectionStatus" AS ENUM ('OPEN', 'RESOLVED', 'REJECTED');

-- CreateTable
CREATE TABLE "StudentProfileSettings" (
    "userId" TEXT NOT NULL,
    "bio" TEXT,
    "showName" "ProfileVisibility" NOT NULL DEFAULT 'HIDDEN',
    "showPicture" "ProfileVisibility" NOT NULL DEFAULT 'STAFF',
    "showSchool" "ProfileVisibility" NOT NULL DEFAULT 'STAFF',
    "showBio" "ProfileVisibility" NOT NULL DEFAULT 'STAFF',
    "showAchievements" "ProfileVisibility" NOT NULL DEFAULT 'STAFF',
    "showHistory" "ProfileVisibility" NOT NULL DEFAULT 'STAFF',
    "discoverable" BOOLEAN NOT NULL DEFAULT false,
    "lockedById" TEXT,
    "lockedAt" TIMESTAMP(3),
    "lockReason" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudentProfileSettings_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "StudentAchievement" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "kind" "StudentAchievementKind" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "disciplineId" TEXT,
    "year" INTEGER NOT NULL,
    "status" "StudentAchievementStatus" NOT NULL DEFAULT 'DRAFT',
    "publishedAt" TIMESTAMP(3),
    "withdrawnAt" TIMESTAMP(3),
    "withdrawReason" TEXT,
    "createdById" TEXT NOT NULL,
    "updatedById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StudentAchievement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProfileCorrectionRequest" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "message" TEXT NOT NULL,
    "status" "ProfileCorrectionStatus" NOT NULL DEFAULT 'OPEN',
    "response" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProfileCorrectionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "StudentAchievement_studentId_status_idx" ON "StudentAchievement"("studentId", "status");

-- CreateIndex
CREATE INDEX "ProfileCorrectionRequest_status_createdAt_idx" ON "ProfileCorrectionRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ProfileCorrectionRequest_studentId_idx" ON "ProfileCorrectionRequest"("studentId");

-- AddForeignKey
ALTER TABLE "StudentProfileSettings" ADD CONSTRAINT "StudentProfileSettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentAchievement" ADD CONSTRAINT "StudentAchievement_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudentAchievement" ADD CONSTRAINT "StudentAchievement_disciplineId_fkey" FOREIGN KEY ("disciplineId") REFERENCES "Discipline"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProfileCorrectionRequest" ADD CONSTRAINT "ProfileCorrectionRequest_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

