-- Communication Groups (owner 2026-12-13): groups of LMS users with a member directory, discussions, announcements,
-- reports, and group e-mail through the existing outbox. Additive only: 3 enums, 2 file purposes, 6 tables.
-- CreateEnum
CREATE TYPE "CommunicationGroupRole" AS ENUM ('MEMBER', 'MODERATOR', 'ADMIN');

-- CreateEnum
CREATE TYPE "CommunicationGroupPostingPolicy" AS ENUM ('ALL_MEMBERS', 'ADMINS_ONLY');

-- CreateEnum
CREATE TYPE "CommunicationGroupReportStatus" AS ENUM ('OPEN', 'RESOLVED');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "FilePurpose" ADD VALUE 'GROUP_PICTURE';
ALTER TYPE "FilePurpose" ADD VALUE 'GROUP_ATTACHMENT';

-- CreateTable
CREATE TABLE "CommunicationGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "pictureFileId" TEXT,
    "postingPolicy" "CommunicationGroupPostingPolicy" NOT NULL DEFAULT 'ALL_MEMBERS',
    "adminsCanEmail" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "lastActivityAt" TIMESTAMP(3),
    "archivedAt" TIMESTAMP(3),
    "archivedById" TEXT,

    CONSTRAINT "CommunicationGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationGroupMember" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "CommunicationGroupRole" NOT NULL DEFAULT 'MEMBER',
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "addedById" TEXT,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationGroupMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationGroupMessage" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "authorId" TEXT,
    "parentId" TEXT,
    "body" TEXT NOT NULL,
    "isAnnouncement" BOOLEAN NOT NULL DEFAULT false,
    "pinnedAt" TIMESTAMP(3),
    "pinnedById" TEXT,
    "editedAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "hiddenAt" TIMESTAMP(3),
    "hiddenById" TEXT,
    "replyCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationGroupMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationGroupMessageAttachment" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CommunicationGroupMessageAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationGroupReport" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "reporterId" TEXT,
    "reason" TEXT NOT NULL,
    "status" "CommunicationGroupReportStatus" NOT NULL DEFAULT 'OPEN',
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolution" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationGroupReport_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationGroupEmail" (
    "id" TEXT NOT NULL,
    "groupId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "sentById" TEXT,
    "toAll" BOOLEAN NOT NULL DEFAULT true,
    "recipientCount" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationGroupEmail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationGroup_pictureFileId_key" ON "CommunicationGroup"("pictureFileId");

-- CreateIndex
CREATE INDEX "CommunicationGroup_archivedAt_idx" ON "CommunicationGroup"("archivedAt");

-- CreateIndex
CREATE INDEX "CommunicationGroup_lastActivityAt_idx" ON "CommunicationGroup"("lastActivityAt");

-- CreateIndex
CREATE INDEX "CommunicationGroupMember_userId_idx" ON "CommunicationGroupMember"("userId");

-- CreateIndex
CREATE INDEX "CommunicationGroupMember_groupId_role_idx" ON "CommunicationGroupMember"("groupId", "role");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationGroupMember_groupId_userId_key" ON "CommunicationGroupMember"("groupId", "userId");

-- CreateIndex
CREATE INDEX "CommunicationGroupMessage_groupId_parentId_createdAt_idx" ON "CommunicationGroupMessage"("groupId", "parentId", "createdAt");

-- CreateIndex
CREATE INDEX "CommunicationGroupMessage_groupId_isAnnouncement_createdAt_idx" ON "CommunicationGroupMessage"("groupId", "isAnnouncement", "createdAt");

-- CreateIndex
CREATE INDEX "CommunicationGroupMessage_groupId_pinnedAt_idx" ON "CommunicationGroupMessage"("groupId", "pinnedAt");

-- CreateIndex
CREATE INDEX "CommunicationGroupMessage_parentId_createdAt_idx" ON "CommunicationGroupMessage"("parentId", "createdAt");

-- CreateIndex
CREATE INDEX "CommunicationGroupMessage_authorId_idx" ON "CommunicationGroupMessage"("authorId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationGroupMessageAttachment_fileId_key" ON "CommunicationGroupMessageAttachment"("fileId");

-- CreateIndex
CREATE INDEX "CommunicationGroupMessageAttachment_messageId_idx" ON "CommunicationGroupMessageAttachment"("messageId");

-- CreateIndex
CREATE INDEX "CommunicationGroupReport_groupId_status_idx" ON "CommunicationGroupReport"("groupId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationGroupReport_messageId_reporterId_key" ON "CommunicationGroupReport"("messageId", "reporterId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationGroupEmail_jobId_key" ON "CommunicationGroupEmail"("jobId");

-- CreateIndex
CREATE INDEX "CommunicationGroupEmail_groupId_createdAt_idx" ON "CommunicationGroupEmail"("groupId", "createdAt");

-- AddForeignKey
ALTER TABLE "CommunicationGroup" ADD CONSTRAINT "CommunicationGroup_pictureFileId_fkey" FOREIGN KEY ("pictureFileId") REFERENCES "FileObject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroup" ADD CONSTRAINT "CommunicationGroup_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupMember" ADD CONSTRAINT "CommunicationGroupMember_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "CommunicationGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupMember" ADD CONSTRAINT "CommunicationGroupMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupMessage" ADD CONSTRAINT "CommunicationGroupMessage_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "CommunicationGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupMessage" ADD CONSTRAINT "CommunicationGroupMessage_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupMessage" ADD CONSTRAINT "CommunicationGroupMessage_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "CommunicationGroupMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupMessageAttachment" ADD CONSTRAINT "CommunicationGroupMessageAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "CommunicationGroupMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupMessageAttachment" ADD CONSTRAINT "CommunicationGroupMessageAttachment_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "FileObject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupReport" ADD CONSTRAINT "CommunicationGroupReport_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "CommunicationGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupReport" ADD CONSTRAINT "CommunicationGroupReport_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "CommunicationGroupMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupReport" ADD CONSTRAINT "CommunicationGroupReport_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupEmail" ADD CONSTRAINT "CommunicationGroupEmail_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "CommunicationGroup"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupEmail" ADD CONSTRAINT "CommunicationGroupEmail_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "EmailJob"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupEmail" ADD CONSTRAINT "CommunicationGroupEmail_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

