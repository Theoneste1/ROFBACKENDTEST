-- Student public profiles (profiles-2027) release post-check (AFTER `prisma migrate deploy` of
-- 20270112000000_student_public_profiles; owner 2026-11-29): READ ONLY.
--
--   node scripts/release/rehearsal.mjs postcheck --release profiles-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/profiles-2027-postcheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Lines marked "MUST" have to hold;
-- "compare" lines are compared with profiles-2027-precheck.sql (section 3 must be equal).

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: the student public profiles migration applied; nothing after it; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270112000000_student_public_profiles'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS profiles_applied,
       count(*) FILTER (WHERE migration_name > '20270112000000_student_public_profiles')       AS later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 3, 0: the three profile tables exist; no settings rows yet (every student on the protective defaults)'
SELECT (SELECT count(*) FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name IN ('StudentProfileSettings', 'StudentAchievement', 'ProfileCorrectionRequest')) AS profile_tables,
       (SELECT count(*) FROM "StudentProfileSettings") AS settings_rows;

\echo '== 3. compare: students, users, submissions (unchanged by the migration)'
SELECT (SELECT count(*) FROM "User" WHERE "role" = 'STUDENT') AS students,
       (SELECT count(*) FROM "User")                          AS users,
       (SELECT count(*) FROM "TestSubmission")                AS submissions;

ROLLBACK;
