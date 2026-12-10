// Native push tokens registered by the apps: APNs (ios), FCM (android), WNS channel URIs (windows; stored in `token`).
// SQL: server/data/reminders/repo.ts. Lookups by token alone (delivery results) run in a system scope.
import { newId, now } from '../db.ts';
import { HttpError } from '../access.ts';
import { withAccountScope, withSystemScope } from '../data/db.ts';
import * as repo from '../data/reminders/repo.ts';

export type DevicePlatform = 'ios' | 'android' | 'windows';

/**
 * A WNS channel URI: https, a *.notify.windows.com host, default port, no credentials. The server POSTs to it,
 * so anything else is refused (SSRF). Channels last ~30 days; the app re-registers on every launch.
 */
export function isWnsChannelUri(uri: unknown): uri is string {
  if (typeof uri !== 'string' || uri.length > 2048) return false;
  try {
    const u = new URL(uri);
    return (
      u.protocol === 'https:' &&
      !u.port &&
      !u.username &&
      !u.password &&
      /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+notify\.windows\.com$/.test(u.hostname)
    );
  } catch {
    return false;
  }
}

export async function saveDeviceToken(userId: string, platform: unknown, token: unknown): Promise<void> {
  if (platform !== 'ios' && platform !== 'android' && platform !== 'windows') throw new HttpError(400, 'platform must be ios, android or windows');
  if (platform === 'windows') {
    if (!isWnsChannelUri(token)) throw new HttpError(400, 'Invalid WNS channel URI');
  } else if (typeof token !== 'string' || !/^[\w:.\-]{20,4096}$/.test(token)) throw new HttpError(400, 'Invalid device token');
  // A token belongs to one app install; if another user signs in there, it moves to them.
  // The token is a moving credential (it may belong to someone else until now): a system scope.
  await withSystemScope('push delivery', (exec) => repo.upsertDeviceToken(exec, newId(), userId, platform, token, now()));
}

export async function deleteDeviceToken(userId: string, token: string): Promise<void> {
  await withAccountScope(userId, (exec) => repo.deleteUserDeviceToken(exec, userId, token));
}

export function deviceTokens(userId: string, platform: DevicePlatform): Promise<string[]> {
  return withAccountScope(userId, (exec) => repo.deviceTokens(exec, userId, platform));
}

export async function markDeviceSuccess(token: string): Promise<void> {
  await withSystemScope('push delivery', (exec) => repo.markDeviceSuccess(exec, token, now()));
}

export async function forgetDeviceToken(token: string): Promise<void> {
  await withSystemScope('push delivery', (exec) => repo.forgetDeviceToken(exec, token));
}

/** Env values holding PEM keys may have their newlines escaped as \n. */
export const pem = (s: string) => s.replace(/\\n/g, '\n');
