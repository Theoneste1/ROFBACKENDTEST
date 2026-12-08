-- Competitions (owner 2026-12-08): at most one OPEN competition edition at a time, so the public "current edition",
-- the registration form and the registration check always mean the same edition. Additive: one partial unique index.
CREATE UNIQUE INDEX "CompetitionEdition_one_open_key" ON "CompetitionEdition"("status") WHERE "status" = 'OPEN';
