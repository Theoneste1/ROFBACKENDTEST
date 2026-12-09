-- Rollback of 20270128000000_email_custom_groups: drops the custom e-mail groups and their members (earlier sendings are
-- not affected: they keep their own list of addresses). No other data is changed.
DROP TABLE IF EXISTS "EmailGroupMember";
DROP TABLE IF EXISTS "EmailGroup";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20270128000000_email_custom_groups';
