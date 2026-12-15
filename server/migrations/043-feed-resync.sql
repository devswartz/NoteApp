-- One full resync for every client of the account change feed (GET /api/changes, server/feed.ts).
-- 2026-12-15: the core-authority cutover rebuild (server/identity/cutover.ts) deleted and re-inserted every membership
-- of mapped workspaces, so the feed sent each member a workspace remove followed by its content again. Native apps
-- that applied the remove dropped the workspace's stored tree for good (their notebooks vanished; tasks stayed).
-- A new epoch makes every stored cursor answer 410 epoch_changed, which every shipped app answers with a full fetch
-- (GET /tree + GET /tasks): that brings the trees back. Costs each client one full fetch; nothing else changes.
UPDATE feed_meta SET epoch = lower(hex(randomblob(8))) WHERE id = 1;
