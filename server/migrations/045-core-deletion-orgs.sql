-- Core account erasure (docs/design/core-account-erasure.md "Personal orgs closed first"): the org ids an erasure task
-- must look at. The core closes the account's personal org (org.closed, membership.removed) before account.deleted
-- arrives, so by then the sub has no membership left and its personal workspace is found only through the event's
-- data.former_member_ids (its keys: the org ids; the former-member ids themselves are never stored) and the workspace's
-- creator. Both are recorded here before anything is erased, so a resumed erasure still finds them. JSON array of org
-- ids; cleared together with `sub` when the task is confirmed or closed. Additive.
ALTER TABLE core_account_deletions ADD COLUMN org_ids TEXT;
