// Member list of a core org for the suite's per-app BFFs (combined-app: embedded Docs, Sheets and Slides have no member
// store of their own, so they ask the host). Contract: docs/combined-app/org-members.md. Route: server/routes/sessionVerify.ts
// (POST /api/internal/org/members), same service-token check as session verify (scope notivelo:session.verify).
//
// Only for orgs the requesting user belongs to: the caller sends the user's core `sub`, and that user must be a member
// of the workspace mapped to the org. Anything else (unknown org, unknown user, not a member) is the same answer, so the
// endpoint says nothing about orgs the user is not in.
import { withSystemScope } from '../data/db.ts';
import * as authorityRepo from '../data/coreAuthority/repo.ts';
import * as workspaceRepo from '../data/workspaces/repo.ts';
import { workspaceAuthority } from './authority.ts';
import { roleFromCore } from './coreDirectory.ts';

export interface OrgMember {
  /** The member's core user id (OIDC sub); null for a local-only account that was never linked to the core. */
  sub: string | null;
  /** Notivelo user id (null for a core member who never signed in to Notivelo). */
  user_id: string | null;
  name: string;
  /** Same rule as the app's member list: members see each other's email; core-only members have none. */
  email: string | null;
  role: string;
  /** Notivelo has no avatar images: always null. `color` is the member's accent colour (what Notivelo shows). */
  avatar_url: null;
  color: string;
}

export type OrgMembersResult = { ok: true; org_id: string; members: OrgMember[] } | { ok: false };

export async function orgMembers(orgId: unknown, sub: unknown): Promise<OrgMembersResult> {
  if (typeof orgId !== 'string' || !orgId || orgId.length > 100 || typeof sub !== 'string' || !sub || sub.length > 200) return { ok: false };
  return withSystemScope('org members for suite BFF', async (db) => {
    const map = await authorityRepo.orgMap(db, orgId);
    if (!map) return { ok: false } as const;
    const rows = await workspaceRepo.membersOf(db, map.workspace_id);
    if (!rows.some((m) => m.sub === sub)) return { ok: false } as const;
    const members: OrgMember[] = rows.map((m) => ({ sub: m.sub ?? null, user_id: m.id, name: m.name, email: m.email || null, role: m.role, avatar_url: null, color: m.color }));
    if (workspaceAuthority() === 'core')
      for (const c of await authorityRepo.coreOnlyMembers(db, orgId))
        members.push({ sub: c.sub, user_id: null, name: c.display_name || 'Member', email: null, role: roleFromCore(c.org_role), avatar_url: null, color: '#9ca3af' });
    return { ok: true, org_id: orgId, members } as const;
  });
}
