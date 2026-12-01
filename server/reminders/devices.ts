// Native push tokens registered by the apps: APNs (ios), FCM (android), WNS channel URIs (windows; stored in `token`).
import { db, newId, now } from '../db.ts';
import { HttpError } from '../access.ts';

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

export function saveDeviceToken(userId: string, platform: unknown, token: unknown) {
  if (platform !== 'ios' && platform !== 'android' && platform !== 'windows') throw new HttpError(400, 'platform must be ios, android or windows');
  if (platform === 'windows') {
    if (!isWnsChannelUri(token)) throw new HttpError(400, 'Invalid WNS channel URI');
  } else if (typeof token !== 'string' || !/^[\w:.\-]{20,4096}$/.test(token)) throw new HttpError(400, 'Invalid device token');
  // A token belongs to one app install; if another user signs in there, it moves to them.
  db.prepare(
    `INSERT INTO device_tokens (id, user_id, platform, token, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (token) DO UPDATE SET user_id = excluded.user_id, platform = excluded.platform`,
  ).run(newId(), userId, platform, token, now());
}

export function deleteDeviceToken(userId: string, token: string) {
  db.prepare('DELETE FROM device_tokens WHERE user_id = ? AND token = ?').run(userId, token);
}

export function deviceTokens(userId: string, platform: DevicePlatform): string[] {
  return (db.prepare('SELECT token FROM device_tokens WHERE user_id = ? AND platform = ?').all(userId, platform) as { token: string }[]).map((r) => r.token);
}

export function markDeviceSuccess(token: string) {
  db.prepare('UPDATE device_tokens SET last_success_at = ? WHERE token = ?').run(now(), token);
}

export function forgetDeviceToken(token: string) {
  db.prepare('DELETE FROM device_tokens WHERE token = ?').run(token);
}

/** Env values holding PEM keys may have their newlines escaped as \n. */
export const pem = (s: string) => s.replace(/\\n/g, '\n');
