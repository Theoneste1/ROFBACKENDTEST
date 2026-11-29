-- Archive a test (archive-2027) release post-check (AFTER `prisma migrate deploy` of 20270111000000_test_archive;
-- owner 2026-11-29): READ ONLY.
--
--   node scripts/release/rehearsal.mjs postcheck --release archive-2027   (Neon rehearsal branch or local copy; guarded)
--   psql "$DIRECT_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f scripts/release/archive-2027-postcheck.sql   (production, in the window)
--
-- Nothing is written: the whole script runs in a READ ONLY transaction. Section 3 must equal the pre-check's.

BEGIN TRANSACTION READ ONLY;

\echo '== 1. MUST be 1, 0, 0: the archive migration applied; nothing after it; nothing failed or rolled back'
SELECT count(*) FILTER (WHERE migration_name = '20270111000000_test_archive'
                          AND finished_at IS NOT NULL AND rolled_back_at IS NULL)               AS archive_applied,
       count(*) FILTER (WHERE migration_name > '20270111000000_test_archive')                  AS later,
       count(*) FILTER (WHERE finished_at IS NULL OR rolled_back_at IS NOT NULL)                AS failed_or_rolled_back
  FROM "_prisma_migrations";

\echo '== 2. MUST be 3, 0: the archive columns exist; no test is archived yet'
SELECT (SELECT count(*) FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'Test' AND column_name IN ('archivedAt', 'archivedById', 'archiveReason')) AS archive_columns,
       (SELECT count(*) FROM "Test" WHERE "archivedAt" IS NOT NULL)                                                                AS archived;

\echo '== 3. compare: tests by status, submissions (unchanged by the migration)'
SELECT (SELECT count(*) FROM "Test")                                   AS tests,
       (SELECT count(*) FROM "Test" WHERE "status" = 'PUBLISHED')      AS published,
       (SELECT count(*) FROM "TestSubmission")                         AS submissions;

ROLLBACK;
