// The app's repository handle: Kysely over the same better-sqlite3 connection the rest of the server
// still uses directly (server/db.ts). See server/platform/db/ for the rules and the hybrid-period guards.
//
// Repositories are reached only through a scope (ADR-068; server/platform/db/scope.ts):
//   withOrgScope(workspaceId, fn)        one workspace
//   withTwoOrgScope(a, b, fn)            a write across two workspaces (cross-workspace moves)
//   withAccountScope(userId, fn)         a signed-in user's own rows and reads across their workspaces
//   withSystemScope(reason, fn)          no user yet or none at all (sign-in, share links, invites, ICS, AI tokens,
//                                        housekeeping); audited
// On SQLite they change nothing (no transaction, no RLS); on Postgres they set the RLS context.
import type { Kysely } from 'kysely';
import { createDb, createReadDb, createScopes, type DbMode, type ScopeEvent, type Scoped } from '../platform/db/index.ts';
import { db as sqlite } from '../db.ts';
import { IS_PROD } from '../config.ts';
import { log } from '../log.ts';
import type { Schema } from './schema.ts';

/** A scoped handle (or a transaction on one): what every repository function takes first. */
export type Db = Scoped<Schema>;

/** The engine in use. Only `sqlite` today; held here so a later ops switch can flip it in process. */
export const dbMode = (): DbMode => 'sqlite';

const sqliteDb: Kysely<Schema> = createDb<Schema>({
  mode: 'sqlite',
  database: sqlite,
  // Tests and development fail a transaction that awaits something other than the database; production logs it.
  strict: !IS_PROD,
  onWarning: (message) => log.warn('db guard', { message }),
});

// System-scope audit: every use is counted per reason, and each reason is logged at most once a minute with its
// count (sign-in and health checks are frequent; one line per call would flood the log).
const AUDIT_EVERY_MS = 60_000;
const systemUses = new Map<string, { count: number; loggedAt: number }>();
/** Scopes opened since start, by kind, and system scopes by reason (for /api/admin/stats and tests). */
export const scopeStats = { org: 0, 'two-org': 0, account: 0, system: 0, systemReasons: systemUses };

function onScope(e: ScopeEvent) {
  scopeStats[e.kind]++;
  if (e.kind !== 'system') return;
  const reason = e.reason!;
  const now = Date.now();
  const u = systemUses.get(reason);
  if (!u) {
    systemUses.set(reason, { count: 1, loggedAt: now });
    log.info('db system scope', { reason, count: 1 });
  } else {
    u.count++;
    if (now - u.loggedAt >= AUDIT_EVERY_MS) {
      u.loggedAt = now;
      log.info('db system scope', { reason, count: u.count });
    }
  }
}

export const { withOrgScope, withTwoOrgScope, withAccountScope, withSystemScope } = createScopes<Schema>({ root: () => sqliteDb, onScope });

// Read-only scopes for long runs of reads (the version sweep's candidates, "Export my data"). On Postgres their
// queries go to the asynchronous read pool, so other requests run meanwhile (server/platform/db/asyncRead.ts); on
// SQLite they are the scopes above. Reads only, no transactions, committed data only.
const readDb: Kysely<Schema> = createReadDb<Schema>(sqlite, sqliteDb);
export const {
  withOrgScope: withOrgReadScope,
  withAccountScope: withAccountReadScope,
  withSystemScope: withSystemReadScope,
} = createScopes<Schema>({ root: () => readDb, onScope });
