-- Student public profiles (profiles-2027) release pre-check (BEFORE `prisma migrate deploy` of
-- 20270112000000_student_public_profiles; owner 2026-11-29): READ ONLY.
--
--   node scripts/release/rehearsal.mjs precheck --release profiles-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/profiles-2027-precheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Lines marked "MUST" have to hold;
-- "compare" lines are compared with profiles-2027-postcheck.sql right after the migration.

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: archive-2027 applied; nothing from 20270112000000 on; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270111000000_test_archive'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS archive_applied,
       count(*) FILTER (WHERE migration_name >= '20270112000000')                              AS profiles_or_later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 0: the profile tables do not exist yet'
SELECT count(*) AS profile_tables FROM information_schema.tables
 WHERE table_schema = 'public' AND table_name IN ('StudentProfileSettings', 'StudentAchievement', 'ProfileCorrectionRequest');

\echo '== 3. compare: students, users, submissions (unchanged by the migration)'
SELECT (SELECT count(*) FROM "User" WHERE "role" = 'STUDENT') AS students,
       (SELECT count(*) FROM "User")                          AS users,
       (SELECT count(*) FROM "TestSubmission")                AS submissions;

ROLLBACK;
