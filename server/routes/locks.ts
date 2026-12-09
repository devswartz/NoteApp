// Locked pages: the locked-notes password, unlocking and relocking, device (biometric) secrets, reset, and locking
// a page. Rules and the gate: server/locks.ts. Owner: Collaboration & Access.
//
//   GET    /locked-notes                    → LockedNotesStatus (shared/types.ts)
//   POST   /locked-notes/password           { password, currentPassword? }  set, or change (needs the current one)
//   POST   /locked-notes/unlock             { password } | { deviceId, secret } → { expiresAt }   (rate limited)
//   POST   /locked-notes/lock               "Lock now" (this sign-in)
//   POST   /locked-notes/keepalive          activity while unlocked → { unlocked, expiresAt }
//   POST   /locked-notes/devices            { label? } → { id, secret }  (only while unlocked; for Face ID / Touch ID)
//   DELETE /locked-notes/devices/:id
//   POST   /locked-notes/reset/start        { password: <login password> } → emails a 6-digit code
//   POST   /locked-notes/reset              { code, newPassword }  sets a new locked-notes password (reveals nothing)
//   POST   /pages/:id/lock                  lock a page (needs a locked-notes password; the caller becomes its owner)
//   POST   /pages/:id/lock/remove           { password } remove the lock (owner only)
import { Router, type Request, type Response } from 'express';
import bcrypt from 'bcryptjs';
import { HttpError, h, param } from '../http.ts';
import { lockCheckPassed, refuse, takeLockCheck, takeLockReset } from '../ratelimit.ts';
import { hashLockPassword, lockPasswordMatches, validLockPassword } from '../locks.ts';
import { withAccountScope, withOrgScope, type Db } from '../data/db.ts';
import { pageAccess } from '../data/access/repo.ts';
import * as repo from '../data/locks/repo.ts';
import { escapeHtml, sendMail } from '../mail.ts';
import { clientIp } from '../ratelimit.ts';
import { LOCKOUT_AFTER, lockFileTag } from '../data/locks/core.ts';
import { fileKeyFor } from '../auth.ts';
import { APP_NAME } from '../../shared/config.ts';

export const lockRoutes = Router();

/** One step on the signed-in user's own rows. Each step is its own scope: bcrypt and mail run between them, never inside. */
const mine = <T>(req: Request, fn: (db: Db) => Promise<T>): Promise<T> => withAccountScope(req.user.id, fn);

/** Is `password` the user's locked-notes password? (The hash is read in a scope; bcrypt runs after it.) */
const passwordOk = async (req: Request, password: unknown): Promise<boolean> =>
  lockPasswordMatches(await mine(req, (db) => repo.lockPasswordHash(db, req.user.id)), password);

/** Set (or replace) the locked-notes password: hash first, then one transaction (every unlock and device secret ends). */
async function setPassword(req: Request, password: string) {
  const hash = await hashLockPassword(password);
  await mine(req, (db) => repo.setLockPasswordHash(db, req.user.id, hash));
}

const needSid = (req: Request): string => {
  if (!req.sid) throw new HttpError(401, 'Sign in again to unlock locked notes');
  return req.sid;
};

/** Run a rate-limited check; false (after counting it) when it failed, null when refused (already answered 429). */
async function limited(req: Request, res: Response, check: () => boolean | Promise<boolean>): Promise<boolean | null> {
  const wait = takeLockCheck(req, req.user.id);
  if (wait) {
    refuse(res, wait);
    return null;
  }
  const ok = await check();
  if (ok) lockCheckPassed(req.user.id);
  return ok;
}

const waitText = (until: string) => {
  const min = Math.max(1, Math.ceil((Date.parse(until) - Date.now()) / 60_000));
  return min < 60 ? `${min} minute${min === 1 ? '' : 's'}` : `${Math.ceil(min / 60)} hour${Math.ceil(min / 60) === 1 ? '' : 's'}`;
};
const lockedOut = (until: string) => new HttpError(429, `Too many wrong tries. Try again in ${waitText(until)}.`, 'locked_out');

/** Tell the owner someone keeps getting the locked-notes password wrong (at the LOCKOUT_AFTER-th failure). */
async function alertOwner(req: Request) {
  const u = (await mine(req, (db) => repo.userMailRow(db, req.user.id)))!;
  const when = new Date().toUTCString();
  const device = `${String(req.get('user-agent') ?? 'unknown device').slice(0, 200)} (IP ${clientIp(req).ip})`;
  const text = `Hi ${u.name},\n\nSomeone tried to unlock your ${APP_NAME} locked notes and got the password wrong ${LOCKOUT_AFTER} times in a row.\n\nWhen: ${when}\nDevice: ${device}\n\nUnlocking is paused for a while. If this wasn't you, change your sign-in password now: whoever did this is signed in to your account.`;
  await sendMail({
    to: u.email,
    subject: `Someone tried to unlock your ${APP_NAME} locked notes`,
    text,
    html: `<p>Hi ${escapeHtml(u.name)},</p><p>Someone tried to unlock your ${escapeHtml(APP_NAME)} locked notes and got the password wrong ${LOCKOUT_AFTER} times in a row.</p><p>When: ${escapeHtml(when)}<br>Device: ${escapeHtml(device)}</p><p>Unlocking is paused for a while. If this wasn't you, change your sign-in password now: whoever did this is signed in to your account.</p>`,
  });
}

/**
 * A locked-notes password or device-secret check, with the per-user lockout (server/locks.ts) on top of the rate limit:
 * after LOCKOUT_AFTER wrong tries in a row unlocking is refused for 15 minutes, doubling per further failure up to
 * 24 hours, and the owner is emailed. Resolves true when right; throws (400 with tries left, or 429) when wrong.
 * null: refused by the rate limiter (already answered).
 */
async function guarded(req: Request, res: Response, check: () => boolean | Promise<boolean>, wrong = 'Incorrect password', code = 'wrong_password'): Promise<true | null> {
  const before = await mine(req, (db) => repo.lockoutState(db, req.user.id));
  if (before.blockedUntil) throw lockedOut(before.blockedUntil);
  const ok = await limited(req, res, check);
  if (ok === null) return null;
  if (ok) {
    await mine(req, (db) => repo.recordSuccess(db, req.user.id));
    return true;
  }
  const after = await mine(req, (db) => repo.recordFailure(db, req.user.id));
  if (after.alert) await alertOwner(req).catch(() => {});
  if (after.blockedUntil) throw lockedOut(after.blockedUntil);
  const left = LOCKOUT_AFTER - after.failures;
  throw new HttpError(code === 'device_revoked' ? 401 : 400, `${wrong}. ${left} ${left === 1 ? 'try' : 'tries'} left before unlocking is paused for 15 minutes.`, code);
}

/** Tell the user their locked-notes password was changed or reset (sent every time; nothing is delayed). */
async function mailPasswordChanged(req: Request, how: 'changed' | 'reset') {
  const u = (await mine(req, (db) => repo.userMailRow(db, req.user.id)))!;
  const when = new Date().toUTCString();
  const device = `${String(req.get('user-agent') ?? 'unknown device').slice(0, 200)} (IP ${clientIp(req).ip})`;
  const text = `Hi ${u.name},\n\nYour locked notes password was ${how}.\n\nWhen: ${when}\nDevice: ${device}\n\nFace ID / Touch ID unlock was turned off on every device. If this wasn't you, change your sign-in password now.`;
  await sendMail({
    to: u.email,
    subject: 'Your locked notes password was changed',
    text,
    html: `<p>Hi ${escapeHtml(u.name)},</p><p>Your locked notes password was ${how}.</p><p>When: ${escapeHtml(when)}<br>Device: ${escapeHtml(device)}</p><p>Face ID / Touch ID unlock was turned off on every device. If this wasn't you, change your sign-in password now.</p>`,
  }).catch(() => {});
}

lockRoutes.get('/locked-notes', h((req) => mine(req, (db) => repo.lockStatus(db, req.user.id, req.sid))));

/** A key for signing upload links that also opens files on this sign-in's unlocked locked pages (server/routes/files.ts). */
lockRoutes.get(
  '/locked-notes/file-key',
  h(async (req) => {
    if (!(await mine(req, (db) => repo.unlockExpiry(db, req.user.id, req.sid)))) throw new HttpError(403, 'Unlock your locked notes first', 'locked');
    return fileKeyFor(req.user.id, undefined, lockFileTag(req.sid!));
  }),
);

lockRoutes.post(
  '/locked-notes/password',
  h(async (req, res) => {
    const password = validLockPassword(req.body?.password);
    const changing = await mine(req, (db) => repo.hasLockPassword(db, req.user.id));
    if (changing) {
      const ok = await guarded(req, res, () => passwordOk(req, req.body?.currentPassword), 'Your current locked-notes password is incorrect');
      if (ok === null) return;
    }
    await setPassword(req, password);
    if (changing) await mailPasswordChanged(req, 'changed');
    // Whoever just chose the password is unlocked on this sign-in (they are about to lock something).
    const sid = req.sid;
    const expiresAt = sid ? await mine(req, (db) => repo.grantUnlock(db, req.user.id, sid)) : null;
    return { ok: true, expiresAt };
  }),
);

lockRoutes.post(
  '/locked-notes/unlock',
  h(async (req, res) => {
    const sid = needSid(req);
    if (!(await mine(req, (db) => repo.hasLockPassword(db, req.user.id)))) throw new HttpError(409, 'Set a locked-notes password first', 'no_lock_password');
    const b = req.body ?? {};
    const viaDevice = typeof b.deviceId === 'string';
    const ok = viaDevice
      ? await guarded(req, res, () => mine(req, (db) => repo.checkDevice(db, req.user.id, sid, b.installId, b.deviceId, b.secret)), 'This device can no longer unlock locked notes. Use your password', 'device_revoked')
      : await guarded(req, res, () => passwordOk(req, b.password));
    if (ok === null) return;
    return { expiresAt: await mine(req, (db) => repo.grantUnlock(db, req.user.id, sid)) };
  }),
);

lockRoutes.post(
  '/locked-notes/lock',
  h(async (req) => {
    await mine(req, (db) => repo.relock(db, req.user.id, req.sid));
    return { ok: true };
  }),
);

lockRoutes.post(
  '/locked-notes/keepalive',
  h(async (req) => {
    const expiresAt = await mine(req, (db) => repo.keepUnlocked(db, req.user.id, req.sid));
    return { unlocked: !!expiresAt, expiresAt };
  }),
);

lockRoutes.post(
  '/locked-notes/devices',
  h((req) =>
    mine(req, async (db) => {
      if (!(await repo.unlockExpiry(db, req.user.id, req.sid))) throw new HttpError(403, 'Unlock your locked notes with your password first', 'locked');
      return repo.createDevice(db, req.user.id, req.sid!, req.body?.installId, req.body?.label);
    }),
  ),
);

lockRoutes.delete(
  '/locked-notes/devices/:id',
  h(async (req) => {
    if (!(await mine(req, (db) => repo.removeDevice(db, req.user.id, param(req, 'id'))))) throw new HttpError(404, 'Not found');
    return { ok: true };
  }),
);

lockRoutes.post(
  '/locked-notes/reset/start',
  h(async (req, res) => {
    const row = (await mine(req, (db) => repo.userMailRow(db, req.user.id)))!;
    const ok = await limited(req, res, () => bcrypt.compare(String(req.body?.password ?? '').slice(0, 1024), row.password_hash));
    if (ok === null) return;
    if (!ok) throw new HttpError(400, 'Incorrect account password');
    const wait = takeLockReset(req.user.id);
    if (wait) return refuse(res, wait);
    const code = await mine(req, (db) => repo.startReset(db, req.user.id));
    const text = `Hi ${row.name},\n\nYour code to reset your ${APP_NAME} locked-notes password is ${code}\n\nIt works once, for 15 minutes. If you didn't ask for this, someone has your account password: change it now.`;
    await sendMail({
      to: row.email,
      subject: `Reset your ${APP_NAME} locked-notes password`,
      text,
      html: `<p>Hi ${escapeHtml(row.name)},</p><p>Your code to reset your ${escapeHtml(APP_NAME)} locked-notes password is</p><p style="font-size:24px;letter-spacing:4px"><b>${code}</b></p><p style="color:#666;font-size:13px">It works once, for 15 minutes. If you didn't ask for this, someone has your account password: change it now.</p>`,
    });
    return { ok: true };
  }),
);

lockRoutes.post(
  '/locked-notes/reset',
  h(async (req, res) => {
    const password = validLockPassword(req.body?.newPassword);
    const ok = await limited(req, res, () => mine(req, (db) => repo.consumeResetCode(db, req.user.id, req.body?.code)));
    if (ok === null) return;
    if (!ok) throw new HttpError(400, 'That code is wrong or has expired', 'bad_code');
    await setPassword(req, password); // relocks every sign-in and forgets every device
    await mailPasswordChanged(req, 'reset');
    return { ok: true };
  }),
);

lockRoutes.post(
  '/pages/:id/lock',
  h(async (req) => {
    const id = param(req, 'id');
    // The page's workspace (account scope), then the lock and its checks in that workspace's scope. lockPage repeats
    // the access check and answers 404 the same way when there is no page.
    const ws = await mine(req, async (db) => (await pageAccess(db, id, req.user.id, { ignoreLock: true }))?.workspaceId);
    if (!ws) throw new HttpError(404, 'Not found');
    await withOrgScope(ws, (db) => repo.lockPage(db, id, req.user.id));
    return { ok: true };
  }),
);

lockRoutes.post(
  '/pages/:id/lock/remove',
  h(async (req, res) => {
    const id = param(req, 'id');
    // Existence first, without revealing anything to non-owners (404 for them, like every other route).
    const owner = await mine(req, (db) => repo.lockedBy(db, id));
    if (owner !== req.user.id) throw new HttpError(404, 'Not found');
    const ok = await guarded(req, res, () => passwordOk(req, req.body?.password));
    if (ok === null) return;
    const ws = await mine(req, async (db) => (await pageAccess(db, id, req.user.id, { ignoreLock: true }))?.workspaceId);
    if (!ws) throw new HttpError(404, 'Not found');
    await withOrgScope(ws, (db) => repo.removeLock(db, id, req.user.id));
    return { ok: true };
  }),
);
