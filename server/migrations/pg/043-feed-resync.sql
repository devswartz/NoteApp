-- Postgres twin of server/migrations/043-feed-resync.sql (same number and name).
-- One full resync for every client of the account change feed: a new epoch makes every stored cursor answer 410
-- epoch_changed, and every shipped app then fetches everything again (brings back the trees native apps dropped
-- after the 2026-12-15 core-authority cutover rebuild re-inserted every membership).
UPDATE feed_meta SET epoch = substr(md5(random()::text || clock_timestamp()::text), 1, 16) WHERE id = 1;
