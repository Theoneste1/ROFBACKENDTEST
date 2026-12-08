-- Competitions, "Use our records" (owner 2026-12-08): a registration may link the coordinating teacher to the LMS
-- teacher account their details came from (the chosen school's PRIMARY teacher). Additive: one nullable column, an
-- index and a foreign key (ON DELETE SET NULL: the copied details stay if the account is ever removed).

-- AlterTable
ALTER TABLE "CompetitionRegistration" ADD COLUMN     "coordinatorUserId" TEXT;

-- CreateIndex
CREATE INDEX "CompetitionRegistration_coordinatorUserId_idx" ON "CompetitionRegistration"("coordinatorUserId");

-- AddForeignKey
ALTER TABLE "CompetitionRegistration" ADD CONSTRAINT "CompetitionRegistration_coordinatorUserId_fkey" FOREIGN KEY ("coordinatorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
