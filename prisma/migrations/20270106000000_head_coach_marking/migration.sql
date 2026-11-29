-- Head Coach marking (owner 2026-11-29): Head Coaches mark the subjects they head by default, exactly as Coaches mark the
-- subjects of their programmes: an ACTIVE Head Coach with an active programme membership (heading) of the subject or an
-- active marker authorisation, and no active MARKING restriction, may mark it. Mirrors src/test-management/marker-reach.ts.
-- Only can_mark_subject changes (the role test); no table, column or row changes.
-- Rollback: docs/migrations/20270106000000_head_coach_marking.rollback.sql (restores the function as it was).

CREATE OR REPLACE FUNCTION can_mark_subject(coach_id text, discipline_id text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1 FROM "User" u
     WHERE u."id" = coach_id AND u."role" IN ('MENTOR', 'HEAD_COACH') AND u."accountStatus" = 'ACTIVE'
       AND (EXISTS (SELECT 1 FROM "MarkerAuthorization" a WHERE a."coachId" = u."id" AND a."disciplineId" = discipline_id AND a."revokedAt" IS NULL)
         OR EXISTS (SELECT 1 FROM "ProgrammeMembership" m WHERE m."userId" = u."id" AND m."disciplineId" = discipline_id AND m."isActive"))
       AND NOT EXISTS (SELECT 1 FROM "CoachProgrammeRestriction" r
                        WHERE r."coachId" = u."id" AND r."disciplineId" = discipline_id AND r."capability" = 'MARKING' AND r."liftedAt" IS NULL))
$$;
