// Core account erasure (contract v0.10 §2.5, §1.2, T6; docs/design/core-account-erasure.md).
//
// The core deletes an account and tells every app: the webhook `account.deleted` (subject = sub, data.deletion_id,
// data.erase_by = deleted_at + 72 h) and, as a safety net, GET /v1/deletions?status=open (polled at start-up and every
// 15 min). For each deletion task Notivelo:
//   1. records it (core_account_deletions, keyed by the deletion id: a redelivered webhook or a polled duplicate is a
//      no-op), and answers the webhook 2xx (= received, nothing more);
//   2. erases what it holds for the sub in one transaction: the local account(s) (deleteAccount with coreErasure), the
//      core mirrors and logs about the sub (purgeSub), the feed/metrics rows keyed by the user, and marks the task
//      `erased` with the confirm's result and counts in that same commit (so a crash never confirms an erasure that
//      did not happen, and never erases twice). File bytes are deleted by the storage sweep (sweepSoon) once their rows
//      are gone, which is the durable queue the contract asks for;
//   3. confirms: POST /v1/accounts/{sub}/deletions/{id}/confirm, Idempotency-Key = the deletion id, body
//      {"result":"erased","counts":{…},"retained":[]} or {"result":"no_data"}. 200 → confirmed (the sub is forgotten);
//      409 → closed (terminal: the core no longer holds it open); 404 → failed (not ours; alert). Anything else
//      (network, 5xx, 429, 401, 403) is retried with backoff (1, 2, 4 … 60 min) until a terminal answer; past erase_by
//      the alert core_deletion_overdue is raised on every attempt.
// No sub → former-member mapping is kept (only the keys of data.former_member_ids, the org ids, are stored on the task
// until it is confirmed): content the account wrote in workspaces that stay is attributed to the "Deleted user"
// stand-in, as for any deleted account.
//
// Personal orgs (contract §5.3): the account's personal-org workspace is erased whether account.deleted arrives before
// or after the core's org.closed / membership.removed for it (the core sends those first, so usually the account has
// no membership left and the org is closed). It is found by the event's former_member_ids keys, the membership
// mirror, the account's memberships and the workspaces the account created; the org ids found are recorded on the task
// before anything is erased, so a resumed run finds them again. Team-org workspaces are never erased here.
// A personal org found this way that stored rows show to be someone else's is taken out (repo personalOrgsOfOthers: the
// mirror names another sub as owner, or another account that still exists created the workspace): the account may have
// been a guest in it, and an org the core closed although its owner still exists must not lose the owner's workspace
// because its last guest was erased. One nothing names an owner for is erased as before.
//
// CORE_ACCOUNT_ERASURE=off holds every task open (received and polled tasks are still recorded) until it is unset.
import { now } from '../db.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/accountDeletions/repo.ts';
import { inTx } from '../platform/db/index.ts';
import { deleteAccountWith, eraseWorkspacesAfterCommit, eraseWorkspacesIn, type WorkspaceErasure } from '../accounts.ts';
import { userHash } from '../metrics/activity.ts';
import { log } from '../log.ts';
import { oidcSettings } from './config.ts';
import { CoreError, coreLifecycleRequest } from './core.ts';
import { alert } from './serviceToken.ts';
import { dropGrantsForSub } from '../mcpGateway/tokens.ts';
import { gatewayConfig } from '../mcpGateway/config.ts';
import { revokeCore } from './sessions.ts';
import { revokeAllGrantsOfUser } from '../data/oauth/repo.ts';

const SCOPE = 'core account erasure';
const ID_RE = /^[\w.:-]{1,200}$/;
const MAX_BACKOFF_MIN = 60;
export const POLL_EVERY_MS = 15 * 60_000;

export const erasureEnabled = (env: NodeJS.ProcessEnv = process.env) => (env.CORE_ACCOUNT_ERASURE ?? '').trim().toLowerCase() !== 'off';

export interface DeletionNotice {
  id: string;
  sub: string;
  deletedAt?: unknown;
  eraseBy?: unknown;
  /** The keys of data.former_member_ids (org ids); the former-member ids themselves are dropped. */
  orgIds?: string[];
}

/** The org ids of a former_member_ids object (keys only; at most 500, well-formed only). */
export function formerMemberOrgIds(v: unknown): string[] {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
  return Object.keys(v as Record<string, unknown>).filter((k) => ID_RE.test(k)).slice(0, 500);
}

const iso = (v: unknown) => (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? v : null);

/** Validate a webhook's / list entry's ids. Null when unusable. */
export function deletionNotice(id: unknown, sub: unknown, deletedAt?: unknown, eraseBy?: unknown, formerMemberIds?: unknown): DeletionNotice | null {
  if (typeof id !== 'string' || !ID_RE.test(id) || typeof sub !== 'string' || !ID_RE.test(sub) || sub === 'deleted-user') return null;
  return { id, sub, deletedAt, eraseBy, orgIds: formerMemberOrgIds(formerMemberIds) };
}

/** Record a task (webhook or poll). 'queued' when new, else 'duplicate'. Starts the runner. */
export async function recordDeletion(n: DeletionNotice, source: 'webhook' | 'poll'): Promise<'queued' | 'duplicate'> {
  const isNew = await withSystemScope(SCOPE, async (db) => {
    const fresh = await repo.insertDeletion(db, { id: n.id, sub: n.sub, deletedAt: iso(n.deletedAt), eraseBy: iso(n.eraseBy), source }, now());
    if (n.orgIds?.length) await repo.addOrgIds(db, n.id, n.orgIds);
    return fresh;
  });
  if (isNew) log.info('core account deletion received', { deletionId: n.id, source });
  // The MCP gateway's grants go now, not when the (deferred, possibly held) erasure finishes: revoked at the core best
  // effort, rows deleted. Idempotent, so a duplicate delivery repeats it harmlessly.
  await dropGrantsForSub(n.sub, gatewayConfig()).catch((err) => log.error('mcp gateway grant drop failed', { deletionId: n.id, err: errText(err) }));
  // Every other way in ends now too, not at erasure: core tokens issued until now, web sessions, sockets, and the
  // connections made with Notivelo's own OAuth server (AI connectors: their nvo_ access tokens answer 401 at once).
  // Idempotent as well. A failure is logged, not thrown: the task is recorded and erasure removes the account anyway.
  // Only for a sub we hold an account for: otherwise the revocation row would be the only data about it and turn the
  // confirm's "no_data" into "erased". An account imported with id = sub (v1.1) has its connections revoked directly.
  await (async () => {
    const userIds = await withSystemScope(SCOPE, async (db) => {
      const ids = await repo.usersForSub(db, n.sub);
      for (const u of ids) await revokeAllGrantsOfUser(db, u, now());
      return ids;
    });
    if (userIds.length) await revokeCore(n.sub, null, 'account.deleted');
  })().catch((err) => log.error('core account deletion: revocation failed', { deletionId: n.id, err: errText(err) }));
  kick();
  return isNew ? 'queued' : 'duplicate';
}

// ── The runner (single-flight) ──

let running: Promise<number> | null = null;
let again = false;

function kick() {
  if (running) {
    again = true;
    return;
  }
  setImmediate(() => void runDeletions().catch(() => undefined));
}

/** Work every due task (erase, then confirm). Returns how many were handled. Single-flight. */
export function runDeletions(): Promise<number> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    let n = 0;
    try {
      if (!erasureEnabled()) {
        const open = await withSystemScope(SCOPE, (db) => repo.dueDeletions(db, now(), 1));
        if (open.length) log.warn('core account erasure is off (CORE_ACCOUNT_ERASURE=off): deletion tasks held open');
        return 0;
      }
      do {
        again = false;
        const rows = await withSystemScope(SCOPE, (db) => repo.dueDeletions(db, now(), 20));
        for (const r of rows) {
          await handleTask(r);
          n++;
        }
        if (rows.length === 20) again = true;
      } while (again);
    } finally {
      running = null;
    }
    return n;
  })();
  return running;
}

async function handleTask(r: repo.DeletionRow): Promise<void> {
  let row: repo.DeletionRow | undefined = r;
  if (row.status === 'open') {
    try {
      await eraseTask(row);
    } catch (err) {
      await retryLater(row, `erase: ${errText(err)}`);
      return;
    }
    row = await withSystemScope(SCOPE, (db) => repo.deletion(db, r.deletion_id));
  }
  if (row?.status === 'erased') await confirmTask(row);
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

const COUNT_KEYS = ['accounts_deleted', 'workspaces_deleted', 'notebooks_deleted', 'pages_deleted', 'tasks_deleted', 'files_deleted', 'core_records_deleted'] as const;

/** Test seam: runs inside the erasure's last transaction, after the mark on kept personal workspaces (a throw rolls all of it back). */
export const erasureHooks: { afterMark?: () => void | Promise<void> } = {};

/**
 * Erase everything held for the task's sub, and mark the task erased in the same transaction as the last step.
 * Idempotent: a re-run after a crash finds the accounts already gone and purges nothing twice.
 */
export async function eraseTask(r: repo.DeletionRow): Promise<void> {
  const sub = r.sub;
  if (!sub) throw new Error('task has no sub');
  const afterCommit: WorkspaceErasure[] = [];
  await withSystemScope(SCOPE, async (db) => {
    const userIds = await repo.usersForSub(db, sub);
    // The account's personal orgs (contract §5.3), open or already closed by the core, with or without a membership
    // left. Recorded on the task first (committed on its own): once the account is deleted, the workspaces it created
    // no longer say so, and a resumed run must still find them.
    const found = await repo.personalOrgsOf(db, sub, userIds, repo.orgIdsOf(r));
    const known = await repo.addOrgIds(db, r.deletion_id, found.map((o) => o.org_id));
    // Personal orgs whose workspace is the account's alone: the workspace, its org caches and inbox rows go. A personal
    // org someone else still uses (should not happen) stays with its caches; only the sub's own rows go.
    // Not one that is shown to be someone else's (the sub was a member or guest there): that workspace, its caches and
    // the other subs' mirror rows stay, whoever is left in it, and only the sub's own rows go, as for a team org.
    const others = await repo.personalOrgsOfOthers(db, sub, known);
    const orgs: string[] = [];
    for (const o of await repo.personalOrgsOf(db, sub, userIds, known)) {
      if (await repo.otherMemberIn(db, o.workspace_id, userIds)) continue;
      if (others.includes(o.org_id)) log.warn('core account erasure: personal workspace of another owner kept', { deletionId: r.deletion_id, orgId: o.org_id });
      else orgs.push(o.org_id);
    }
    // The personal orgs the sub owns (not those it is a guest in). One whose workspace stays because someone else is
    // in it is marked in finish(): the closed-org retention job needs that as its proof once this task has forgotten
    // the sub (data/accountDeletions/repo.ts personalOwnerDeleted).
    // Recorded on the task before anything is erased, and read back from there: once one of the sub's accounts is
    // deleted its workspaces no longer name it as creator, and a resumed run would not find them owned.
    // Never one taken out above: the mark says "the owner was erased", and that workspace's owner was not.
    const owned = (await repo.addOwnedOrgIds(db, r.deletion_id, await repo.personalOrgsOwnedBy(db, sub, userIds, known))).filter((o) => !others.includes(o));
    const counts: Record<(typeof COUNT_KEYS)[number], number> = Object.fromEntries(COUNT_KEYS.map((k) => [k, 0])) as never;
    let gonePages: string[] = [];
    const finish = async (tx: typeof db) => {
      // Personal-org workspaces deleteAccount did not reach (no membership left: the core closed the org and ended the
      // membership before account.deleted). Same transaction as the task's erased mark.
      const left: string[] = [];
      for (const org of orgs) {
        const m = await repo.personalWorkspaceOf(tx, org);
        if (m && !(await repo.otherMemberIn(tx, m.workspace_id, userIds))) left.push(m.workspace_id);
      }
      const e = await eraseWorkspacesIn(tx, left);
      await repo.markErasedOwner(tx, owned); // the rows of the workspaces just deleted are gone: only kept ones are marked
      await erasureHooks.afterMark?.();
      afterCommit.push(e);
      gonePages = e.pageIds;
      counts.workspaces_deleted += e.counts.workspaces_deleted;
      counts.notebooks_deleted += e.counts.notebooks_deleted;
      counts.pages_deleted += e.counts.pages_deleted;
      counts.tasks_deleted += e.counts.tasks_deleted;
      counts.files_deleted += e.counts.files_deleted;
      const purged = await repo.purgeSub(tx, sub, userIds, orgs);
      counts.core_records_deleted += Object.values(purged).reduce((a, b) => a + b, 0);
      const held = counts.accounts_deleted > 0 || counts.core_records_deleted > 0 || counts.workspaces_deleted > 0;
      await repo.markErased(tx, r.deletion_id, held ? 'erased' : 'no_data', held ? counts : null, now());
    };
    for (let i = 0; i < userIds.length; i++) {
      const uid = userIds[i];
      const last = i === userIds.length - 1;
      const out = await deleteAccountWith(db, uid, {
        coreErasure: true,
        inTransaction: async (tx) => {
          await repo.purgeUserLeftovers(tx, [uid], [userHash(uid)]);
          if (last) {
            counts.accounts_deleted++;
            await finish(tx);
            return { gonePages };
          }
        },
      });
      if (out === false) {
        // Gone between the lookup and now (a concurrent local deletion): nothing of it to count.
        if (last) await inTx(db, (tx) => finish(tx));
        continue;
      }
      if (!last) counts.accounts_deleted++;
      counts.workspaces_deleted += out.workspaces_deleted;
      counts.notebooks_deleted += out.notebooks_deleted;
      counts.pages_deleted += out.pages_deleted;
      counts.tasks_deleted += out.tasks_deleted;
      counts.files_deleted += out.files_deleted;
      // The last account's own numbers are only known after its transaction (which already marked the task erased):
      // store the final counts. Only the counts change; a crash right here confirms slightly lower counts.
      if (last) await repo.setDeletionCounts(db, r.deletion_id, counts);
    }
    if (!userIds.length) await inTx(db, (tx) => finish(tx));
  });
  for (const e of afterCommit) eraseWorkspacesAfterCommit(e);
  log.info('core account erased', { deletionId: r.deletion_id });
}

/** The confirm body stored with the task (contract §2.5). */
export function confirmBody(row: Pick<repo.DeletionRow, 'result' | 'counts'>): Record<string, unknown> {
  if (row.result !== 'erased') return { result: 'no_data' };
  let counts: Record<string, number> = {};
  try {
    const parsed = row.counts ? (JSON.parse(row.counts) as Record<string, unknown>) : {};
    for (const [k, v] of Object.entries(parsed)) if (Number.isInteger(v) && (v as number) >= 0) counts[k] = v as number;
  } catch {
    counts = {};
  }
  return { result: 'erased', counts, retained: [] };
}

async function confirmTask(row: repo.DeletionRow): Promise<void> {
  const sub = row.sub;
  if (!sub) return void (await withSystemScope(SCOPE, (db) => repo.finishDeletion(db, row.deletion_id, 'failed', now(), 'no sub to confirm')));
  const s = oidcSettings();
  if (!s || !s.coreApiEnabled) return retryLater(row, 'the core /v1 API is not configured');
  let r: { status: number; body: unknown };
  try {
    r = await coreLifecycleRequest('POST', `/accounts/${encodeURIComponent(sub)}/deletions/${encodeURIComponent(row.deletion_id)}/confirm`, {
      body: confirmBody(row),
      headers: { 'idempotency-key': row.deletion_id },
    });
  } catch (err) {
    return retryLater(row, `confirm: ${errText(err)}`);
  }
  const code = r.body && typeof r.body === 'object' ? (r.body as { error?: unknown }).error : undefined;
  if (r.status >= 200 && r.status < 300) {
    await withSystemScope(SCOPE, (db) => repo.finishDeletion(db, row.deletion_id, 'confirmed', now(), null));
    log.info('core account deletion confirmed', { deletionId: row.deletion_id, result: row.result });
    return;
  }
  if (r.status === 409) {
    // deletion_not_open: cancelled, already confirmed by another path, or closed at the core. Terminal, never retried.
    await withSystemScope(SCOPE, (db) => repo.finishDeletion(db, row.deletion_id, 'closed', now(), `409 ${typeof code === 'string' ? code : ''}`.trim()));
    log.warn('core account deletion no longer open at the core', { deletionId: row.deletion_id, error: code });
    return;
  }
  if (r.status === 404 || r.status === 400 || r.status === 422) {
    await withSystemScope(SCOPE, (db) => repo.finishDeletion(db, row.deletion_id, 'failed', now(), `${r.status} ${typeof code === 'string' ? code : ''}`.trim()));
    alert('core_deletion_confirm_refused', { deletionId: row.deletion_id, status: r.status, error: code });
    return;
  }
  if (r.status === 403) alert('core_deletion_scope_missing', { deletionId: row.deletion_id, error: code });
  return retryLater(row, `confirm: ${r.status}${typeof code === 'string' ? ` ${code}` : ''}`);
}

async function retryLater(row: repo.DeletionRow, error: string): Promise<void> {
  const attempts = (row.attempts ?? 0) + 1;
  const mins = Math.min(MAX_BACKOFF_MIN, 2 ** (attempts - 1));
  const next = new Date(Date.now() + mins * 60_000).toISOString();
  await withSystemScope(SCOPE, (db) => repo.retryDeletion(db, row.deletion_id, attempts, next, error));
  log.warn('core account deletion will be retried', { deletionId: row.deletion_id, status: row.status, attempts, next, error });
  if (row.erase_by && Date.parse(row.erase_by) <= Date.now()) alert('core_deletion_overdue', { deletionId: row.deletion_id, status: row.status, eraseBy: row.erase_by });
  else if (attempts >= 4) alert('core_deletion_retrying', { deletionId: row.deletion_id, status: row.status, attempts });
}

// ── The safety net: GET /v1/deletions?status=open ──

let polling: Promise<number> | null = null;

/** Record every open deletion the core lists for this app (paged). Returns how many were new or re-opened. */
export function pollDeletions(maxPages = 20): Promise<number> {
  const s = oidcSettings();
  if (!s || !s.coreApiEnabled) return Promise.resolve(0);
  polling ??= (async () => {
    let added = 0;
    try {
      let cursor: string | null = null;
      for (let page = 0; page < maxPages; page++) {
        const q = new URLSearchParams({ status: 'open', limit: '100', ...(cursor ? { cursor } : {}) });
        const r = await coreLifecycleRequest('GET', `/deletions?${q}`);
        if (r.status === 403) {
          alert('core_deletion_scope_missing', { path: '/deletions' });
          return added;
        }
        if (r.status < 200 || r.status >= 300) throw new CoreError(`core /deletions returned ${r.status}`, r.status, r.body);
        const body = (r.body ?? {}) as { deletions?: unknown; next_cursor?: unknown };
        const list = Array.isArray(body.deletions) ? body.deletions : [];
        for (const d of list as Array<Record<string, unknown>>) {
          if (d?.status !== undefined && d.status !== 'open') continue;
          const n = deletionNotice(d?.id, d?.sub, d?.deleted_at, d?.erase_by, d?.former_member_ids);
          if (!n) continue;
          const reopened = await withSystemScope(SCOPE, async (db) => {
            const fresh = await repo.insertDeletion(db, { id: n.id, sub: n.sub, deletedAt: iso(n.deletedAt), eraseBy: iso(n.eraseBy), source: 'poll' }, now());
            if (n.orgIds?.length) await repo.addOrgIds(db, n.id, n.orgIds);
            if (fresh) return true;
            // Held as confirmed/closed here but still open at the core: our confirm's answer was lost. Send it again.
            return repo.reopenForConfirm(db, n.id, n.sub, now());
          });
          if (reopened) added++;
        }
        cursor = typeof body.next_cursor === 'string' && body.next_cursor ? body.next_cursor : null;
        if (!cursor) break;
      }
      if (added) log.info('core account deletions picked up by the poll', { count: added });
    } catch (err) {
      log.warn('core deletions poll failed', { err: errText(err) });
    } finally {
      polling = null;
    }
    if (added) kick();
    return added;
  })();
  return polling;
}

/**
 * Start-up poll and run, then the tick: the runner every `everyMs` (retries come due) and the poll every 15 min.
 * Returns a stop function.
 */
export function startAccountErasureWorker(everyMs = 60_000, pollEveryMs = POLL_EVERY_MS): () => void {
  const pollIfCore = () => {
    const s = oidcSettings();
    if (s?.coreApiEnabled) void pollDeletions().catch(() => undefined);
  };
  setImmediate(() => {
    void runDeletions().catch(() => undefined);
    pollIfCore();
  });
  const t = setInterval(() => void runDeletions().catch(() => undefined), everyMs);
  const p = setInterval(pollIfCore, pollEveryMs);
  t.unref();
  p.unref();
  return () => {
    clearInterval(t);
    clearInterval(p);
  };
}

/** Counts per status (admin status page; no subs, no ids). */
export const deletionStatus = () =>
  withSystemScope(SCOPE, async (db) => Object.fromEntries((await repo.deletionCounts(db)).map((r) => [r.status, Number(r.n)])));
