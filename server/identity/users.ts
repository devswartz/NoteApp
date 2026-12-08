// Core identity → Notivelo user, and core orgs → workspace memberships. docs/design/core-auth-migration.md §5.4, §5.5.
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { db, newId, now, pickColor } from '../db.ts';
import { HttpError } from '../http.ts';
import { log } from '../log.ts';
import { publish } from '../events.ts';
import { createWorkspace } from '../workspaces.ts';
import { acceptPendingInvites } from '../verification.ts';
import { oidcSettings } from './config.ts';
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

/** The user linked to a core `sub`, or null. */
export function userIdForSub(sub: string): string | null {
  const r = db.prepare('SELECT id FROM users WHERE external_sub = ?').get(sub) as { id: string } | undefined;
  return r?.id ?? null;
}

/**
 * Find, link or create the Notivelo account for a core identity:
 *   1. already linked by `sub`;
 *   2. else link the account with the same email, but only when the core says the email is verified and that
 *      account isn't linked to another `sub`;
 *   3. else create an account (a random, unusable password; verified when the core says so).
 * Returns the user id and what happened (for logs and tests).
 */
export async function resolveCoreUser(id: CoreIdentity): Promise<{ userId: string; outcome: 'existing' | 'linked' | 'created' }> {
  const existing = userIdForSub(id.sub);
  if (existing) return { userId: existing, outcome: 'existing' };
  const email = typeof id.email === 'string' ? id.email.trim().toLowerCase() : '';
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200)
    throw new HttpError(403, 'Your sign-in did not include an email address. Ask your administrator.', ACCOUNT_NOT_LINKED);
  const byEmail = db.prepare('SELECT id, external_sub FROM users WHERE email = ?').get(email) as { id: string; external_sub: string | null } | undefined;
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
    const linked = db.transaction(() => {
      const r = db.prepare('UPDATE users SET external_sub = ?, external_linked_at = ?, email_verified_at = COALESCE(email_verified_at, ?) WHERE id = ? AND external_sub IS NULL').run(id.sub, ts, ts, byEmail.id);
      if (r.changes) acceptPendingInvites(byEmail.id, email, ts);
      return r.changes > 0;
    })();
    if (!linked) return { userId: userIdForSub(id.sub) ?? byEmail.id, outcome: 'existing' };
    log.info('core account linked', { userId: byEmail.id });
    return { userId: byEmail.id, outcome: 'linked' };
  }
  // A new account. The password hash is real bcrypt of random bytes, so password sign-in simply never matches.
  const hash = await bcrypt.hash(crypto.randomBytes(32).toString('base64url'), 10);
  const userId = newId();
  const name = (id.name ?? '').trim().slice(0, 100) || email.split('@')[0];
  const ts = now();
  const verified = id.emailVerified === true;
  try {
    db.transaction(() => {
      db.prepare('INSERT INTO users (id, email, name, password_hash, color, created_at, email_verified_at, external_sub, external_linked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        userId, email, name, hash, pickColor(), ts, verified ? ts : null, id.sub, ts,
      );
      if (verified) acceptPendingInvites(userId, email, ts);
      createWorkspace(userId, `${name.split(' ')[0]}'s Space`, true);
    })();
  } catch (e) {
    // Two first sign-ins racing: the other one won.
    const again = userIdForSub(id.sub);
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
export function syncOrgMemberships(userId: string, memberships: CoreMembership[]): { added: string[]; removed: string[] } {
  const auto = oidcSettings()?.orgWorkspaces === 'auto';
  const added: string[] = [];
  const removed: string[] = [];
  const ts = now();
  db.transaction(() => {
    const seen = new Set<string>();
    for (const m of memberships.filter(membershipCounts)) {
      let map = db.prepare('SELECT workspace_id FROM org_workspaces WHERE org_id = ?').get(m.org) as { workspace_id: string } | undefined;
      if (!map && auto && m.org_kind !== 'personal') {
        const ws = createWorkspace(userId, (m.org_name || 'Organisation').slice(0, 100), false);
        db.prepare('INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at) VALUES (?, ?, ?, ?)').run(m.org, ws, m.org_name, ts);
        db.prepare('UPDATE workspace_members SET via_org = ? WHERE workspace_id = ? AND user_id = ?').run(m.org, ws, userId);
        map = { workspace_id: ws };
        added.push(ws);
      }
      if (!map) continue;
      seen.add(map.workspace_id);
      const role = roleForCore(m.org_role, m.roles);
      const cur = db.prepare('SELECT role, via_org FROM workspace_members WHERE workspace_id = ? AND user_id = ?').get(map.workspace_id, userId) as
        | { role: Role; via_org: string | null }
        | undefined;
      if (!cur) {
        db.prepare('INSERT INTO workspace_members (workspace_id, user_id, role, joined_at, via_org) VALUES (?, ?, ?, ?, ?)').run(map.workspace_id, userId, role, ts, m.org);
        added.push(map.workspace_id);
      } else if (cur.via_org && cur.role !== role && cur.role !== 'owner') {
        db.prepare('UPDATE workspace_members SET role = ? WHERE workspace_id = ? AND user_id = ?').run(role, map.workspace_id, userId);
        added.push(map.workspace_id);
      }
    }
    const orgRows = db.prepare('SELECT workspace_id, role FROM workspace_members WHERE user_id = ? AND via_org IS NOT NULL').all(userId) as { workspace_id: string; role: Role }[];
    for (const r of orgRows) {
      if (seen.has(r.workspace_id) || r.role === 'owner') continue;
      db.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(r.workspace_id, userId);
      removed.push(r.workspace_id);
    }
  })();
  for (const ws of new Set([...added, ...removed])) publish({ type: 'members', workspaceId: ws });
  if (added.length || removed.length) publish({ type: 'workspaces' }, { userIds: [userId] });
  return { added, removed };
}

/** Map a core org to a workspace (admin tooling and tests). */
export function mapOrgToWorkspace(orgId: string, workspaceId: string, orgName: string | null = null) {
  db.prepare(
    'INSERT INTO org_workspaces (org_id, workspace_id, org_name, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(org_id) DO UPDATE SET workspace_id = excluded.workspace_id, org_name = excluded.org_name',
  ).run(orgId, workspaceId, orgName, now());
}
