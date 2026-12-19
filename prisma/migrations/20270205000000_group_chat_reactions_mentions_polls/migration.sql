-- Group chat (owner 2026-12-19): reactions, @mentions, questions and choice questions in Communication Groups.
-- Additive only: one enum, two columns with defaults on CommunicationGroupMessage, five new tables. Nothing is dropped
-- or rewritten; existing messages read as before (isQuestion = false, mentionsAll = false, no reactions, no poll).

-- CreateEnum
CREATE TYPE "CommunicationGroupReactionType" AS ENUM ('LIKE', 'LOVE', 'CELEBRATE', 'LAUGH', 'QUESTION');

-- AlterTable
ALTER TABLE "CommunicationGroupMessage" ADD COLUMN     "isQuestion" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mentionsAll" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "CommunicationGroupMessageReaction" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "CommunicationGroupReactionType" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationGroupMessageReaction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationGroupMessageMention" (
    "messageId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationGroupMessageMention_pkey" PRIMARY KEY ("messageId","userId")
);

-- CreateTable
CREATE TABLE "CommunicationGroupPoll" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "allowMultiple" BOOLEAN NOT NULL DEFAULT false,
    "closesAt" TIMESTAMP(3),
    "closedAt" TIMESTAMP(3),
    "closedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunicationGroupPoll_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationGroupPollOption" (
    "id" TEXT NOT NULL,
    "pollId" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "CommunicationGroupPollOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationGroupPollVote" (
    "id" TEXT NOT NULL,
    "pollId" TEXT NOT NULL,
    "optionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationGroupPollVote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CommunicationGroupMessageReaction_messageId_idx" ON "CommunicationGroupMessageReaction"("messageId");

-- CreateIndex
CREATE INDEX "CommunicationGroupMessageReaction_userId_idx" ON "CommunicationGroupMessageReaction"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationGroupMessageReaction_messageId_userId_type_key" ON "CommunicationGroupMessageReaction"("messageId", "userId", "type");

-- CreateIndex
CREATE INDEX "CommunicationGroupMessageMention_userId_idx" ON "CommunicationGroupMessageMention"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationGroupPoll_messageId_key" ON "CommunicationGroupPoll"("messageId");

-- CreateIndex
CREATE INDEX "CommunicationGroupPollOption_pollId_sortOrder_idx" ON "CommunicationGroupPollOption"("pollId", "sortOrder");

-- CreateIndex
CREATE INDEX "CommunicationGroupPollVote_pollId_userId_idx" ON "CommunicationGroupPollVote"("pollId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationGroupPollVote_optionId_userId_key" ON "CommunicationGroupPollVote"("optionId", "userId");

-- CreateIndex
CREATE INDEX "CommunicationGroupMessage_groupId_isQuestion_createdAt_idx" ON "CommunicationGroupMessage"("groupId", "isQuestion", "createdAt");

-- AddForeignKey
ALTER TABLE "CommunicationGroupMessageReaction" ADD CONSTRAINT "CommunicationGroupMessageReaction_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "CommunicationGroupMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupMessageReaction" ADD CONSTRAINT "CommunicationGroupMessageReaction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupMessageMention" ADD CONSTRAINT "CommunicationGroupMessageMention_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "CommunicationGroupMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupMessageMention" ADD CONSTRAINT "CommunicationGroupMessageMention_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupPoll" ADD CONSTRAINT "CommunicationGroupPoll_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "CommunicationGroupMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupPollOption" ADD CONSTRAINT "CommunicationGroupPollOption_pollId_fkey" FOREIGN KEY ("pollId") REFERENCES "CommunicationGroupPoll"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupPollVote" ADD CONSTRAINT "CommunicationGroupPollVote_pollId_fkey" FOREIGN KEY ("pollId") REFERENCES "CommunicationGroupPoll"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupPollVote" ADD CONSTRAINT "CommunicationGroupPollVote_optionId_fkey" FOREIGN KEY ("optionId") REFERENCES "CommunicationGroupPollOption"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationGroupPollVote" ADD CONSTRAINT "CommunicationGroupPollVote_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

