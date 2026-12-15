-- Postgres twin of server/migrations/045-core-deletion-orgs.sql (same number and name; column names and order exactly
-- as in SQLite).
-- Core account erasure: the org ids an erasure task must look at (former_member_ids keys and the personal orgs found
-- before erasing; never the former-member ids). JSON array; cleared with `sub` at confirm/close. Additive.
ALTER TABLE core_account_deletions ADD COLUMN org_ids text COLLATE "C";
