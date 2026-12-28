// Users: accounts, profile fields, password hashes.
import { DELETED_USER_ID } from '../../db.ts';
import type { Db } from '../db.ts';

export interface UserRow {
  id: string;
  email: string;
  name: string;
  color: string;
  email_verified_at: string | null;
  locale: string | null;
  first_day_of_week: number | null;
  time_format: string | null;
}

/** When the account was made, verified and linked to a core sign-in (verifyAccessToken in server/auth.ts). */
export async function accountTimes(exec: Db, id: string): Promise<{ created_at: string; email_verified_at: string | null; external_linked_at: string | null } | undefined> {
  return exec.selectFrom('users').select(['created_at', 'email_verified_at', 'external_linked_at']).where('id', '=', id).executeTakeFirst();
}

const USER_COLUMNS = ['id', 'email', 'name', 'color', 'email_verified_at', 'locale', 'first_day_of_week', 'time_format'] as const;

/** The public fields of one account. */
export async function findUser(exec: Db, id: string): Promise<UserRow | undefined> {
  return exec.selectFrom('users').select([...USER_COLUMNS]).where('id', '=', id).executeTakeFirst();
}

/** Sign-in lookup by email (case-insensitive: the column is NOCASE). */
export async function findUserByEmail(exec: Db, email: string): Promise<(UserRow & { password_hash: string }) | undefined> {
  return exec
    .selectFrom('users')
    .select([...USER_COLUMNS, 'password_hash'])
    .where('email', '=', email)
    .executeTakeFirst();
}

export async function emailTaken(exec: Db, email: string): Promise<boolean> {
  return !!(await exec.selectFrom('users').select('id').where('email', '=', email).executeTakeFirst());
}

/** Whether any real account exists (the stand-in deleted user doesn't count). */
export async function anyRealUser(exec: Db): Promise<boolean> {
  return !!(await exec.selectFrom('users').select('id').where('id', '<>', DELETED_USER_ID).limit(1).executeTakeFirst());
}

export async function passwordHash(exec: Db, id: string): Promise<string | undefined> {
  return (await exec.selectFrom('users').select('password_hash').where('id', '=', id).executeTakeFirst())?.password_hash;
}

/** What a password-reset link is bound to (server/auth.ts): the password hash and the address it was mailed to. */
export async function resetBinding(exec: Db, id: string): Promise<{ password_hash: string; email: string } | undefined> {
  return exec.selectFrom('users').select(['password_hash', 'email']).where('id', '=', id).executeTakeFirst();
}

export async function setPasswordHash(exec: Db, id: string, hash: string): Promise<void> {
  await exec.updateTable('users').set({ password_hash: hash }).where('id', '=', id).execute();
}

export async function insertUser(
  exec: Db,
  u: { id: string; email: string; name: string; passwordHash: string; color: string; createdAt: string; verifiedAt: string | null },
): Promise<void> {
  await exec
    .insertInto('users')
    .values({ id: u.id, email: u.email, name: u.name, password_hash: u.passwordHash, color: u.color, created_at: u.createdAt, email_verified_at: u.verifiedAt })
    .execute();
}

/** Mark verified, unless it already is. */
export async function markVerified(exec: Db, id: string, ts: string): Promise<void> {
  await exec.updateTable('users').set({ email_verified_at: ts }).where('id', '=', id).where('email_verified_at', 'is', null).execute();
}

export async function setProfile(exec: Db, id: string, fields: { name?: string; color?: string; defaultWorkspaceId?: string }): Promise<void> {
  if (fields.name !== undefined) await exec.updateTable('users').set({ name: fields.name }).where('id', '=', id).execute();
  if (fields.color !== undefined) await exec.updateTable('users').set({ color: fields.color }).where('id', '=', id).execute();
  if (fields.defaultWorkspaceId !== undefined)
    await exec.updateTable('users').set({ default_workspace_id: fields.defaultWorkspaceId }).where('id', '=', id).execute();
}

/** Language and display preferences; `null` clears one back to "follow the device". Fields left out are unchanged. */
export async function setDisplayPrefs(
  exec: Db,
  id: string,
  prefs: { locale?: string | null; firstDayOfWeek?: number | null; timeFormat?: string | null },
): Promise<void> {
  const set: { locale?: string | null; first_day_of_week?: number | null; time_format?: string | null } = {};
  if (prefs.locale !== undefined) set.locale = prefs.locale;
  if (prefs.firstDayOfWeek !== undefined) set.first_day_of_week = prefs.firstDayOfWeek;
  if (prefs.timeFormat !== undefined) set.time_format = prefs.timeFormat;
  if (Object.keys(set).length) await exec.updateTable('users').set(set).where('id', '=', id).execute();
}

/** The saved language of one account (null = follows the device), for emails, push and reminders. */
export async function localeOf(exec: Db, id: string): Promise<string | null> {
  return (await exec.selectFrom('users').select('locale').where('id', '=', id).executeTakeFirst())?.locale ?? null;
}

/** Unverified accounts created before `cutoff`, oldest first, except the stand-in and the given (lower-case) emails. */
export async function unverifiedBefore(exec: Db, cutoff: string, exceptEmails: string[], limit: number): Promise<string[]> {
  // KNOWN BUG, kept as is (no behaviour change in the port): the SQL this replaces used `LOWER(email) NOT IN (NULL)`
  // when ADMIN_EMAILS is empty, which is never true, so nothing is ever selected without ADMIN_EMAILS.
  // Reported in docs/design/postgres-migration-progress.md; fixing it is a separate, deliberate change.
  if (!exceptEmails.length) return [];
  const q = exec
    .selectFrom('users')
    .select('id')
    .where('email_verified_at', 'is', null)
    .where('id', '<>', DELETED_USER_ID)
    .where('created_at', '<', cutoff)
    .where((eb) => eb(eb.fn('lower', ['email']), 'not in', exceptEmails));
  // The id breaks ties (UUIDv7 is time-ordered; rowid would be ctid on Postgres, which moves on UPDATE).
  const rows = await q.orderBy('created_at').orderBy('id').limit(limit).execute();
  return rows.map((r) => r.id);
}
