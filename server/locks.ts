// Locked pages. A page is LOCKED, not encrypted: its content stays readable on the server, which refuses to serve it
// until its owner unlocks (so a forgotten password can be reset). Schema: migration 021-locked-pages.sql.
//
// - Only the person who locked a page can ever open it. For everyone else, admins included, it is gone: the gate is
//   pageAccess (null for anyone but the locker), PAGE_VISIBLE / TASK_VISIBLE (which drop someone else's locked pages
//   and their tasks) and the tree, trash, activity and notification queries. Locking needs notebook-level edit
//   access (canManage), and the locker is recorded as the page's owner (pages.locked_by).
// - The owner sees the page's title (sidebar, title search) while it is locked; its content (collab socket, /doc,
//   versions, comments, backlinks, files, export, print, task text) needs an unlock grant: a row in lock_unlocks
//   for the sign-in (refresh-token family, `sid` in the access token) that unlocked. Grants last UNLOCK_IDLE_MS and
//   are extended by activity (POST /locked-notes/keepalive, edits on the collab socket); "Lock now", sign-out and
//   password changes delete them; the sweep below drops expired ones and kicks open collab sockets.
// - Code with no viewer (server/viewer.ts: timers, reminders, the AI connector at /mcp) never gets content: tasks
//   go out as "Locked task" (redactTask), reminders as "Reminder from a locked note". The AI connector doesn't see
//   locked pages or their tasks at all, unlocked or not.
// - Page bodies are never in search (pages_fts.text is kept empty while locked); titles stay searchable for the owner.
import bcrypt from 'bcryptjs';
import { db } from './db.ts';
import { HttpError, UNLOCK_IDLE_MS } from './access.ts';
import { runSync } from './platform/db/dual.ts';
import * as core from './data/locks/core.ts';
import { withSystemScope } from './data/db.ts';
import * as repo from './data/locks/repo.ts';
import type { LockedNotesStatus, Task } from '../shared/types.ts';

// The rules and SQL live in server/data/locks/core.ts (dual-mode). The functions here are its synchronous runners,
// same names and signatures as before, for code not ported yet; repository code uses server/data/locks/repo.ts.

export { UNLOCK_IDLE_MS };
import { LOCKED_REMINDER_TITLE, LOCKED_TASK_TITLE } from '../shared/config.ts';
export { LOCKED_REMINDER_TITLE, LOCKED_TASK_TITLE };
export const MIN_LOCK_PASSWORD = 6;
export { LOCKOUT_AFTER, LOCKOUT_BASE_MS, LOCKOUT_MAX_MS, DEVICE_TTL_MS, NOT_PRIVATE, lockFileTag, lockoutMs, redactTask } from './data/locks/core.ts';
export type { LockoutState } from './data/locks/core.ts';
const MAX_LOCK_PASSWORD_BYTES = 72; // bcrypt
const BCRYPT_ROUNDS = 10;

export function validLockPassword(v: unknown): string {
  if (typeof v !== 'string' || v.length < MIN_LOCK_PASSWORD) throw new HttpError(400, `The locked-notes password must be at least ${MIN_LOCK_PASSWORD} characters`);
  if (Buffer.byteLength(v, 'utf8') > MAX_LOCK_PASSWORD_BYTES) throw new HttpError(400, 'That password is too long');
  return v;
}

/** Hash a new locked-notes password (slow: before any transaction). */
export const hashLockPassword = (password: string): Promise<string> => bcrypt.hash(password, BCRYPT_ROUNDS);

/** Compare a locked-notes password with the stored hash (slow: after the read, outside any transaction). */
export async function lockPasswordMatches(hash: string | null | undefined, password: unknown): Promise<boolean> {
  if (!hash || typeof password !== 'string' || !password) return false;
  return bcrypt.compare(password.slice(0, 1024), hash);
}

export const hasLockPassword = (userId: string): boolean => runSync(db, core.hasLockPassword(userId));

export async function checkLockPassword(userId: string, password: unknown): Promise<boolean> {
  return lockPasswordMatches(runSync(db, core.lockPasswordHash(userId)), password);
}

/** Set (or replace) the locked-notes password. Every unlock and device secret of the user ends: they must use the new one. */
export async function setLockPassword(userId: string, password: string) {
  const hash = await hashLockPassword(password);
  runSync(db, core.setLockPasswordHash(userId, hash));
}

// ── Unlock grants ──

/** Unlock all of the user's locked pages on this sign-in. Returns when it lapses without activity. */
export const grantUnlock = (userId: string, sid: string): string => runSync(db, core.grantUnlock(userId, sid));

/** Activity on an unlocked sign-in: push its relock back. Returns the new expiry, or null if it is locked. */
export const keepUnlocked = (userId: string, sid: string | null): string | null => runSync(db, core.keepUnlocked(userId, sid));

export const unlockExpiry = (userId: string, sid: string | null): string | null => runSync(db, core.unlockExpiry(userId, sid));

/** Lock again: this sign-in, or (no sid) every sign-in of the user. Open locked pages close at once. */
export const relock = (userId: string, sid?: string | null): void => runSync(db, core.relock(userId, sid));

/** Drop lapsed unlocks; open collab sockets on locked pages are re-checked (and closed) when any went. */
export const sweepUnlocks = (): number => runSync(db, core.sweepUnlocks());
setInterval(() => {
  withSystemScope('housekeeping', (x) => repo.sweepUnlocks(x)).catch(() => {
    // the database may be closing (tests, shutdown)
  });
}, 15_000).unref();

// ── Wrong passwords: lockout ──

export const lockoutState = (userId: string): core.LockoutState => runSync(db, core.lockoutState(userId));

/** A wrong password or device secret. Returns the new state; `alert` is true the moment it reaches LOCKOUT_AFTER. */
export const recordFailure = (userId: string): core.LockoutState & { alert: boolean } => runSync(db, core.recordFailure(userId));

export const recordSuccess = (userId: string): void => runSync(db, core.recordSuccess(userId));

// ── Device secrets (Face ID / Touch ID / Android biometrics) ──

/**
 * A new device secret, handed out once to a sign-in that is unlocked right now. The device keeps it behind biometry.
 * It only ever works for this sign-in (`sid`: signing out or changing the login password removes it), from this app
 * install (`installId`, a random id the app keeps), for DEVICE_TTL_MS.
 */
export const createDevice = (userId: string, sid: string, installId: unknown, label: unknown): { id: string; secret: string; expiresAt: string } =>
  runSync(db, core.createDevice(userId, sid, installId, label));

/** Does this device secret unlock, for this sign-in and app install? Lapsed ones are removed. */
export const checkDevice = (userId: string, sid: string, installId: unknown, id: unknown, secret: unknown): boolean =>
  runSync(db, core.checkDevice(userId, sid, installId, id, secret));

// ── Upload links for an unlocked sign-in ──

/** The sign-in behind a tag, if it belongs to `userId` and is unlocked right now. */
export const sidForLockTag = (userId: string, tag: string): string | null => runSync(db, core.sidForLockTag(userId, tag));

export const removeDevice = (userId: string, id: string): boolean => runSync(db, core.removeDevice(userId, id));

export const lockStatus = (userId: string, sid: string | null): LockedNotesStatus => runSync(db, core.lockStatus(userId, sid));

// ── Reset (forgotten locked-notes password) ──

/** A 6-digit code for resetting the locked-notes password (the caller has checked the login password and emails it). */
export const startReset = (userId: string): string => runSync(db, core.startReset(userId));

/** True (and the code is used up) if `code` is the user's live reset code. A few wrong tries void it. */
export const consumeResetCode = (userId: string, code: unknown): boolean => runSync(db, core.consumeResetCode(userId, code));

// ── Only private pages can be locked ──

/**
 * Is notebook `notebookId` a space only `userId` can access? One where only they hold a grant; or, in a workspace
 * they are the only member of, one granted to them and the workspace (old clients' "shared" notebooks). The second
 * kind is why assertWorkspaceMayGrow exists.
 */
export const notebookPrivateTo = (notebookId: string, userId: string): boolean => runSync(db, core.notebookPrivateTo(notebookId, userId));

/** Can nobody but `userId` see this page? In a space only they can access, and not shared one by one with anyone. */
export const pagePrivateTo = (pageId: string, userId: string): boolean => runSync(db, core.pagePrivateTo(pageId, userId));

/** Locked pages in a notebook (Trash included): who locked each. */
export const lockersIn = (notebookId: string): string[] => runSync(db, core.lockersIn(notebookId));

/** Refuse sharing a notebook (making it shared, or sharing it with people) while it holds a locked page. */
export const assertNoLockedPages = (notebookId: string): void => runSync(db, core.assertNoLockedPages(notebookId));

/**
 * Refuse adding people to a workspace whose locked pages would become visible to them: a locked page in a notebook
 * granted to the whole workspace (possible only while its locker is the workspace's only member).
 */
export const assertWorkspaceMayGrow = (workspaceId: string): void => runSync(db, core.assertWorkspaceMayGrow(workspaceId));

/** Moving a locked page (or a section holding one) into notebook `notebookId`: only into a space only its owner can access. */
export const assertLockedMayMoveTo = (lockers: string[], notebookId: string): void => runSync(db, core.assertLockedMayMoveTo(lockers, notebookId));

/** Who locked the pages of these sections (Trash included). */
export const lockersInSections = (sectionIds: string[]): string[] => runSync(db, core.lockersInSections(sectionIds));

// ── Locking and unlocking pages ──

/** Lock a page: the caller (who must be able to manage it and have a locked-notes password) becomes its owner. */
export const lockPage = (pageId: string, userId: string): { workspaceId: string } => runSync(db, core.lockPage(pageId, userId));

/** Remove the lock (the caller is its owner and gave the password): it is an ordinary page again. */
export const removeLock = (pageId: string, userId: string): void => runSync(db, core.removeLock(pageId, userId));

/** What goes into pages_fts.text for a page: nothing while it is locked. */
export const searchableText = (pageId: string, text: string): string => runSync(db, core.searchableText(pageId, text));

// ── Tasks on locked pages ──

/**
 * Tasks as the current viewer may see them: those on a locked page come out redacted unless this sign-in has it
 * unlocked. (Tasks on someone else's locked page never reach here: TASK_VISIBLE drops them.)
 */
export const viewTasks = <T extends Task>(tasks: T[], userId: string): T[] => runSync(db, core.viewTasks(tasks, userId));

export function viewTask<T extends Task>(t: T, userId: string): T {
  return viewTasks([t], userId)[0];
}
