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
// until it is confirmed, and of those only the ones mapped to a workspace here): content the account wrote in
// workspaces that stay is attributed to the "Deleted user" stand-in, as for any deleted account.
//
// Personal orgs (contract §5.3; docs/design/core-account-erasure.md, "Whose personal org"). A personal org's workspace
// is deleted only when ALL of this holds; team-org workspaces are never erased here:
//   (a) the org id is a key of the core's former_member_ids map (stored on the task), or the membership mirror names
//       the sub as owner, or it is the event's personal_org_id (provisional), and nothing says otherwise (the mirror
//       names another owner; a different personal_org_id);
//   (b) and (c) a fresh GET /v1/orgs/{id}, made outside any transaction, says kind personal and status closed. Fresh
//       means: read in the attempt that deletes. A `clear:` entry stored by an earlier attempt is asked again;
//   (d) nobody else is in the workspace, has a page or notebook shared with them in it, or has work in it
//       (repo.othersInWorkspace), asked before any of the sub's accounts is deleted and again where it is deleted.
// Otherwise the workspace stays:
//   - someone else's (not (a), and the mirror names another owner, a living account that is not the sub's created the
//     workspace, or the event names another personal org): kept and logged, the task is confirmed as normal. It is not
//     a kept record of this person. A workspace mapped here as a team org is never looked at by the erasure: it stays,
//     and the task is confirmed as normal.
//   - the core does not answer, or says the org is not closed: the whole task waits (nothing is deleted or confirmed)
//     and is looked at again after 1 to 60 minutes, for 24 hours from when it was recorded (one alert,
//     core_deletion_waiting, which says "not closed" or "no usable answer" and with what; a 403 also raises
//     core_deletion_scope_missing; not counted as failed attempts). After that: unknown.
//   - unknown (nothing names an owner, the evidence conflicts, the core answers 404, names no kind we know, or calls
//     an org that is mapped here as personal a team org) or shared ((d) fails): the
//     accounts and the sub's own rows are erased, the workspace is kept with a kept: entry on the task, and the task
//     is NOT confirmed: the core's confirmation can't be taken back and the task never returns. It stays `erased`
//     with a far-future retry time (repo.KEPT_UNTIL), is alerted (core_deletion_kept, at most once a day) and waits
//     for an operator's decision or for the workspace to go. Nothing deletes such a workspace automatically.
// A workspace with no org mapping that the sub's accounts own alone follows (d) too ("kept:shared:ws:<workspace>").
//
// CORE_ACCOUNT_ERASURE=off holds every task open (received and polled tasks are still recorded) until it is unset.
import { now } from '../db.ts';
import { DB_DRIVER } from '../config.ts';
import { withSystemScope } from '../data/db.ts';
import * as repo from '../data/accountDeletions/repo.ts';
import { inTx } from '../platform/db/index.ts';
import { deleteAccountWith, ErasureChanged, eraseWorkspacesAfterCommit, eraseWorkspacesIn, type ErasureRule, type WorkspaceErasure } from '../accounts.ts';
import { userHash } from '../metrics/activity.ts';
import { log } from '../log.ts';
import { oidcSettings } from './config.ts';
import { CoreError, coreLifecycleRequest } from './core.ts';
import { recheckOrg } from './coreDirectory.ts';
import { heldNow, HOLD_ENV, readRetentionHold } from './retentionHold.ts';
import { orgIdsMatching } from '../data/coreAuthority/repo.ts';
import { alert } from './serviceToken.ts';
import { dropGrantsForSub } from '../mcpGateway/tokens.ts';
import { gatewayConfig } from '../mcpGateway/config.ts';
import { revokeCore } from './sessions.ts';
import { revokeAllGrantsOfUser } from '../data/oauth/repo.ts';

const SCOPE = 'core account erasure';
const ID_RE = /^[\w.:-]{1,200}$/;
const MAX_BACKOFF_MIN = 60;
export const POLL_EVERY_MS = 15 * 60_000;
/** How long a task waits for the core to report a personal org closed, from when it was recorded. Then: unknown, kept. */
export const WAIT_FOR_CORE_MS = 24 * 3600_000;
const KEPT_ALERT_EVERY_MS = 24 * 3600_000;
/** How old the first org read of an attempt may be when its last one is in. Older: all are read again. */
const READS_FRESH_MS = 30_000;

export const erasureEnabled = (env: NodeJS.ProcessEnv = process.env) => (env.CORE_ACCOUNT_ERASURE ?? '').trim().toLowerCase() !== 'off';

export interface DeletionNotice {
  id: string;
  sub: string;
  deletedAt?: unknown;
  eraseBy?: unknown;
  /** The keys of data.former_member_ids (org ids); the former-member ids themselves are dropped. */
  orgIds?: string[];
  /** data.personal_org_id (provisional name, core 1.19.0): the erased account's personal org. */
  personalOrgId?: string | null;
}

/**
 * The org ids of a former_member_ids object: its keys, in any number (the core has no cap). A map that is not an
 * object, or has a key that is not an id, is malformed and counts as no map: half a map would read as "not in that
 * org" for every key left out.
 */
export function formerMemberOrgIds(v: unknown): string[] {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
  const keys = Object.keys(v as Record<string, unknown>);
  return keys.every((k) => ID_RE.test(k)) ? keys : [];
}

const iso = (v: unknown) => (typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? v : null);

/** Validate a webhook's / list entry's ids. Null when unusable. */
export function deletionNotice(id: unknown, sub: unknown, deletedAt?: unknown, eraseBy?: unknown, formerMemberIds?: unknown, personalOrgId?: unknown): DeletionNotice | null {
  if (typeof id !== 'string' || !ID_RE.test(id) || typeof sub !== 'string' || !ID_RE.test(sub) || sub === 'deleted-user') return null;
  return { id, sub, deletedAt, eraseBy, orgIds: formerMemberOrgIds(formerMemberIds), personalOrgId: typeof personalOrgId === 'string' && ID_RE.test(personalOrgId) ? personalOrgId : null };
}

/** Record a task (webhook or poll). 'queued' when new, else 'duplicate'. Starts the runner. */
export async function recordDeletion(n: DeletionNotice, source: 'webhook' | 'poll'): Promise<'queued' | 'duplicate'> {
  const isNew = await withSystemScope(SCOPE, async (db) => {
    const fresh = await repo.insertDeletion(db, { id: n.id, sub: n.sub, deletedAt: iso(n.deletedAt), eraseBy: iso(n.eraseBy), source }, now());
    await repo.addMapKeys(db, n.id, n.orgIds ?? [], n.personalOrgId ?? null);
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
        if (await reviewKept()) again = true;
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
      if (err instanceof NotYet) await waitLater(row, err);
      else await retryLater(row, `erase: ${errText(err)}`);
      return;
    }
    row = await withSystemScope(SCOPE, (db) => repo.deletion(db, r.deletion_id));
  }
  if (row?.status === 'erased') await confirmTask(row);
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

const COUNT_KEYS = ['accounts_deleted', 'workspaces_deleted', 'notebooks_deleted', 'pages_deleted', 'tasks_deleted', 'files_deleted', 'core_records_deleted'] as const;

/**
 * Test seams. afterMark: inside the erasure's last transaction, after the mark on kept personal workspaces (a throw
 * rolls all of it back). afterOrgRead: after each org read of an attempt (`pass` 1, or 2 when they are made again).
 * beforeErase: between the decision and the deleting transaction. readsFreshMs: READS_FRESH_MS for a test.
 */
export const erasureHooks: {
  afterMark?: () => void | Promise<void>;
  afterOrgRead?: (orgId: string, pass: number) => void | Promise<void>;
  beforeErase?: () => void | Promise<void>;
  readsFreshMs?: number;
  /** Before the transaction of an operator's `delete` of a kept workspace (keptWorkspaces.ts). */
  beforeKeptDelete?: () => void | Promise<void>;
  /** In the review of a kept task, after it read the task and before it writes the far-future retry time. */
  beforeKeptWrite?: (deletionId: string) => void | Promise<void>;
} = {};

/** The core has not said yet that a personal org is closed: nothing is deleted, the task is retried (WAIT_FOR_CORE_MS). */
class NotYet extends Error {
  /** `noAnswer`: what the core gave instead of a usable answer, per kind ('403', '503', 'error', …). */
  constructor(
    message: string,
    readonly noAnswer: string[] = [],
  ) {
    super(message);
  }
}

interface Decided {
  userIds: string[];
  rule: ErasureRule;
  /** The personal orgs whose workspace may be deleted, as read when decided. */
  orgs: repo.OwnershipEvidence[];
}

/**
 * Decide, before anything is erased, what happens to each personal org found for the sub and to each unmapped
 * workspace its accounts own alone (the rule at the top of this file). Decisions are written on the task.
 * A `kept:` entry is final for the erasure: its target is not asked about again. A `clear:` entry is not. Every
 * attempt asks all of it again for each org it would delete the workspace of, whether new or stored `clear:` by an
 * earlier attempt (a retry, a restart, the wait for the core): whose it is (a), a fresh read of the org at the core
 * (b)/(c), and (d) in full, right before the deleting transaction, which then only looks for members and shares. An
 * old "closed" is never enough: the org may be open again, and someone may have been let in, written and left. The
 * answer for a stored `clear:` is taken as for a new org (kept, unknown, or the task waits), and the entry goes when
 * it no longer holds. What the stored entry is for: it remembers that (d) held before any of the sub's accounts was
 * deleted. Once one is (`begun`, or none is left: deleted here meanwhile), the sub's own work names the stand-in, so
 * for a stored `clear:` (d) then counts living accounts only.
 * The core is asked outside any transaction, and the reads one attempt deletes on are no older than READS_FRESH_MS
 * when the last of them is in. Throws NotYet while the core's answer is awaited.
 */
async function decide(id: string, sub: string): Promise<Decided> {
  const read = () =>
    withSystemScope(SCOPE, async (db) => {
      const row = await repo.deletion(db, id);
      if (!row) throw new Error('task is gone');
      const userIds = await repo.usersForSub(db, sub);
      // The account's personal orgs, open or already closed by the core, with or without a membership left. Recorded
      // on the task first: once the account is deleted, the workspaces it created no longer say so.
      const found = await repo.personalOrgsOf(db, sub, userIds, repo.orgIdsOf(row));
      await repo.addOrgIds(db, id, found.map((o) => o.org_id));
      return { row, userIds, facts: repo.taskFacts(row), ev: await repo.ownershipEvidence(db, sub, found.map((o) => o.org_id)) };
    });
  type Facts = ReturnType<typeof repo.taskFacts>;
  const keptAlready = (f: Facts, target: string) => f.kept.some((k) => k.target === target);
  const holds = (f: Facts, e: repo.OwnershipEvidence) => f.keys.includes(e.org_id) || f.pid === e.org_id || e.mirrorOwner;
  let p = await read();
  // A key is stored only for an org mapped here when the map arrived. Before "not a key" decides anything, the core's
  // list is read once more (it carries the map as long as the task is open), so a mapping that appeared since counts.
  if (p.ev.some((e) => !keptAlready(p.facts, e.org_id) && !holds(p.facts, e))) {
    await pollDeletions().catch(() => undefined); // not read: decided without it, which can only keep more
    p = await read();
  }
  const stored = (org: string) => p.facts.clear.includes(org);
  const add: string[] = [];
  const drop: string[] = []; // stored clear: entries that no longer hold
  const owned: string[] = [];
  const ask: repo.OwnershipEvidence[] = [];
  const unknowns: string[] = [];
  const notClear = (org: string) => {
    if (stored(org) && !drop.includes(repo.clearEntry(org))) drop.push(repo.clearEntry(org));
  };
  const unknown = (org: string) => {
    notClear(org);
    unknowns.push(org);
    add.push(repo.keptEntry({ reason: 'unknown', target: org }));
  };
  for (const e of p.ev) {
    if (keptAlready(p.facts, e.org_id)) {
      notClear(e.org_id); // never both: kept wins
      continue;
    }
    const a = holds(p.facts, e);
    const against = e.otherOwner || (!!p.facts.pid && p.facts.pid !== e.org_id) || (!a && e.otherCreator);
    if (a && !against) {
      owned.push(e.org_id);
      ask.push(e);
    } else if (!a && against) {
      notClear(e.org_id);
      log.warn('core account erasure: personal workspace of another owner kept', { deletionId: id, orgId: e.org_id });
    } else unknown(e.org_id); // nothing names an owner, or the evidence conflicts
  }
  // (b) and (c): one fresh read per org, stored clear: or not. If the reads took so long that the first answer is
  // old when the last one is in (a core that answers slowly, or not at all, for one org), all are made once more;
  // if they are slow again, the attempt ends with nothing deleted and is retried.
  type Answer = 'closed' | 'waiting' | 'unknown' | 'team';
  const answers = new Map<string, Answer>();
  // Why an org waits: 'status <what the core said>' for an answer that is not "closed", else what came instead of an
  // answer (the HTTP status, or 'error'). An operator must be able to tell the expected wait from a fault.
  const notClosed = new Map<string, string>();
  const noAnswer = new Map<string, string>();
  const fresh = erasureHooks.readsFreshMs ?? READS_FRESH_MS;
  for (let pass = 1; ask.length; pass++) {
    const began = Date.now();
    for (const e of ask) {
      let g: Awaited<ReturnType<typeof recheckOrg>> | null = null;
      try {
        g = await recheckOrg(e.org_id, { key: true });
        noAnswer.delete(e.org_id);
      } catch (err) {
        noAnswer.set(e.org_id, err instanceof CoreError && err.status && err.status !== 200 ? String(err.status) : err instanceof CoreError && err.status === 200 ? 'unusable' : 'error');
      }
      notClosed.delete(e.org_id);
      if (g?.found && g.kind === 'personal' && g.status !== 'closed') notClosed.set(e.org_id, g.status ?? 'none');
      await erasureHooks.afterOrgRead?.(e.org_id, pass);
      if (!g) answers.set(e.org_id, 'waiting');
      else if (!g.found) answers.set(e.org_id, 'unknown'); // 404 never means closed
      else if (g.kind === 'team') answers.set(e.org_id, 'team');
      else if (g.kind !== 'personal') answers.set(e.org_id, 'unknown'); // no kind, or one we do not know: not "team"
      else answers.set(e.org_id, g.status === 'closed' ? 'closed' : 'waiting');
    }
    if (Date.now() - began <= fresh) break;
    if (pass >= 2) throw new Error('the core answered too slowly: its org reads are asked again');
  }
  const closed: repo.OwnershipEvidence[] = [];
  const waiting: string[] = [];
  for (const e of ask) {
    const said = answers.get(e.org_id);
    if (said === 'closed') closed.push(e);
    else if (said === 'waiting') waiting.push(e.org_id);
    else if (said === 'team') {
      // Every org asked about is mapped here as a personal one (repo.ownershipEvidence reads only such rows) and was
      // shown to be the sub's own by (a). The core calling it a team org contradicts our own record: kept as unknown,
      // with an entry, so the task is not confirmed while the person's workspace is still here.
      unknown(e.org_id);
      log.warn('core account erasure: mapped as personal here, a team org at the core: workspace kept, task not confirmed', { deletionId: id, orgId: e.org_id });
    } else unknown(e.org_id);
  }
  const wait = waiting.length > 0 && Date.now() - Date.parse(p.row.received_at) < WAIT_FOR_CORE_MS;
  if (waiting.length && !wait) {
    log.warn('core account erasure: the core did not report the personal org closed in time, workspace kept', { deletionId: id, orgs: waiting.length });
    for (const o of waiting) unknown(o);
  }
  return withSystemScope(SCOPE, async (db) => {
    // The sub's own by (a), before its mirror rows are purged: an operator's later decision needs to know.
    if (owned.length) await repo.addOwnedOrgIds(db, id, owned);
    // (d), before any account is deleted.
    const others = async (workspaceId: string, target: string) => {
      const why = await repo.othersInWorkspace(db, workspaceId, p.userIds, 'counts');
      add.push(why ? repo.keptEntry({ reason: 'shared', target }) : repo.clearEntry(target));
    };
    for (const e of closed) if (!stored(e.org_id)) await others(e.workspace_id, e.org_id);
    for (const ws of await repo.unmappedOwnedAlone(db, p.userIds)) if (!stored(`ws:${ws}`) && !keptAlready(p.facts, `ws:${ws}`)) await others(ws, `ws:${ws}`);
    // (d) again for what an earlier attempt found clear (and this one still does).
    const gone = p.facts.begun || !p.userIds.length ? 'ignored' : 'counts';
    for (const t of p.facts.clear) {
      if (drop.includes(repo.clearEntry(t))) continue;
      const ws = t.startsWith('ws:') ? t.slice(3) : p.ev.find((e) => e.org_id === t)?.workspace_id;
      if (!ws || !(await repo.othersInWorkspace(db, ws, p.userIds, gone))) continue;
      drop.push(repo.clearEntry(t));
      add.push(repo.keptEntry({ reason: 'shared', target: t }));
    }
    // A workspace kept as unknown: was anyone else in it? The same question, written down when the answer is no
    // ("alone:"), because it cannot be asked once the accounts are gone, and an operator may have such a workspace
    // deleted only with it. Asked again on a later attempt, like a clear.
    const wsOf = (org: string) => p.ev.find((e) => e.org_id === org)?.workspace_id;
    for (const org of unknowns) {
      const ws = wsOf(org);
      if (ws && !(await repo.othersInWorkspace(db, ws, p.userIds, 'counts'))) add.push(repo.aloneEntry(org));
    }
    for (const org of p.facts.alone) {
      const ws = wsOf(org);
      if (!ws || (await repo.othersInWorkspace(db, ws, p.userIds, gone))) drop.push(repo.aloneEntry(org));
    }
    if (drop.length) await repo.swapEntries(db, id, drop, []);
    await repo.addEntries(db, id, add);
    if (wait) {
      const uniq = (m: Map<string, string>) => [...new Set(waiting.flatMap((o) => (m.has(o) ? [m.get(o)!] : [])))].sort();
      const open = waiting.filter((o) => notClosed.has(o)).length;
      const parts = [
        ...(open ? [`${open} not closed at the core (status ${uniq(notClosed).join(', ')})`] : []),
        ...(waiting.length - open ? [`${waiting.length - open} without a usable answer (${uniq(noAnswer).join(', ')})`] : []),
      ];
      throw new NotYet(`waiting for the core to report ${waiting.length} personal org(s) closed: ${parts.join('; ')}`, uniq(noAnswer));
    }
    const facts = repo.taskFacts(await repo.deletion(db, id));
    const rule: ErasureRule = { deletable: new Map(), kept: new Set(), mine: p.userIds };
    const orgs: repo.OwnershipEvidence[] = [];
    // Deletable: a clear: entry, no kept: entry, and for an org this attempt's own read said personal and closed.
    const clear = (target: string) => facts.clear.includes(target) && !facts.kept.some((k) => k.target === target);
    for (const e of p.ev) {
      if (!clear(e.org_id) || answers.get(e.org_id) !== 'closed') rule.kept.add(e.workspace_id);
      else {
        rule.deletable.set(e.workspace_id, e.org_id);
        orgs.push(e);
      }
    }
    for (const t of facts.clear) if (t.startsWith('ws:') && clear(t)) rule.deletable.set(t.slice(3), t);
    for (const k of facts.kept) if (k.target.startsWith('ws:')) rule.kept.add(k.target.slice(3));
    return { userIds: p.userIds, rule, orgs };
  });
}

/**
 * Erase everything held for the task's sub, and mark the task erased in the same transaction as the last step.
 * Idempotent: a re-run after a crash finds the accounts already gone and purges nothing twice.
 * A workspace that turns out, where it would be deleted, not to be what was decided on (ErasureChanged: the
 * transaction rolled back) is recorded as kept and everything is decided again, at most three times in one run.
 */
export async function eraseTask(r: repo.DeletionRow): Promise<void> {
  const sub = r.sub;
  if (!sub) throw new Error('task has no sub');
  for (let n = 1; ; n++) {
    try {
      await eraseOnce(r.deletion_id, sub);
      break;
    } catch (err) {
      if (!(err instanceof ErasureChanged)) throw err;
      const { target, reason } = err;
      if (target && reason) await withSystemScope(SCOPE, (db) => repo.swapEntries(db, r.deletion_id, [repo.clearEntry(target)], [repo.keptEntry({ reason: 'shared', target })]));
      if (n >= 3) throw err;
    }
  }
  log.info('core account erased', { deletionId: r.deletion_id });
}

async function eraseOnce(id: string, sub: string): Promise<void> {
  const d = await decide(id, sub);
  await erasureHooks.beforeErase?.();
  const afterCommit: WorkspaceErasure[] = [];
  await withSystemScope(SCOPE, async (db) => {
    const userIds = await repo.usersForSub(db, sub);
    const erasure: ErasureRule = { ...d.rule, mine: [...new Set([...d.userIds, ...userIds])] };
    const counts: Record<(typeof COUNT_KEYS)[number], number> = Object.fromEntries(COUNT_KEYS.map((k) => [k, 0])) as never;
    let gonePages: string[] = [];
    const finish = async (tx: typeof db) => {
      // Personal-org workspaces deleteAccount did not reach (no membership left: the core closed the org and ended the
      // membership before account.deleted). Same transaction as the task's erased mark. Read again here: the same
      // mapping, not gone back to a live status, and still nobody else's.
      const left: string[] = [];
      for (const o of d.orgs) {
        const m = await repo.personalWorkspaceOf(tx, o.org_id);
        if (!m) continue;
        if (m.workspace_id !== o.workspace_id || (m.org_status !== o.org_status && m.org_status !== 'closed')) throw new ErasureChanged(null, null);
        const why = await repo.othersInWorkspace(tx, m.workspace_id, erasure.mine, 'ignored', 'access');
        if (why) throw new ErasureChanged(o.org_id, why);
        left.push(m.workspace_id);
      }
      const e = await eraseWorkspacesIn(tx, left);
      // A personal org of the sub whose workspace stays for other people is marked: the closed-org retention job needs
      // that and never deletes a marked workspace (data/accountDeletions/repo.ts personalOwnerDeleted).
      const kept = repo.taskFacts(await repo.deletion(tx, id)).kept;
      await repo.markErasedOwner(tx, kept.filter((k) => k.reason === 'shared' && !k.target.startsWith('ws:')).map((k) => k.target));
      await erasureHooks.afterMark?.();
      afterCommit.push(e);
      gonePages = e.pageIds;
      counts.workspaces_deleted += e.counts.workspaces_deleted;
      counts.notebooks_deleted += e.counts.notebooks_deleted;
      counts.pages_deleted += e.counts.pages_deleted;
      counts.tasks_deleted += e.counts.tasks_deleted;
      counts.files_deleted += e.counts.files_deleted;
      // The org caches go only for the orgs whose workspace may go; for a kept one only the sub's own rows.
      const purged = await repo.purgeSub(tx, sub, userIds, d.orgs.map((o) => o.org_id));
      counts.core_records_deleted += Object.values(purged).reduce((a, b) => a + b, 0);
      const held = counts.accounts_deleted > 0 || counts.core_records_deleted > 0 || counts.workspaces_deleted > 0;
      await repo.markErased(tx, id, held ? 'erased' : 'no_data', held ? counts : null, now(), kept.length > 0);
    };
    for (let i = 0; i < userIds.length; i++) {
      const uid = userIds[i];
      const last = i === userIds.length - 1;
      const out = await deleteAccountWith(db, uid, {
        coreErasure: true,
        erasure,
        inTransaction: async (tx) => {
          await repo.purgeUserLeftovers(tx, [uid], [userHash(uid)]);
          if (!last) await repo.addEntries(tx, id, [repo.BEGUN_ENTRY]);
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
      if (last) await repo.setDeletionCounts(db, id, counts);
    }
    if (!userIds.length) await inTx(db, (tx) => finish(tx));
  });
  for (const e of afterCommit) eraseWorkspacesAfterCommit(e);
}

/**
 * Erased tasks that keep a workspace (a kept: entry): never confirmed while an entry is left. Looked at on every run:
 * an entry whose workspace (or org mapping) is gone is dropped, and with none left the task confirms as normal. The
 * others are alerted, on entry and then at most once a day (core_deletion_kept: deletion id, entries, no sub; past
 * erase_by also core_deletion_overdue); `attempts` counts the alerts and `last_error` holds when the last one went.
 * Nothing here deletes a workspace. Returns true when a task was freed to confirm.
 *
 * An operator can decide on a task's last entry while this runs (decideKept, another request or another replica). So
 * each task is read again right before it is looked at, and the write of the far-future time asks for a kept: entry
 * in its own statement (repo.keepUnconfirmed): it never lands on a task that is due for its confirm.
 */
/** The task's row is this transaction's until it ends (Postgres; repo.lockDeletion says why). First in the transaction. */
const lockTask = async (tx: Parameters<typeof repo.lockDeletion>[0], deletionId: string) => {
  if (DB_DRIVER === 'postgres') await repo.lockDeletion(tx, deletionId);
};

async function reviewKept(): Promise<boolean> {
  let freed = false;
  for (const listed of await withSystemScope(SCOPE, (db) => repo.keptDeletions(db))) {
    await withSystemScope(SCOPE, async (db) => {
      const row = await repo.deletion(db, listed.deletion_id);
      if (row?.status !== 'erased') return;
      const kept = repo.taskFacts(row).kept;
      if (!kept.length) return; // decided meanwhile: due for its confirm
      const gone: repo.KeptEntry[] = [];
      for (const k of kept) if (!(await repo.keptTargetExists(db, k.target))) gone.push(k);
      if (gone.length)
        await inTx(db, async (tx) => {
          await lockTask(tx, row.deletion_id); // an operator's decision on another entry is not written over
          await repo.swapEntries(tx, row.deletion_id, gone.map(repo.keptEntry), []);
        });
      if (gone.length === kept.length) {
        await repo.freeToConfirm(db, row.deletion_id);
        log.info('core account deletion: no workspace kept any more, confirming', { deletionId: row.deletion_id });
        freed = true;
        return;
      }
      const last = /^kept: alerted (\S+)/.exec(row.last_error ?? '')?.[1];
      const due = !last || Date.now() - Date.parse(last) >= KEPT_ALERT_EVERY_MS;
      if (due) {
        alert('core_deletion_kept', { deletionId: row.deletion_id, kept: kept.filter((k) => !gone.includes(k)).map((k) => `${k.reason}:${k.target}`), since: row.erased_at, eraseBy: row.erase_by });
        if (row.erase_by && Date.parse(row.erase_by) <= Date.now()) alert('core_deletion_overdue', { deletionId: row.deletion_id, status: row.status, eraseBy: row.erase_by });
      }
      await erasureHooks.beforeKeptWrite?.(row.deletion_id);
      // The far-future time is put back if someone cleared it: a task with a kept entry is never due.
      if (due || row.next_attempt_at !== repo.KEPT_UNTIL)
        await repo.keepUnconfirmed(db, row.deletion_id, due ? `kept: alerted ${new Date().toISOString()}` : row.last_error, (row.attempts ?? 0) + (due ? 1 : 0));
    });
  }
  return freed;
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
  // Never while a workspace is kept, whatever the retry time says: the core's confirmation can't be taken back.
  if (repo.taskFacts(row).kept.length) return;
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

/**
 * The task waits for the core to report a personal org closed (NotYet). That is an expected state, not a failed
 * attempt: `attempts` is not counted up and core_deletion_retrying is not raised. The next look comes after as long as
 * the task has waited so far (1 to 60 minutes), and no later than the end of the wait.
 *
 * One core_deletion_waiting per waiting task. It and last_error say whether the core answered "not closed" (with the
 * status) or gave no usable answer (with what came instead), so a fault at the core or in our key does not look like
 * the expected wait. A 403 also raises core_deletion_scope_missing, once per task. Past erase_by, every look raises
 * core_deletion_overdue, as a failed attempt does. What was already said is remembered in last_error and, because a
 * real failure in between overwrites that, in this process (`told`): a restart after such a failure says it once more.
 */
async function waitLater(row: repo.DeletionRow, why: NotYet): Promise<void> {
  const received = Date.parse(row.received_at);
  const until = received + WAIT_FOR_CORE_MS;
  const mins = Math.min(MAX_BACKOFF_MIN, Math.max(1, Math.floor((Date.now() - received) / 60_000)));
  const next = new Date(Math.max(Date.now() + 1000, Math.min(Date.now() + mins * 60_000, until))).toISOString();
  const before = row.last_error ?? '';
  const text = `${WAITING}: ${errText(why)}`;
  const first = !before.startsWith(WAITING) && !told.has(row.deletion_id);
  const forbidden = why.noAnswer.includes('403');
  const firstForbidden = forbidden && !(before.startsWith(WAITING) && /\b403\b/.test(before)) && !told.has(`${row.deletion_id}:403`);
  await withSystemScope(SCOPE, (db) => repo.retryDeletion(db, row.deletion_id, row.attempts ?? 0, next, text));
  log.info('core account deletion waits for the core', { deletionId: row.deletion_id, next, why: errText(why) });
  if (first) alert('core_deletion_waiting', { deletionId: row.deletion_id, since: row.received_at, until: new Date(until).toISOString(), eraseBy: row.erase_by, why: errText(why) });
  if (firstForbidden) alert('core_deletion_scope_missing', { deletionId: row.deletion_id, path: '/orgs' });
  told.add(row.deletion_id);
  if (forbidden) told.add(`${row.deletion_id}:403`);
  if (row.erase_by && Date.parse(row.erase_by) <= Date.now()) alert('core_deletion_overdue', { deletionId: row.deletion_id, status: row.status, eraseBy: row.erase_by });
}
const WAITING = 'waiting';
/** Waiting tasks this process has alerted about (deletion id, and deletion id + ':403'). */
const told = new Set<string>();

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
          const n = deletionNotice(d?.id, d?.sub, d?.deleted_at, d?.erase_by, d?.former_member_ids, d?.personal_org_id);
          if (!n) continue;
          const reopened = await withSystemScope(SCOPE, async (db) => {
            const fresh = await repo.insertDeletion(db, { id: n.id, sub: n.sub, deletedAt: iso(n.deletedAt), eraseBy: iso(n.eraseBy), source: 'poll' }, now());
            await repo.addMapKeys(db, n.id, n.orgIds ?? [], n.personalOrgId ?? null);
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

/** Tasks that keep a workspace and are not confirmed (admin status page; counts and the oldest time, no subs, no ids). */
export const keptStatus = () =>
  withSystemScope(SCOPE, async (db) => {
    const rows = await repo.keptDeletions(db);
    const kept = rows.flatMap((r) => repo.taskFacts(r).kept);
    const since = rows.map((r) => r.erased_at).filter((x): x is string => !!x).sort()[0] ?? null;
    return { tasks: rows.length, shared: kept.filter((k) => k.reason === 'shared').length, unknown: kept.filter((k) => k.reason === 'unknown').length, oldestSince: since };
  });

export interface KeptWorkspace {
  deletionId: string;
  /** The entry's name on the task: the org id, or "ws:<workspace id>" for a workspace with no org mapping. */
  target: string;
  reason: repo.KeptReason;
  orgId: string | null;
  workspaceId: string | null;
  /** When the task was erased, and the core's deadline. */
  since: string | null;
  eraseBy: string | null;
  /** (a) held when the erasure decided: the org was shown to be the erased person's own. Always true for "ws:". */
  shownOwned: boolean;
  /** An "unknown" entry: the erasure recorded that nobody else was in the workspace, had a share or had work in it. */
  aloneAtErasure: boolean;
  /** Is an account that still exists in the workspace, holding a share in it, or the author of work in it? */
  others: repo.OthersReason | null;
  /**
   * The decisions the route does not refuse outright for this entry (decisionsFor). Empty: the workspace stays kept
   * and its task unconfirmed. `delete` here still has to pass the hold, the core's answer and the look for other people.
   */
  decisions: KeptDecision[];
}

export type KeptDecision = 'delete' | 'not_theirs';

/**
 * Which decisions are open for a kept entry, from what the task recorded:
 *   - "shared" (every "ws:" entry is one): none. The task shows the workspace as the person's own, and it was kept for
 *     other people; what happens to their work is not decided.
 *   - "unknown", shown to be the person's own ("owned:"): `delete` if the erasure recorded that nobody else was in it
 *     ("alone:"), otherwise none.
 *   - "unknown", never shown to be the person's own: `not_theirs`.
 */
export function decisionsFor(k: { ws: boolean; shared: boolean; shownOwned: boolean; alone: boolean }): KeptDecision[] {
  if (k.ws || k.shared) return [];
  if (k.shownOwned) return k.alone ? ['delete'] : [];
  return ['not_theirs'];
}

const OWNERLESS_LIMIT = 200;

/**
 * For the operator (admin route): every workspace an unconfirmed task keeps, and the workspaces with nobody in them
 * and no org mapping that no task names (what a deletion made here keeps for other people's work; there is no task to
 * decide on). Ids only: no sub, no name.
 *
 * `others` counts accounts that still exist. The erased person's own work names the "Deleted user" stand-in by now,
 * as does the work of anyone else whose account is gone, so the stand-in cannot count here: it would keep every
 * workspace for good. That is why the erasure asks the full question before it deletes an account, and why a "shared"
 * entry is on the task at all.
 */
export const keptList = () =>
  withSystemScope(SCOPE, async (db) => {
    const kept: KeptWorkspace[] = [];
    for (const row of await repo.keptDeletions(db)) {
      const owned = repo.ownedOrgIdsOf(row);
      const { kept: entries, alone } = repo.taskFacts(row);
      for (const k of entries) {
        const ws = k.target.startsWith('ws:');
        const shownOwned = ws || owned.includes(k.target);
        const aloneAtErasure = k.reason === 'unknown' && alone.includes(k.target);
        let workspaceId = ws ? k.target.slice(3) : ((await repo.personalWorkspaceOf(db, k.target))?.workspace_id ?? null);
        if (ws && !(await repo.keptTargetExists(db, k.target))) workspaceId = null;
        kept.push({
          deletionId: row.deletion_id,
          target: k.target,
          reason: k.reason,
          orgId: ws ? null : k.target,
          workspaceId,
          since: row.erased_at,
          eraseBy: row.erase_by,
          shownOwned,
          aloneAtErasure,
          others: workspaceId ? await repo.othersInWorkspace(db, workspaceId, [], 'ignored') : null,
          decisions: decisionsFor({ ws, shared: entries.some((x) => x.target === k.target && x.reason !== 'unknown'), shownOwned, alone: aloneAtErasure }),
        });
      }
    }
    const named = new Set(kept.map((k) => k.workspaceId));
    const ids = await repo.memberlessUnmapped(db, OWNERLESS_LIMIT + 1);
    const ownerless: { workspaceId: string; others: repo.OthersReason | null }[] = [];
    for (const id of ids.slice(0, OWNERLESS_LIMIT)) if (!named.has(id)) ownerless.push({ workspaceId: id, others: await repo.othersInWorkspace(db, id, [], 'ignored') });
    return { kept, ownerless, ownerlessMore: ids.length > OWNERLESS_LIMIT };
  });

/** The operator's decision was not carried out; `code` says why (admin route: 404 for not_kept, else 409). */
export class KeptRefused extends Error {
  readonly code: string;
  /** Does a deletion task with the id that was given exist (whatever its status)? For the log: see routes/admin.ts. */
  readonly taskKnown: boolean;
  constructor(code: string, message: string, taskKnown = true) {
    super(message);
    this.code = code;
    this.taskKnown = taskKnown;
  }
}

const OTHERS_TEXT: Record<repo.OthersReason, string> = {
  member: 'Someone else is a member of the workspace',
  share: 'Someone else has a page or notebook in the workspace shared with them',
  work: 'Someone else has work in the workspace',
};

/**
 * The operator's decision on one kept workspace of an erased, unconfirmed task. With no entry left the task confirms.
 *
 * `not_theirs`: the workspace is not a record of the erased person. The entry is dropped and the workspace stays.
 * Only for an "unknown" entry that the task never showed to be the person's own. Refused (shown_owned) for a "shared"
 * entry, for every "ws:" entry and for an org the task records as the person's own ("owned:"): the task itself says
 * the workspace is theirs, so "not theirs" would confirm the erasure to the core as complete, with nothing retained,
 * while their pages are still here. Such a task stays unconfirmed until it is decided what happens to other people's
 * work (or the workspace can be deleted by the rule below).
 *
 * `delete`: only what the erasure itself would have deleted, asked again now. Refused, with the reason, unless
 *   - the entry is not "shared" (shared_undecided). What happens to other people's work in an erased person's
 *     workspace is not decided, so a workspace kept for them is never deleted here, also once those people's accounts
 *     are gone: their work is still in it. Every "ws:" workspace is kept as shared. No decision is open for these;
 *   - the org was shown to be the person's own when the erasure decided ((a): "owned:" on the task). For an "unknown"
 *     entry without it, `not_theirs` is the only decision (not_shown_owned);
 *   - the erasure recorded that nobody else was in the workspace, had a share or had work in it ("alone:" on the task,
 *     decide above). Without the record it cannot be ruled out (others_not_ruled_out): after the erasure the person's
 *     own work and a former member's both name the "Deleted user" stand-in;
 *   - the closed-org retention hold (CLOSED_ORG_RETENTION_HOLD, retentionHold.ts) does not hold the org (held), read
 *     as the job reads it: an unreadable value, or an id that matches no org, holds every org. Read before the
 *     core is asked and again inside the deleting transaction;
 *   - a fresh read of the org at the core, outside any transaction, says personal and closed. 404 never means closed,
 *     and an unreachable core decides nothing;
 *   - no account that still exists is in the workspace now, has a share in it or has work in it, asked in full right
 *     before the deleting transaction and, for members and shares, again inside it. There is no override.
 */
export async function decideKept(deletionId: string, target: string, decision: 'delete' | 'not_theirs'): Promise<{ reason: repo.KeptReason; left: number; counts?: Record<string, number> }> {
  const ws = target.startsWith('ws:');
  const find = async (db: Parameters<Parameters<typeof withSystemScope>[1]>[0]) => {
    const row = await repo.deletion(db, deletionId);
    const entries = row?.status === 'erased' ? repo.taskFacts(row).kept.filter((k) => k.target === target) : [];
    if (!row || !entries.length) throw new KeptRefused('not_kept', 'No unconfirmed deletion task keeps this workspace', !!row);
    return { row, entries };
  };
  const drop = async (tx: Parameters<typeof find>[0], entries: repo.KeptEntry[]) => {
    await repo.swapEntries(tx, deletionId, [...entries.map(repo.keptEntry), repo.aloneEntry(target)], []);
    const left = repo.taskFacts(await repo.deletion(tx, deletionId)).kept.length;
    if (!left) await repo.freeToConfirm(tx, deletionId);
    return left;
  };
  if (decision === 'not_theirs') {
    const out = await withSystemScope(SCOPE, (db) =>
      inTx(db, async (tx) => {
        await lockTask(tx, deletionId);
        const { row, entries } = await find(tx);
        if (ws || entries.some((k) => k.reason !== 'unknown') || repo.ownedOrgIdsOf(row).includes(target))
          throw new KeptRefused('shown_owned', "The task shows this workspace as the erased person's own, so it cannot be decided as not theirs; it stays kept");
        return { reason: entries[0].reason, left: await drop(tx, entries) };
      }),
    );
    if (!out.left) kick();
    return out;
  }

  const { row, entries } = await withSystemScope(SCOPE, find);
  const reason = entries[0].reason;
  // Every "ws:" entry is a shared one, so past this line the target is an org.
  if (ws || entries.some((k) => k.reason !== 'unknown'))
    throw new KeptRefused('shared_undecided', "The workspace was kept for other people who were in it or had work in it; what happens to their work is not decided, so it cannot be deleted. It stays kept");
  if (!repo.ownedOrgIdsOf(row).includes(target)) throw new KeptRefused('not_shown_owned', "The org was not shown to be this person's own: it can only be decided as not theirs");
  if (!repo.taskFacts(row).alone.includes(target))
    throw new KeptRefused('others_not_ruled_out', 'The erasure did not record that nobody else was in the workspace or had work in it, and it can no longer be found out; it cannot be deleted');
  // Read from the environment each time it is asked, as the job reads it; asked again inside the deleting transaction.
  const heldBy = async (db: Parameters<typeof find>[0]) => {
    const hold = readRetentionHold();
    if (heldNow(hold, hold.malformed ? [] : await orgIdsMatching(db, [...hold.orgs]), target))
      throw new KeptRefused('held', `The closed-org retention hold (${HOLD_ENV}) holds this org; nothing was deleted`);
  };
  await withSystemScope(SCOPE, heldBy);
  const m = await withSystemScope(SCOPE, (db) => repo.personalWorkspaceOf(db, target));
  if (!m) throw new KeptRefused('not_personal_here', 'No workspace is mapped to this org as a personal org here');
  const workspaceId = m.workspace_id;
  let g: Awaited<ReturnType<typeof recheckOrg>>;
  try {
    g = await recheckOrg(target, { key: true });
  } catch (err) {
    log.warn('kept workspace: the core could not be asked about the org', { deletionId, orgId: target, error: errText(err) });
    throw new KeptRefused('core_unreachable', 'The core could not be asked about the org; nothing was deleted');
  }
  if (!g.found) throw new KeptRefused('core_not_found', 'The core does not know this org (404), which never means it is closed');
  if (g.org.kind !== 'personal') throw new KeptRefused('core_not_personal', 'The core says this is not a personal org');
  if (g.status !== 'closed') throw new KeptRefused('core_not_closed', 'The core says the org is not closed');
  const others = await withSystemScope(SCOPE, (db) => repo.othersInWorkspace(db, workspaceId, [], 'ignored'));
  if (others) throw new KeptRefused(`others_${others}`, OTHERS_TEXT[others]);
  await erasureHooks.beforeKeptDelete?.();
  const out = await withSystemScope(SCOPE, (db) =>
    inTx(db, async (tx) => {
      await lockTask(tx, deletionId); // two decisions on one task: the second waits, then reads the task as it is
      const again = await find(tx);
      // The same entry and workspace as asked about: still unknown and alone, still this org's personal workspace.
      if (again.entries.some((k) => k.reason !== 'unknown') || !repo.taskFacts(again.row).alone.includes(target))
        throw new KeptRefused('changed', 'The task changed meanwhile; nothing was deleted');
      const same = (await repo.personalWorkspaceOf(tx, target))?.workspace_id === workspaceId;
      if (!same) throw new KeptRefused('changed', 'The workspace is gone or mapped differently now; nothing was deleted');
      await heldBy(tx); // a hold set since the first look still stops it
      const since = await repo.othersInWorkspace(tx, workspaceId, [], 'ignored', 'access');
      if (since) throw new KeptRefused(`others_${since}`, OTHERS_TEXT[since]);
      const e = await eraseWorkspacesIn(tx, [workspaceId]);
      // The org's caches go with its workspace, as at the erasure (the sub's own rows went then).
      const purged = again.row.sub ? await repo.purgeSub(tx, again.row.sub, [], [target]) : {};
      const counts = { ...e.counts, core_records_deleted: Object.values(purged).reduce((a, b) => a + b, 0) };
      await repo.addToDeletionCounts(tx, deletionId, counts);
      return { e, counts, left: await drop(tx, again.entries) };
    }),
  );
  eraseWorkspacesAfterCommit(out.e);
  if (!out.left) kick();
  return { reason, left: out.left, counts: out.counts };
}

/** Counts per status (admin status page; no subs, no ids). */
export const deletionStatus = () =>
  withSystemScope(SCOPE, async (db) => Object.fromEntries((await repo.deletionCounts(db)).map((r) => [r.status, Number(r.n)])));
