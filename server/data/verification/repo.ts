// Email verification tokens (server/verification.ts has the rules): one live token per user, stored as a hash.
import type { Db } from '../db.ts';

export async function upsertToken(exec: Db, t: { userId: string; email: string; tokenHash: string; createdAt: string; expiresAt: string }): Promise<void> {
  await exec
    .insertInto('email_verifications')
    .values({ user_id: t.userId, email: t.email, token_hash: t.tokenHash, created_at: t.createdAt, expires_at: t.expiresAt })
    .onConflict((oc) =>
      oc.column('user_id').doUpdateSet((eb) => ({
        email: eb.ref('excluded.email'),
        token_hash: eb.ref('excluded.token_hash'),
        created_at: eb.ref('excluded.created_at'),
        expires_at: eb.ref('excluded.expires_at'),
      })),
    )
    .execute();
}

export async function findByTokenHash(exec: Db, tokenHash: string): Promise<{ user_id: string; email: string; expires_at: string } | undefined> {
  return exec.selectFrom('email_verifications').select(['user_id', 'email', 'expires_at']).where('token_hash', '=', tokenHash).executeTakeFirst();
}

export async function findForUser(exec: Db, userId: string): Promise<{ email: string; token_hash: string; created_at: string; expires_at: string } | undefined> {
  return exec.selectFrom('email_verifications').select(['email', 'token_hash', 'created_at', 'expires_at']).where('user_id', '=', userId).executeTakeFirst();
}

export async function deleteForUser(exec: Db, userId: string): Promise<void> {
  await exec.deleteFrom('email_verifications').where('user_id', '=', userId).execute();
}

export async function pruneExpired(exec: Db, nowIso: string): Promise<void> {
  await exec.deleteFrom('email_verifications').where('expires_at', '<', nowIso).execute();
}
