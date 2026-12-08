// Locked pages: per-sign-in unlock grants and device (biometric) unlock secrets. Only what other domains need so
// far; server/locks.ts still holds the rest of this domain's SQL.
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
