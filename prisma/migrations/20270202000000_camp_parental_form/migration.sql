-- December Camp (owner 2026-12-12): the parental release form a camper's parent signed, uploaded by the student.
-- Additive only: a new file purpose and three nullable columns.

-- AlterEnum
ALTER TYPE "FilePurpose" ADD VALUE 'CAMP_CONSENT_FORM';

-- AlterTable
ALTER TABLE "CampInvitation" ADD COLUMN     "consentFileId" TEXT,
ADD COLUMN     "consentUploadedAt" TIMESTAMP(3);

-- CreateIndex
CREATE UNIQUE INDEX "CampInvitation_consentFileId_key" ON "CampInvitation"("consentFileId");

-- AddForeignKey
ALTER TABLE "CampInvitation" ADD CONSTRAINT "CampInvitation_consentFileId_fkey" FOREIGN KEY ("consentFileId") REFERENCES "FileObject"("id") ON DELETE SET NULL ON UPDATE CASCADE;
