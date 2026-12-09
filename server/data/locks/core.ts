// Locked pages (domain 13a) as dual-mode computations (server/platform/db/dual.ts): ONE copy of the rules and SQL,
// run asynchronously by server/data/locks/repo.ts (routes/locks.ts and ported routes) and synchronously by
// server/locks.ts for code not ported yet (collab, feed, pages, search). The rules are described in server/locks.ts.
// Slow work (bcrypt, mail) stays outside: callers hash before and mail after.
import crypto from 'node:crypto';
import { all, column, first, run, tx, value, type Q } from '../../platform/db/dual.ts';
import * as access from '../access/core.ts';
import * as tasks from '../tasks/core.ts';
import { HttpError, UNLOCK_IDLE_MS, accessChanged } from '../../access.ts';
import { newId, now } from '../../db.ts';
import { publish } from '../../events.ts';
import { LOCKED_TASK_TITLE } from '../../../shared/config.ts';
import type { LockedNotesStatus, Task } from '../../../shared/types.ts';

/** Wrong tries before unlocking is refused for a while (LOCKOUT_BASE_MS, doubling per further failure, up to LOCKOUT_MAX_MS). */
export const LOCKOUT_AFTER = 5;
export const LOCKOUT_BASE_MS = 15 * 60_000;
export const LOCKOUT_MAX_MS = 24 * 60 * 60_000;
/** Device (biometric) secrets lapse after this long; the device has to be set up again with the password. */
export const DEVICE_TTL_MS = 30 * 24 * 60 * 60_000;
const RESET_TTL_MS = 15 * 60_000;
const RESET_MAX_ATTEMPTS = 5;

export const sha = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

// ── Password ──

export function* hasLockPassword(userId: string): Q<boolean> {
  return !!(yield* value('SELECT lock_password_hash FROM users WHERE id = ?', [userId]));
}

export function* lockPasswordHash(userId: string): Q<string | null | undefined> {
  return yield* value<string | null>('SELECT lock_password_hash FROM users WHERE id = ?', [userId]);
}

/** Store a new locked-notes password hash; every unlock, device secret and reset code of the user ends. */
export function* setLockPasswordHash(userId: string, hash: string): Q<void> {
  yield* tx(function* () {
    yield* run('UPDATE users SET lock_password_hash = ?, lock_failures = 0, lock_blocked_until = NULL WHERE id = ?', [hash, userId]);
    yield* run('DELETE FROM lock_devices WHERE user_id = ?', [userId]);
    yield* run('DELETE FROM lock_unlocks WHERE user_id = ?', [userId]);
    yield* run('DELETE FROM lock_resets WHERE user_id = ?', [userId]);
  });
  accessChanged();
}

/** The user's name and email (for the alert mails), and their login password hash (reset start). */
export function* userMailRow(userId: string): Q<{ email: string; name: string; password_hash: string } | undefined> {
  return yield* first('SELECT email, name, password_hash FROM users WHERE id = ?', [userId]);
}

// ── Unlock grants ──

export function* grantUnlock(userId: string, sid: string): Q<string> {
  const expires = new Date(Date.now() + UNLOCK_IDLE_MS).toISOString();
  yield* run(
    `INSERT INTO lock_unlocks (family_id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (family_id) DO UPDATE SET user_id = excluded.user_id, expires_at = excluded.expires_at`,
    [sid, userId, now(), expires],
  );
  return expires;
}

export function* keepUnlocked(userId: string, sid: string | null): Q<string | null> {
  if (!sid) return null;
  return yield* tx(function* () {
    if (!(yield* access.sessionUnlocked(userId, sid))) return null;
    return yield* grantUnlock(userId, sid);
  });
}

export function* unlockExpiry(userId: string, sid: string | null): Q<string | null> {
  if (!sid) return null;
  const r = yield* first<{ expires_at: string }>('SELECT expires_at FROM lock_unlocks WHERE family_id = ? AND user_id = ?', [sid, userId]);
  return r && r.expires_at > new Date().toISOString() ? r.expires_at : null;
}

export function* relock(userId: string, sid?: string | null): Q<void> {
  const changes = sid
    ? yield* run('DELETE FROM lock_unlocks WHERE family_id = ? AND user_id = ?', [sid, userId])
    : yield* run('DELETE FROM lock_unlocks WHERE user_id = ?', [userId]);
  if (changes) accessChanged();
}

export function* sweepUnlocks(): Q<number> {
  const changes = yield* run('DELETE FROM lock_unlocks WHERE expires_at <= ?', [new Date().toISOString()]);
  if (changes) accessChanged();
  return changes;
}

// ── Wrong passwords: lockout ──

export interface LockoutState {
  failures: number;
  /** Unlocking is refused until then (null: not locked out). */
  blockedUntil: string | null;
}

export function* lockoutState(userId: string): Q<LockoutState> {
  const r = yield* first<{ f: number; b: string | null }>('SELECT lock_failures AS f, lock_blocked_until AS b FROM users WHERE id = ?', [userId]);
  const blocked = r?.b && r.b > new Date().toISOString() ? r.b : null;
  return { failures: r?.f ?? 0, blockedUntil: blocked };
}

export function lockoutMs(failures: number): number {
  if (failures < LOCKOUT_AFTER) return 0;
  return Math.min(LOCKOUT_MAX_MS, LOCKOUT_BASE_MS * 2 ** (failures - LOCKOUT_AFTER));
}

export function* recordFailure(userId: string): Q<LockoutState & { alert: boolean }> {
  return yield* tx(function* () {
    const failures = ((yield* lockoutState(userId)).failures ?? 0) + 1;
    const ms = lockoutMs(failures);
    const blockedUntil = ms ? new Date(Date.now() + ms).toISOString() : null;
    yield* run('UPDATE users SET lock_failures = ?, lock_blocked_until = ? WHERE id = ?', [failures, blockedUntil, userId]);
    return { failures, blockedUntil, alert: failures === LOCKOUT_AFTER };
  });
}

export function* recordSuccess(userId: string): Q<void> {
  yield* run('UPDATE users SET lock_failures = 0, lock_blocked_until = NULL WHERE id = ? AND (lock_failures > 0 OR lock_blocked_until IS NOT NULL)', [userId]);
}

// ── Device secrets ──

const installHash = (userId: string, installId: unknown) => (typeof installId === 'string' && installId.length >= 16 && installId.length <= 200 ? sha(`install:${userId}:${installId}`) : null);

export function* createDevice(userId: string, sid: string, installId: unknown, label: unknown): Q<{ id: string; secret: string; expiresAt: string }> {
  const install = installHash(userId, installId);
  if (!install) throw new HttpError(400, 'Missing device id');
  const id = newId();
  const secret = crypto.randomBytes(32).toString('base64url');
  const name = typeof label === 'string' ? label.trim().slice(0, 80) || null : null;
  const expiresAt = new Date(Date.now() + DEVICE_TTL_MS).toISOString();
  yield* tx(function* () {
    // One per sign-in and install: setting it up again replaces the old one.
    yield* run('DELETE FROM lock_devices WHERE user_id = ? AND family_id = ? AND install_hash = ?', [userId, sid, install]);
    yield* run('INSERT INTO lock_devices (id, user_id, family_id, install_hash, expires_at, secret_hash, label, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      id, userId, sid, install, expiresAt, sha(secret), name, now(),
    ]);
  });
  return { id, secret, expiresAt };
}

export function* checkDevice(userId: string, sid: string, installId: unknown, id: unknown, secret: unknown): Q<boolean> {
  if (typeof id !== 'string' || typeof secret !== 'string' || !secret) return false;
  const row = yield* first<{ secret_hash: string; family_id: string; install_hash: string; expires_at: string }>(
    'SELECT secret_hash, family_id, install_hash, expires_at FROM lock_devices WHERE id = ? AND user_id = ?',
    [id, userId],
  );
  if (!row) return false;
  if (row.expires_at <= new Date().toISOString()) {
    yield* run('DELETE FROM lock_devices WHERE id = ?', [id]);
    return false;
  }
  if (row.family_id !== sid || row.install_hash !== installHash(userId, installId)) return false;
  const a = Buffer.from(row.secret_hash, 'hex');
  const b = Buffer.from(sha(secret), 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  yield* run('UPDATE lock_devices SET last_used_at = ? WHERE id = ?', [now(), id]);
  return true;
}

export const lockFileTag = (sid: string) => sha(`lockfile:${sid}`).slice(0, 24);

export function* sidForLockTag(userId: string, tag: string): Q<string | null> {
  const live = yield* all<{ family_id: string }>('SELECT family_id FROM lock_unlocks WHERE user_id = ? AND expires_at > ?', [userId, new Date().toISOString()]);
  return live.find((r) => lockFileTag(r.family_id) === tag)?.family_id ?? null;
}

export function* removeDevice(userId: string, id: string): Q<boolean> {
  return (yield* run('DELETE FROM lock_devices WHERE id = ? AND user_id = ?', [id, userId])) > 0;
}

export function* lockStatus(userId: string, sid: string | null): Q<LockedNotesStatus> {
  const expiresAt = yield* unlockExpiry(userId, sid);
  const hasPassword = yield* hasLockPassword(userId);
  const lockedPages = (yield* value<number>('SELECT COUNT(*) FROM pages WHERE locked_by = ? AND deleted_at IS NULL', [userId])) as number;
  const lockout = yield* lockoutState(userId);
  const triesBeforeLockout = Math.max(0, LOCKOUT_AFTER - (yield* lockoutState(userId)).failures);
  const devices = yield* all<{ id: string; label: string | null; createdAt: string; lastUsedAt: string | null; expiresAt: string }>(
    'SELECT id, label, created_at AS createdAt, last_used_at AS lastUsedAt, expires_at AS expiresAt FROM lock_devices WHERE user_id = ? AND expires_at > ? ORDER BY created_at, id',
    [userId, new Date().toISOString()],
  );
  return { hasPassword, unlocked: !!expiresAt, expiresAt, idleMs: UNLOCK_IDLE_MS, lockedPages, ...lockout, triesBeforeLockout, devices };
}

// ── Reset ──

export function* startReset(userId: string): Q<string> {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  yield* run(
    `INSERT INTO lock_resets (user_id, code_hash, expires_at, attempts) VALUES (?, ?, ?, 0)
     ON CONFLICT (user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
    [userId, sha(`${userId}:${code}`), new Date(Date.now() + RESET_TTL_MS).toISOString()],
  );
  return code;
}

export function* consumeResetCode(userId: string, code: unknown): Q<boolean> {
  return yield* tx(function* () {
    const row = yield* first<{ code_hash: string; expires_at: string; attempts: number }>('SELECT code_hash, expires_at, attempts FROM lock_resets WHERE user_id = ?', [userId]);
    if (!row || row.expires_at <= new Date().toISOString() || row.attempts >= RESET_MAX_ATTEMPTS) return false;
    const ok = typeof code === 'string' && /^\d{6}$/.test(code.trim()) && sha(`${userId}:${code.trim()}`) === row.code_hash;
    if (ok) yield* run('DELETE FROM lock_resets WHERE user_id = ?', [userId]);
    else yield* run('UPDATE lock_resets SET attempts = attempts + 1 WHERE user_id = ?', [userId]);
    return ok;
  });
}

// ── Only private pages can be locked ──

export const NOT_PRIVATE = 'Only pages only you can see can be locked. Move it to a private notebook first.';

function* otherGrants(notebookId: string, userId: string): Q<{ kind: string }[]> {
  return yield* all<{ kind: string }>("SELECT principal_kind AS kind FROM notebook_grants WHERE notebook_id = ? AND NOT (principal_kind = 'user' AND principal_id = ?)", [notebookId, userId]);
}

export function* notebookPrivateTo(notebookId: string, userId: string): Q<boolean> {
  const nb = yield* first<{ workspace_id: string }>('SELECT workspace_id FROM notebooks WHERE id = ?', [notebookId]);
  if (!nb) return false;
  if (!(yield* first("SELECT 1 FROM notebook_grants WHERE notebook_id = ? AND principal_kind = 'user' AND principal_id = ?", [notebookId, userId]))) return false;
  const others = yield* otherGrants(notebookId, userId);
  if (!others.length) return true;
  if (others.some((g) => g.kind !== 'workspace')) return false;
  const members = (yield* value<number>('SELECT COUNT(*) FROM workspace_members WHERE workspace_id = ? AND user_id != ?', [nb.workspace_id, userId])) as number;
  return !members && !!(yield* first('SELECT 1 FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [nb.workspace_id, userId]));
}

export function* pagePrivateTo(pageId: string, userId: string): Q<boolean> {
  const p = yield* first<{ nb: string }>('SELECT s.notebook_id AS nb FROM pages p JOIN sections s ON s.id = p.section_id WHERE p.id = ?', [pageId]);
  if (!p) return false;
  if (yield* first('SELECT 1 FROM page_shares WHERE page_id = ?', [pageId])) return false;
  if (yield* first('SELECT 1 FROM page_invites WHERE page_id = ?', [pageId])) return false;
  return yield* notebookPrivateTo(p.nb, userId);
}

export function* lockersIn(notebookId: string): Q<string[]> {
  return yield* column<string>('SELECT DISTINCT p.locked_by FROM pages p JOIN sections s ON s.id = p.section_id WHERE s.notebook_id = ? AND p.locked_by IS NOT NULL', [notebookId]);
}

export function* assertNoLockedPages(notebookId: string): Q<void> {
  if ((yield* lockersIn(notebookId)).length) throw new HttpError(400, 'This notebook has a locked page. Remove its lock, or move it out, before sharing the notebook.', 'has_locked_page');
}

export function* assertWorkspaceMayGrow(workspaceId: string): Q<void> {
  const nbs = yield* all<{ id: string }>('SELECT id FROM notebooks WHERE workspace_id = ?', [workspaceId]);
  for (const { id } of nbs) {
    for (const locker of yield* lockersIn(id))
      if ((yield* otherGrants(id, locker)).length)
        throw new HttpError(400, 'This workspace has a locked page outside a private notebook. Move it to a private notebook, or remove its lock, before adding people.', 'has_locked_page');
  }
}

export function* assertLockedMayMoveTo(lockers: string[], notebookId: string): Q<void> {
  for (const u of lockers) if (!(yield* notebookPrivateTo(notebookId, u))) throw new HttpError(400, 'A locked page can only be moved into a private notebook. Remove its lock first.', 'not_private');
}

export function* lockersInSections(sectionIds: string[]): Q<string[]> {
  if (!sectionIds.length) return [];
  return yield* column<string>(`SELECT DISTINCT locked_by FROM pages WHERE locked_by IS NOT NULL AND section_id IN (${sectionIds.map(() => '?').join(', ')})`, sectionIds);
}

// ── Locking and unlocking pages ──

function* republishTasks(pageId: string): Q<void> {
  const rows = yield* all<tasks.TaskRow>('SELECT * FROM tasks WHERE page_id = ?', [pageId]);
  for (const r of rows) publish({ type: 'task', task: yield* tasks.rowToTask(r) });
}

export function* lockPage(pageId: string, userId: string): Q<{ workspaceId: string }> {
  const a = yield* access.pageAccess(pageId, userId);
  if (!a || a.trashed) throw new HttpError(404, 'Not found');
  if (a.locked) throw new HttpError(409, 'This page is already locked');
  // Only a page nobody else can see (Devon's decision): never a shared page, never someone else's.
  if (!a.canEdit || a.viaPageShare || !(yield* pagePrivateTo(pageId, userId))) throw new HttpError(403, NOT_PRIVATE, 'not_private');
  if (!(yield* hasLockPassword(userId))) throw new HttpError(409, 'Set a locked-notes password first', 'no_lock_password');
  // Everyone who could open it until now (its owner too): their devices drop its offline copy and close its editor.
  const holders = yield* column<string>('SELECT user_id FROM workspace_members WHERE workspace_id = ? UNION SELECT user_id FROM page_shares WHERE page_id = ?', [a.workspaceId, pageId]);
  yield* tx(function* () {
    yield* run('UPDATE pages SET locked_by = ?, locked_at = ? WHERE id = ?', [userId, now(), pageId]);
    yield* run("UPDATE pages_fts SET text = '' WHERE page_id = ?", [pageId]); // never in search while locked
  });
  accessChanged(); // everyone else's sockets on it close; caches of who may read its files drop
  publish({ type: 'page-locked', workspaceId: a.workspaceId, pageId }, { userIds: holders });
  publish({ type: 'tree', workspaceId: a.workspaceId });
  yield* republishTasks(pageId);
  return { workspaceId: a.workspaceId };
}

export function* removeLock(pageId: string, userId: string): Q<void> {
  const a = yield* access.pageAccess(pageId, userId, { ignoreLock: true });
  if (!a) throw new HttpError(404, 'Not found');
  if (!a.locked) throw new HttpError(409, 'This page isn’t locked');
  yield* tx(function* () {
    yield* run('UPDATE pages SET locked_by = NULL, locked_at = NULL WHERE id = ?', [pageId]);
    const p = (yield* first<{ title: string; text: string | null; deleted_at: string | null }>('SELECT title, text, deleted_at FROM pages WHERE id = ?', [pageId]))!;
    yield* run('DELETE FROM pages_fts WHERE page_id = ?', [pageId]);
    if (!p.deleted_at) yield* run('INSERT INTO pages_fts (page_id, title, text) VALUES (?, ?, ?)', [pageId, p.title, p.text ?? '']);
  });
  accessChanged();
  publish({ type: 'tree', workspaceId: a.workspaceId });
  yield* republishTasks(pageId);
}

/** Who locked a page (removing a lock checks it first, without revealing anything to non-owners). */
export function* lockedBy(pageId: string): Q<string | null | undefined> {
  return yield* value<string | null>('SELECT locked_by FROM pages WHERE id = ?', [pageId]);
}

export function* searchableText(pageId: string, text: string): Q<string> {
  return (yield* lockedBy(pageId)) ? '' : text;
}

// ── Tasks on locked pages ──

export function redactTask(t: Task): Task {
  return { ...t, title: LOCKED_TASK_TITLE, description: '', tagIds: [], recurrence: t.recurrence, locked: true };
}

export function* viewTasks<T extends Task>(list: T[], userId: string): Q<T[]> {
  const lockCache = new Map<string, string | null>();
  const out: T[] = [];
  for (const t of list) {
    if (!t.pageId) {
      out.push(t);
      continue;
    }
    if (!lockCache.has(t.pageId)) lockCache.set(t.pageId, (yield* lockedBy(t.pageId)) ?? null);
    const by = lockCache.get(t.pageId)!;
    if (!by || (yield* access.lockOpen(by, userId))) {
      out.push(t);
      continue;
    }
    const r = redactTask(t) as T & { snippet?: string };
    delete r.snippet;
    out.push(r);
  }
  return out;
}
