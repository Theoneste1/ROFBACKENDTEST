-- Archive a test (archive-2027) release pre-check (BEFORE `prisma migrate deploy` of 20270111000000_test_archive;
-- owner 2026-11-29): READ ONLY.
--
--   node scripts/release/rehearsal.mjs precheck --release archive-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/archive-2027-precheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Lines marked "MUST" have to hold;
-- "compare" lines are compared with archive-2027-postcheck.sql right after the migration.

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: coachmove-2027 applied; nothing from 20270111000000 on; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270109000000_coach_paper_move'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS coachmove_applied,
       count(*) FILTER (WHERE migration_name >= '20270111000000')                              AS archive_or_later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 0: the archive columns do not exist yet'
SELECT count(*) AS archive_columns FROM information_schema.columns
 WHERE table_schema = 'public' AND table_name = 'Test' AND column_name IN ('archivedAt', 'archivedById', 'archiveReason');

\echo '== 3. compare: tests by status, submissions (unchanged by the migration)'
SELECT (SELECT count(*) FROM "Test")                                   AS tests,
       (SELECT count(*) FROM "Test" WHERE "status" = 'PUBLISHED')      AS published,
       (SELECT count(*) FROM "TestSubmission")                         AS submissions;

ROLLBACK;
