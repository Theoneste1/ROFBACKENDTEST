-- Rollback for 20270106000000_head_coach_marking (Head Coach marking; owner 2026-11-29).
-- Run manually, with approval, after a backup, and after deploying the previous application release (the current code
-- lets Head Coaches claim and mark; the previous code never does).
--
-- It restores can_mark_subject exactly as 20270101000100_question_marking defined it (Coaches only). Nothing is lost:
-- no table, column or row was added by the migration. Marks a Head Coach gave meanwhile stay, with their history; their
-- open question claims are released by the next sweep (a holder who may no longer mark the subject).
--
-- Like the other rollbacks, this file does NOT edit Prisma's migration history. Afterwards:
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20270106000000_head_coach_marking';
-- (not `prisma migrate resolve --rolled-back`; kit: rollback-history.)
BEGIN;

CREATE OR REPLACE FUNCTION can_mark_subject(coach_id text, discipline_id text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM "User" u
     WHERE u."id" = coach_id AND u."role" = 'MENTOR' AND u."accountStatus" = 'ACTIVE'
       AND (EXISTS (SELECT 1 FROM "MarkerAuthorization" a WHERE a."coachId" = u."id" AND a."disciplineId" = discipline_id AND a."revokedAt" IS NULL)
         OR EXISTS (SELECT 1 FROM "ProgrammeMembership" m WHERE m."userId" = u."id" AND m."disciplineId" = discipline_id AND m."isActive"))
       AND NOT EXISTS (SELECT 1 FROM "CoachProgrammeRestriction" r
                        WHERE r."coachId" = u."id" AND r."disciplineId" = discipline_id AND r."capability" = 'MARKING' AND r."liftedAt" IS NULL))
$$;

COMMIT;
