// OAuth (connected AI apps, server/oauth/). Only what other domains need so far; server/oauth/store.ts still holds
// the rest of this domain's SQL.
import type { Db } from '../db.ts';

/** Revoke every connected app of a user: their tokens, then the grants. */
export async function revokeAllGrantsOfUser(exec: Db, userId: string, ts: string): Promise<void> {
  await exec
    .updateTable('oauth_tokens')
    .set({ revoked_at: ts })
    .where('revoked_at', 'is', null)
    .where('grant_id', 'in', (eb) => eb.selectFrom('oauth_grants').select('id').where('user_id', '=', userId))
    .execute();
  await exec.updateTable('oauth_grants').set({ revoked_at: ts }).where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
}
