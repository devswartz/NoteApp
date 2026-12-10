// Sessions: rotating refresh tokens (server/auth.ts has the rules), grouped in families (one per sign-in).
import type { Db } from '../db.ts';
import type { RefreshTokensTable } from '../schema.ts';

export type RefreshRow = Pick<RefreshTokensTable, 'id' | 'user_id' | 'family_id' | 'expires_at' | 'used_at' | 'revoked_at' | 'replacement_enc'>;

export async function insertRefreshToken(
  exec: Db,
  t: { id: string; userId: string; familyId: string; tokenHash: string; createdAt: string; expiresAt: string; userAgent: string | null },
): Promise<void> {
  await exec
    .insertInto('refresh_tokens')
    .values({
      id: t.id,
      user_id: t.userId,
      family_id: t.familyId,
      token_hash: t.tokenHash,
      created_at: t.createdAt,
      expires_at: t.expiresAt,
      user_agent: t.userAgent,
    })
    .execute();
}

export async function findRefreshByHash(exec: Db, tokenHash: string): Promise<RefreshRow | undefined> {
  return exec
    .selectFrom('refresh_tokens')
    .select(['id', 'user_id', 'family_id', 'expires_at', 'used_at', 'revoked_at', 'replacement_enc'])
    .where('token_hash', '=', tokenHash)
    .executeTakeFirst();
}

/** The stored client tag ("[kind] <User-Agent>", server/clientKind.ts) of one refresh token. */
export async function clientOf(exec: Db, id: string): Promise<string | null | undefined> {
  const r = await exec.selectFrom('refresh_tokens').select('user_agent').where('id', '=', id).executeTakeFirst();
  return r?.user_agent;
}

export async function markRotated(exec: Db, id: string, usedAt: string, replacementEnc: string): Promise<void> {
  await exec.updateTable('refresh_tokens').set({ used_at: usedAt, replacement_enc: replacementEnc }).where('id', '=', id).execute();
}

export async function revokeFamilyTokens(exec: Db, familyId: string, ts: string): Promise<void> {
  await exec.updateTable('refresh_tokens').set({ revoked_at: ts }).where('family_id', '=', familyId).where('revoked_at', 'is', null).execute();
}

export async function revokeUserTokens(exec: Db, userId: string, ts: string): Promise<void> {
  await exec.updateTable('refresh_tokens').set({ revoked_at: ts }).where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
}

/** Housekeeping: expired tokens, and tokens revoked before `revokedCutoff`. */
export async function pruneRefreshTokens(exec: Db, nowIso: string, revokedCutoff: string): Promise<void> {
  await exec
    .deleteFrom('refresh_tokens')
    .where((eb) => eb.or([eb('expires_at', '<', nowIso), eb('revoked_at', '<', revokedCutoff)]))
    .execute();
}
