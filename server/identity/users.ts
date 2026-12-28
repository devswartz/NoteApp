// Core identity → Notivelo user, and core orgs → workspace memberships. docs/design/core-auth-migration.md §5.4, §5.5.
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { newId, now, pickColor } from '../db.ts';
import { inTx } from '../platform/db/index.ts';
import { withAccountScope, withOrgScope, withSystemScope, type Db } from '../data/db.ts';
import * as repo from '../data/identity/repo.ts';
import * as users from '../data/users/repo.ts';
import * as verificationTokens from '../data/verification/repo.ts';
import { revokeAllForUser } from '../auth.ts';
import { HttpError } from '../http.ts';
import { log } from '../log.ts';
import { publish } from '../events.ts';
import { createWorkspace } from '../workspaces.ts';
import { acceptPendingInvites } from '../verification.ts';
import { oidcSettings } from './config.ts';
import { coreAuthority } from './authority.ts';
import { CoreError, fetchAccount, type CoreMembership } from './core.ts';
import type { Role } from '../../shared/types.ts';

export interface CoreIdentity {
  sub: string;
  email?: string | null;
  emailVerified?: boolean;
  name?: string | null;
}

export const ACCOUNT_NOT_LINKED = 'account_not_linked';
export const LINK_CONFLICT = 'account_link_conflict';

/** The user linked to a core `sub`, or null. Pass the caller's scope/transaction, if any. */
export function userIdForSub(sub: string, exec?: Db): Promise<string | null> {
  return exec ? repo.userIdForSub(exec, sub) : withSystemScope('sign-in', (db) => repo.userIdForSub(db, sub));
}

/** Real bcrypt of random bytes, so password sign-in simply never matches. */
const unusablePassword = () => bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 10);

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const cleanEmail = (v: unknown): string => {
  const email = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return email && EMAIL.test(email) && email.length <= 200 ? email : '';
};

export type EmailRefresh = 'updated' | 'unchanged' | 'skipped' | 'taken' | 'unlinked';

/**
 * The address of the account linked to `sub` follows the core's (the person changed it there). `sub` stays the only
 * key: the address never finds the account, and nothing but the address changes (not the link, sessions,
 * memberships or roles), except that invitations waiting for the new address are accepted, as at a first sign-in.
 * Stored only when the core says it is verified and it is well-formed; an empty, missing or unverified address is
 * never written. When another Notivelo account already holds the address, both stay as they are and one line with
 * the two user ids (no addresses) is logged: merging accounts is a person's decision.
 */
export async function applyCoreEmail(sub: string, cur: { email?: string | null; emailVerified?: boolean }): Promise<EmailRefresh> {
  const email = cleanEmail(cur.email);
  if (!email || cur.emailVerified !== true) return 'skipped';
  const ts = now();
  let holderId: string | null = null;
  const apply = () =>
    withSystemScope('core email', (db) =>
      inTx(db, async (tx): Promise<EmailRefresh> => {
        const userId = await repo.userIdForSub(tx, sub);
        if (!userId || userId === 'deleted-user') return 'unlinked';
        const u = await users.findUser(tx, userId);
        if (!u) return 'unlinked';
        if (u.email.toLowerCase() === email) return 'unchanged';
        const holder = await repo.userLinkByEmail(tx, email);
        if (holder && holder.id !== userId) {
          holderId = holder.id;
          log.warn('core email change not applied: another account holds the address', { userId, heldBy: holder.id });
          return 'taken';
        }
        await repo.setCoreEmail(tx, userId, email, ts);
        await verificationTokens.deleteForUser(tx, userId); // links mailed to the old address
        await acceptPendingInvites(tx, userId, email, ts);
        log.info('core email change applied', { userId });
        return 'updated';
      }),
    );
  try {
    return await apply();
  } catch (e) {
    // Someone took the address between the check and the write (users.email is unique): nothing was changed.
    const holder = await withSystemScope('core email', (db) => repo.userLinkByEmail(db, email));
    if (holder && !holderId) {
      log.warn('core email change not applied: another account holds the address', { heldBy: holder.id });
      return 'taken';
    }
    throw e;
  }
}

/**
 * `account.email_changed` arrived for `sub` (also sent again with `undo`): the event is only the trigger, the
 * address comes from GET /v1/accounts/{sub}, so retries, an undo and events out of order all end at what is current.
 * Without the email scope (`core:members.email`) the answer carries no address and nothing is stored; the next
 * sign-in brings it in the ID token. Throws when the core can't be asked, so the caller's own retry applies (local:
 * 503, the core sends it again; shadow/core: the inbox's backoff). A refused call (401/403: a scope this client does
 * not have) is not retried: it would fail the same way every time.
 */
export async function refreshCoreEmail(sub: string): Promise<EmailRefresh> {
  if (!oidcSettings()?.coreApiEnabled) return 'skipped';
  if (!(await userIdForSub(sub))) return 'unlinked';
  let a;
  try {
    a = await fetchAccount(sub);
  } catch (err) {
    if (err instanceof CoreError && (err.status === 401 || err.status === 403)) {
      log.warn('core email change: the account could not be read', { status: err.status });
      return 'skipped';
    }
    throw err;
  }
  if (!a || a.status !== 'active') return 'skipped';
  return applyCoreEmail(sub, { email: a.email, emailVerified: a.email_verified });
}

/**
 * A newcomer's verified address is held by an account linked to another `sub`. If that holder has since moved to a
 * different address at the core (and we have not heard), move it and let the newcomer in. Only on the core's word:
 * no answer, no address in the answer, an unverified address or a holder that is not active leaves the conflict.
 */
async function holderMovedOn(holderSub: string, email: string): Promise<boolean> {
  if (!oidcSettings()?.coreApiEnabled) return false;
  try {
    const a = await fetchAccount(holderSub);
    if (!a || a.status !== 'active' || !a.email_verified) return false;
    const theirs = cleanEmail(a.email);
    if (!theirs || theirs === email) return false;
    return (await applyCoreEmail(holderSub, { email: theirs, emailVerified: true })) === 'updated';
  } catch {
    return false;
  }
}

/**
 * Find, link or create the Notivelo account for a core identity:
 *   1. already linked by `sub` (its address follows the core's when the sign-in carried a verified one);
 *   2. else link the account with the same email, but only when the core says the email is verified and that
 *      account isn't linked to another `sub`. If that account never verified its email, whoever made it never
 *      proved the mailbox: its password and sign-ins end with the link (see unusablePassword, revokeAllForUser);
 *   3. else create an account (a random, unusable password; verified when the core says so).
 * Returns the user id and what happened (for logs and tests).
 */
export async function resolveCoreUser(id: CoreIdentity, retried = false): Promise<{ userId: string; outcome: 'existing' | 'linked' | 'created' }> {
  const existing = await userIdForSub(id.sub);
  if (existing) {
    // The safety net for a changed address: never a reason to refuse the sign-in.
    if (id.emailVerified === true && id.email) {
      await applyCoreEmail(id.sub, id).catch((err) => log.warn('core email refresh failed', { userId: existing, err: err instanceof Error ? err.message : String(err) }));
    }
    return { userId: existing, outcome: 'existing' };
  }
  const email = cleanEmail(id.email);
  if (!email)
    throw new HttpError(403, 'Your sign-in did not include an email address. Ask your administrator.', ACCOUNT_NOT_LINKED);
  const byEmail = await withSystemScope('sign-in', (db) => repo.userLinkByEmail(db, email));
  if (byEmail) {
    if (byEmail.id === 'deleted-user') throw new HttpError(403, 'This account cannot be used', ACCOUNT_NOT_LINKED);
    if (byEmail.external_sub && byEmail.external_sub !== id.sub) {
      if (!retried && id.emailVerified === true && (await holderMovedOn(byEmail.external_sub, email))) return resolveCoreUser(id, true);
      log.warn('core account link conflict', { userId: byEmail.id });
      throw new HttpError(409, 'This email address is already linked to a different sign-in. Contact support.', LINK_CONFLICT);
    }
    if (id.emailVerified !== true) {
      // Never take over an existing account on an unverified address.
      throw new HttpError(403, 'Verify your email address with your sign-in provider, then try again.', ACCOUNT_NOT_LINKED);
    }
    const ts = now();
    const unproven = byEmail.email_verified_at === null;
    const newHash = unproven ? await unusablePassword() : null;
    const linked = await withSystemScope('sign-in', (db) =>
      inTx(db, async (tx) => {
        const ok = await repo.linkUser(tx, byEmail.id, id.sub, ts);
        if (!ok) return false;
        if (newHash) {
          // Also ends outstanding reset links (bound to the hash). Access tokens already handed out are refused by
          // verifyAccessToken (server/auth.ts).
          await users.setPasswordHash(tx, byEmail.id, newHash);
          await revokeAllForUser(tx, byEmail.id);
          await verificationTokens.deleteForUser(tx, byEmail.id);
        }
        await acceptPendingInvites(tx, byEmail.id, email, ts);
        return true;
      }),
    );
    if (!linked) return { userId: (await userIdForSub(id.sub)) ?? byEmail.id, outcome: 'existing' };
    log.info('core account linked', { userId: byEmail.id, credentialsReset: unproven });
    return { userId: byEmail.id, outcome: 'linked' };
  }
  const hash = await unusablePassword();
  const userId = newId();
  const name = (id.name ?? '').trim().slice(0, 100) || email.split('@')[0];
  const ts = now();
  const verified = id.emailVerified === true;
  try {
    await withSystemScope('sign-up', (db) =>
      inTx(db, async (tx) => {
        await repo.insertLinkedUser(tx, { id: userId, email, name, passwordHash: hash, color: pickColor(), ts, verified, sub: id.sub });
        if (verified) await acceptPendingInvites(tx, userId, email, ts);
        // Core authority: the personal workspace gets the id of the account's core personal org; the sign-in
        // reconcile creates it (orgSync.ts ensurePersonalWorkspace), not a random id here.
        if (!coreAuthority()) await createWorkspace(userId, `${name.split(' ')[0]}'s Space`, true, tx);
      }),
    );
  } catch (e) {
    // Two first sign-ins racing: the other one won.
    const again = await userIdForSub(id.sub);
    if (again) return { userId: again, outcome: 'existing' };
    throw e;
  }
  log.info('core account created', { userId });
  return { userId, outcome: 'created' };
}

// ── Orgs → workspaces ──

/** Core membership (org_role + app roles, contract §1 Q2) → workspace role. Owners are only ever made by Notivelo. */
export function roleForCore(orgRole: string, roles: string[] = []): Role {
  const r = orgRole.toLowerCase();
  const app = roles.map((x) => x.toLowerCase());
  if (r === 'owner' || r === 'admin' || app.includes('notivelo.admin')) return 'admin';
  if (app.includes('notivelo.editor') || app.includes('notivelo.member')) return 'member';
  if (r === 'guest' || app.includes('notivelo.viewer') || app.includes('notivelo.reader')) return 'viewer';
  return 'member';
}

/** Whether a membership row counts: active, and Notivelo enabled in that org. */
export const membershipCounts = (m: Pick<CoreMembership, 'status' | 'app_installation'>) => m.status === 'active' && m.app_installation === 'enabled';

/**
 * Reconcile a user's org-derived workspace memberships with the core's list (contract §5 reconcile rule): add or
 * update a membership for every mapped org that is active with Notivelo enabled; remove every `via_org` membership
 * whose org is absent or not active. Memberships added inside Notivelo (via_org NULL) are never changed. Personal
 * orgs are never auto-created as workspaces (everyone has their own personal space here).
 * Returns the workspace ids the user was added to (or changed in) and removed from.
 */
export async function syncOrgMemberships(userId: string, memberships: CoreMembership[]): Promise<{ added: string[]; removed: string[] }> {
  const auto = oidcSettings()?.orgWorkspaces === 'auto';
  const added: string[] = [];
  const removed: string[] = [];
  const ts = now();
  await withAccountScope(userId, (db) =>
    inTx(db, async (tx) => {
      const seen = new Set<string>();
      for (const m of memberships.filter(membershipCounts)) {
        let ws = await repo.workspaceForOrg(tx, m.org);
        if (!ws && auto && m.org_kind !== 'personal') {
          ws = await createWorkspace(userId, (m.org_name || 'Organisation').slice(0, 100), false, tx);
          await repo.insertOrgWorkspace(tx, m.org, ws, m.org_name, ts);
          await repo.setMemberViaOrg(tx, ws, userId, m.org);
          added.push(ws);
        }
        if (!ws) continue;
        seen.add(ws);
        const role = roleForCore(m.org_role, m.roles);
        const cur = await repo.orgMembership(tx, ws, userId);
        if (!cur) {
          await repo.insertOrgMember(tx, ws, userId, role, ts, m.org);
          added.push(ws);
        } else if (cur.via_org && cur.role !== role && cur.role !== 'owner') {
          await repo.setMemberRole(tx, ws, userId, role);
          added.push(ws);
        }
      }
      for (const r of await repo.orgDerivedMemberships(tx, userId)) {
        if (seen.has(r.workspace_id) || r.role === 'owner') continue;
        await repo.deleteMember(tx, r.workspace_id, userId);
        removed.push(r.workspace_id);
      }
    }),
  );
  for (const ws of new Set([...added, ...removed])) publish({ type: 'members', workspaceId: ws });
  if (added.length || removed.length) publish({ type: 'workspaces' }, { userIds: [userId] });
  return { added, removed };
}

/** Map a core org to a workspace (admin tooling and tests). */
export function mapOrgToWorkspace(orgId: string, workspaceId: string, orgName: string | null = null): Promise<void> {
  return withOrgScope(workspaceId, (db) => repo.upsertOrgWorkspace(db, orgId, workspaceId, orgName, now()));
}
