-- December Camp notices (owner 2026-12-11): the administrator tells schools, LMS users and any e-mail address about sent
-- invitations whenever they choose; letters are attached as PDFs made when each e-mail is sent (EmailDelivery.attachmentSource).
-- CreateEnum
CREATE TYPE "CampNoticeRecipientKind" AS ENUM ('SCHOOL', 'USER', 'EMAIL');

-- AlterEnum
ALTER TYPE "CampEmailKind" ADD VALUE 'NOTICE';

-- AlterTable
ALTER TABLE "CampEmail" ADD COLUMN     "attach" JSONB,
ADD COLUMN     "noticeId" TEXT,
ALTER COLUMN "campId" DROP NOT NULL;

-- AlterTable
ALTER TABLE "CampPublication" ADD COLUMN     "notifySchools" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "EmailDelivery" ADD COLUMN     "attachmentSource" TEXT;

-- CreateTable
CREATE TABLE "CampNotice" (
    "id" TEXT NOT NULL,
    "campId" TEXT,
    "invitationIds" TEXT[],
    "message" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampNotice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CampNoticeRecipient" (
    "id" TEXT NOT NULL,
    "noticeId" TEXT NOT NULL,
    "kind" "CampNoticeRecipientKind" NOT NULL,
    "schoolId" TEXT,
    "userId" TEXT,
    "email" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnById" TEXT,

    CONSTRAINT "CampNoticeRecipient_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CampNotice_createdAt_idx" ON "CampNotice"("createdAt");

-- CreateIndex
CREATE INDEX "CampNoticeRecipient_noticeId_idx" ON "CampNoticeRecipient"("noticeId");

-- CreateIndex
CREATE INDEX "CampNoticeRecipient_userId_idx" ON "CampNoticeRecipient"("userId");

-- CreateIndex
CREATE INDEX "CampEmail_noticeId_idx" ON "CampEmail"("noticeId");

-- AddForeignKey
ALTER TABLE "CampEmail" ADD CONSTRAINT "CampEmail_noticeId_fkey" FOREIGN KEY ("noticeId") REFERENCES "CampNotice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampNotice" ADD CONSTRAINT "CampNotice_campId_fkey" FOREIGN KEY ("campId") REFERENCES "Camp"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampNoticeRecipient" ADD CONSTRAINT "CampNoticeRecipient_noticeId_fkey" FOREIGN KEY ("noticeId") REFERENCES "CampNotice"("id") ON DELETE CASCADE ON UPDATE CASCADE;

