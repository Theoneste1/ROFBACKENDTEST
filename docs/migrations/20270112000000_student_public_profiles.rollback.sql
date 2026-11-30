-- Rollback of 20270112000000_student_public_profiles (owner 2026-11-29). Guarded: refuses while any profile setting,
-- achievement or correction request exists (rolling back would lose what students and staff entered — restore from
-- the pre-release backup instead). Run in one transaction:
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -1 -f docs/migrations/20270112000000_student_public_profiles.rollback.sql
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "StudentProfileSettings") OR EXISTS (SELECT 1 FROM "StudentAchievement")
     OR EXISTS (SELECT 1 FROM "ProfileCorrectionRequest") THEN
    RAISE EXCEPTION 'Refused: student profile data exists (settings, achievements or correction requests). Restore the pre-release backup instead of rolling back.';
  END IF;
END $$;

DROP TABLE "ProfileCorrectionRequest";
DROP TABLE "StudentAchievement";
DROP TABLE "StudentProfileSettings";
DROP TYPE "ProfileCorrectionStatus";
DROP TYPE "StudentAchievementStatus";
DROP TYPE "StudentAchievementKind";
DROP TYPE "ProfileVisibility";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270112000000_student_public_profiles';
