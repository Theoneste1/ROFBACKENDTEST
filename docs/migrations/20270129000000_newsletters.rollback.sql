-- Rollback of 20270129000000_newsletters: drops the newsletter drafts and their photo links. The photos stay in FileObject
-- until the nightly clean-up removes the ones nothing refers to any more. No other data is changed.
-- The FilePurpose value NEWSLETTER_IMAGE stays: PostgreSQL cannot remove an enum value, and it is harmless unused.
DROP TABLE IF EXISTS "NewsletterImage";
DROP TABLE IF EXISTS "Newsletter";
DROP TYPE IF EXISTS "NewsletterStatus";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270129000000_newsletters';
