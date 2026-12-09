-- Rollback of 20270126000000_predefined_emails: drops the predefined e-mails, their documents' links and each sending's
-- documents' links, and the two EmailJob columns (the sendings themselves stay, as ordinary e-mail jobs; their deliveries
-- are kept). The files stay in FileObject until the nightly clean-up removes the ones nothing refers to any more.
-- The FilePurpose value EMAIL_ATTACHMENT stays: PostgreSQL cannot remove an enum value, and it is harmless unused.
-- Grants of emails.sendPredefined (UserPermissionOverride rows) are not removed here: revoke them in the LMS first.
DROP TABLE IF EXISTS "EmailJobAttachment";
DROP TABLE IF EXISTS "PredefinedEmailAttachment";
ALTER TABLE "EmailJob" DROP CONSTRAINT IF EXISTS "EmailJob_predefinedEmailId_fkey";
ALTER TABLE "EmailJob" DROP COLUMN IF EXISTS "predefinedEmailId";
ALTER TABLE "EmailJob" DROP COLUMN IF EXISTS "html";
DROP TABLE IF EXISTS "PredefinedEmail";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270126000000_predefined_emails';
