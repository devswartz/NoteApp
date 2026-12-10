// Locked pages (domain 13a): per-sign-in unlock grants, device (biometric) unlock secrets, the lockout, reset codes,
// locking pages and the privacy checks. Rules and SQL are in ./core.ts (dual-mode); server/locks.ts runs the same
// computations synchronously for code not ported yet.
import { runAsync } from '../../platform/db/dual.ts';
import * as core from './core.ts';
import type { LockedNotesStatus, Task } from '../../../shared/types.ts';
import type { Db } from '../db.ts';

/** Signing out of one sign-in locks its locked pages again and forgets its device secret. */
export async function forgetFamily(exec: Db, familyId: string): Promise<void> {
  await exec.deleteFrom('lock_unlocks').where('family_id', '=', familyId).execute();
  await exec.deleteFrom('lock_devices').where('family_id', '=', familyId).execute();
}

/** The same for every sign-in of a user. */
export async function forgetUser(exec: Db, userId: string): Promise<void> {
  await exec.deleteFrom('lock_unlocks').where('user_id', '=', userId).execute();
  await exec.deleteFrom('lock_devices').where('user_id', '=', userId).execute();
}

// ── The rest of the domain (13a): rules and SQL in ./core.ts (dual-mode), run here through Kysely ──

export type { LockoutState } from './core.ts';
export { NOT_PRIVATE } from './core.ts';

export const hasLockPassword = (exec: Db, userId: string): Promise<boolean> => runAsync(exec, core.hasLockPassword(userId));
export const lockPasswordHash = (exec: Db, userId: string): Promise<string | null | undefined> => runAsync(exec, core.lockPasswordHash(userId));
export const setLockPasswordHash = (exec: Db, userId: string, hash: string): Promise<void> => runAsync(exec, core.setLockPasswordHash(userId, hash));
export const userMailRow = (exec: Db, userId: string) => runAsync(exec, core.userMailRow(userId));
export const grantUnlock = (exec: Db, userId: string, sid: string): Promise<string> => runAsync(exec, core.grantUnlock(userId, sid));
export const keepUnlocked = (exec: Db, userId: string, sid: string | null): Promise<string | null> => runAsync(exec, core.keepUnlocked(userId, sid));
export const unlockExpiry = (exec: Db, userId: string, sid: string | null): Promise<string | null> => runAsync(exec, core.unlockExpiry(userId, sid));
export const relock = (exec: Db, userId: string, sid?: string | null): Promise<void> => runAsync(exec, core.relock(userId, sid));
export const sweepUnlocks = (exec: Db): Promise<number> => runAsync(exec, core.sweepUnlocks());
export const lockoutState = (exec: Db, userId: string): Promise<core.LockoutState> => runAsync(exec, core.lockoutState(userId));
export const recordFailure = (exec: Db, userId: string): Promise<core.LockoutState & { alert: boolean }> => runAsync(exec, core.recordFailure(userId));
export const recordSuccess = (exec: Db, userId: string): Promise<void> => runAsync(exec, core.recordSuccess(userId));
export const createDevice = (exec: Db, userId: string, sid: string, installId: unknown, label: unknown) => runAsync(exec, core.createDevice(userId, sid, installId, label));
export const checkDevice = (exec: Db, userId: string, sid: string, installId: unknown, id: unknown, secret: unknown): Promise<boolean> =>
  runAsync(exec, core.checkDevice(userId, sid, installId, id, secret));
export const sidForLockTag = (exec: Db, userId: string, tag: string): Promise<string | null> => runAsync(exec, core.sidForLockTag(userId, tag));
export const removeDevice = (exec: Db, userId: string, id: string): Promise<boolean> => runAsync(exec, core.removeDevice(userId, id));
export const lockStatus = (exec: Db, userId: string, sid: string | null): Promise<LockedNotesStatus> => runAsync(exec, core.lockStatus(userId, sid));
export const startReset = (exec: Db, userId: string): Promise<string> => runAsync(exec, core.startReset(userId));
export const consumeResetCode = (exec: Db, userId: string, code: unknown): Promise<boolean> => runAsync(exec, core.consumeResetCode(userId, code));
export const notebookPrivateTo = (exec: Db, notebookId: string, userId: string): Promise<boolean> => runAsync(exec, core.notebookPrivateTo(notebookId, userId));
export const pagePrivateTo = (exec: Db, pageId: string, userId: string): Promise<boolean> => runAsync(exec, core.pagePrivateTo(pageId, userId));
export const lockersIn = (exec: Db, notebookId: string): Promise<string[]> => runAsync(exec, core.lockersIn(notebookId));
export const assertNoLockedPages = (exec: Db, notebookId: string): Promise<void> => runAsync(exec, core.assertNoLockedPages(notebookId));
export const assertWorkspaceMayGrow = (exec: Db, workspaceId: string): Promise<void> => runAsync(exec, core.assertWorkspaceMayGrow(workspaceId));
export const assertLockedMayMoveTo = (exec: Db, lockers: string[], notebookId: string): Promise<void> => runAsync(exec, core.assertLockedMayMoveTo(lockers, notebookId));
export const lockersInSections = (exec: Db, sectionIds: string[]): Promise<string[]> => runAsync(exec, core.lockersInSections(sectionIds));
export const lockPage = (exec: Db, pageId: string, userId: string): Promise<{ workspaceId: string }> => runAsync(exec, core.lockPage(pageId, userId));
export const removeLock = (exec: Db, pageId: string, userId: string): Promise<void> => runAsync(exec, core.removeLock(pageId, userId));
export const lockedBy = (exec: Db, pageId: string): Promise<string | null | undefined> => runAsync(exec, core.lockedBy(pageId));
export const searchableText = (exec: Db, pageId: string, text: string): Promise<string> => runAsync(exec, core.searchableText(pageId, text));
export const viewTasks = <T extends Task>(exec: Db, list: T[], userId: string): Promise<T[]> => runAsync(exec, core.viewTasks(list, userId));
export const viewTask = async <T extends Task>(exec: Db, t: T, userId: string): Promise<T> => (await viewTasks(exec, [t], userId))[0];
