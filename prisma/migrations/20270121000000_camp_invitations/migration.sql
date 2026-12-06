-- Olympiad Camp Invitations (owner 2026-12-06): the official template, each subject's camp details, and one
-- invitation per student per subject's camp. Additive: one enum and three new, empty tables; nothing existing changes.
-- CreateEnum
CREATE TYPE "CampInvitationResponse" AS ENUM ('PENDING', 'ATTENDING', 'DECLINED');

-- CreateTable
CREATE TABLE "CampInvitationTemplate" (
    "id" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "letterheadPdf" BYTEA,
    "letterheadName" TEXT,
    "letterheadUpdatedAt" TIMESTAMP(3),
    "letterheadUpdatedById" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampInvitationTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampInvitationCamp" (
    "disciplineId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "campName" TEXT NOT NULL,
    "campDates" TEXT NOT NULL,
    "venue" TEXT NOT NULL,
    "reportingDate" TEXT NOT NULL,
    "reportingTime" TEXT NOT NULL,
    "confirmationDeadline" TIMESTAMP(3) NOT NULL,
    "referencePrefix" TEXT NOT NULL DEFAULT 'ROF/CAMP',
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampInvitationCamp_pkey" PRIMARY KEY ("disciplineId")
);

-- CreateTable
CREATE TABLE "CampInvitation" (
    "id" TEXT NOT NULL,
    "studentId" TEXT NOT NULL,
    "disciplineId" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "submissionId" TEXT NOT NULL,
    "referenceNumber" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "templateSubject" TEXT NOT NULL,
    "templateBody" TEXT NOT NULL,
    "values" JSONB NOT NULL,
    "studentEmail" TEXT NOT NULL,
    "teacherEmails" TEXT[],
    "studentDeliveryId" TEXT,
    "teacherDeliveryIds" TEXT[],
    "sentById" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resendCount" INTEGER NOT NULL DEFAULT 0,
    "response" "CampInvitationResponse" NOT NULL DEFAULT 'PENDING',
    "arrivalDate" TEXT,
    "arrivalTime" TEXT,
    "contactPhone" TEXT,
    "guardianName" TEXT,
    "guardianPhone" TEXT,
    "notes" TEXT,
    "respondedAt" TIMESTAMP(3),
    "responseCount" INTEGER NOT NULL DEFAULT 0,
    "confirmedSelection" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CampInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CampInvitation_referenceNumber_key" ON "CampInvitation"("referenceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "CampInvitation_tokenHash_key" ON "CampInvitation"("tokenHash");

-- CreateIndex
CREATE INDEX "CampInvitation_disciplineId_year_idx" ON "CampInvitation"("disciplineId", "year");

-- CreateIndex
CREATE UNIQUE INDEX "CampInvitation_studentId_disciplineId_year_key" ON "CampInvitation"("studentId", "disciplineId", "year");

-- AddForeignKey
ALTER TABLE "CampInvitationCamp" ADD CONSTRAINT "CampInvitationCamp_disciplineId_fkey" FOREIGN KEY ("disciplineId") REFERENCES "Discipline"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampInvitation" ADD CONSTRAINT "CampInvitation_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampInvitation" ADD CONSTRAINT "CampInvitation_disciplineId_fkey" FOREIGN KEY ("disciplineId") REFERENCES "Discipline"("id") ON DELETE CASCADE ON UPDATE CASCADE;

