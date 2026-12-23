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
import type { CoreMembership } from './core.ts';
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

/**
 * Find, link or create the Notivelo account for a core identity:
 *   1. already linked by `sub`;
 *   2. else link the account with the same email, but only when the core says the email is verified and that
 *      account isn't linked to another `sub`. If that account never verified its email, whoever made it never
 *      proved the mailbox: its password and sign-ins end with the link (see unusablePassword, revokeAllForUser);
 *   3. else create an account (a random, unusable password; verified when the core says so).
 * Returns the user id and what happened (for logs and tests).
 */
export async function resolveCoreUser(id: CoreIdentity): Promise<{ userId: string; outcome: 'existing' | 'linked' | 'created' }> {
  const existing = await userIdForSub(id.sub);
  if (existing) return { userId: existing, outcome: 'existing' };
  const email = typeof id.email === 'string' ? id.email.trim().toLowerCase() : '';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200)
    throw new HttpError(403, 'Your sign-in did not include an email address. Ask your administrator.', ACCOUNT_NOT_LINKED);
  const byEmail = await withSystemScope('sign-in', (db) => repo.userLinkByEmail(db, email));
  if (byEmail) {
    if (byEmail.id === 'deleted-user') throw new HttpError(403, 'This account cannot be used', ACCOUNT_NOT_LINKED);
    if (byEmail.external_sub && byEmail.external_sub !== id.sub) {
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
