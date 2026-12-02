-- Rollback of 20270118000000_student_change_requests (Google Workspace integration, stage 5).
-- Guarded: refuses while a proposed correction or new student awaits an Administrator (PENDING).
-- Approved changes stay applied to the accounts (they went through the normal account services); only the queue goes.
-- Deploy the previous application release first. Run in one transaction.

BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "StudentChangeRequest" WHERE "status" = 'PENDING') THEN
    RAISE EXCEPTION 'rollback refused: % student change request(s) await an Administrator',
      (SELECT count(*) FROM "StudentChangeRequest" WHERE "status" = 'PENDING');
  END IF;
END $$;
DROP TABLE "StudentChangeRequest";
DROP TYPE "StudentChangeStatus";
DROP TYPE "StudentChangeKind";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270118000000_student_change_requests';
COMMIT;
