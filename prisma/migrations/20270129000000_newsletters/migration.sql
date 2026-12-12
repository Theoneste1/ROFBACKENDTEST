-- Owner 2026-12-10: newsletters (drafts written section by section by the Super Administrator). New tables, a new enum
-- and one new FilePurpose value; nothing existing changes.
-- CreateEnum
CREATE TYPE "NewsletterStatus" AS ENUM ('DRAFT');

-- AlterEnum
ALTER TYPE "FilePurpose" ADD VALUE IF NOT EXISTS 'NEWSLETTER_IMAGE';   -- IF NOT EXISTS: a rollback cannot remove it

-- CreateTable
CREATE TABLE "Newsletter" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" "NewsletterStatus" NOT NULL DEFAULT 'DRAFT',
    "content" JSONB NOT NULL,
    "createdById" TEXT,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Newsletter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NewsletterImage" (
    "id" TEXT NOT NULL,
    "newsletterId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NewsletterImage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Newsletter_status_idx" ON "Newsletter"("status");

-- CreateIndex
CREATE UNIQUE INDEX "NewsletterImage_fileId_key" ON "NewsletterImage"("fileId");

-- CreateIndex
CREATE INDEX "NewsletterImage_newsletterId_idx" ON "NewsletterImage"("newsletterId");

-- AddForeignKey
ALTER TABLE "NewsletterImage" ADD CONSTRAINT "NewsletterImage_newsletterId_fkey" FOREIGN KEY ("newsletterId") REFERENCES "Newsletter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NewsletterImage" ADD CONSTRAINT "NewsletterImage_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "FileObject"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

