// Instance administrators (not workspace roles): whoever runs the server.
// ADMIN_EMAILS="a@x.com,b@y.com"; if unset, the first account ever created.
// Either way only once the email is verified: a listed address proves nothing about who typed it at sign-up.
import { withSystemScope } from './data/db.ts';
import { firstUserId } from './data/admin/repo.ts';
import type { User } from '../shared/types.ts';

/** ADMIN_EMAILS as a lower-cased list (empty when unset). */
export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export async function isInstanceAdmin(user: User): Promise<boolean> {
  if (!user.emailVerified) return false;
  const list = adminEmails();
  if (list.length) return list.includes(user.email.toLowerCase());
  const first = await withSystemScope('instance admin', (db) => firstUserId(db));
  return first === user.id;
}
