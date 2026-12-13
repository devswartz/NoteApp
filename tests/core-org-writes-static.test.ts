// N3 evidence (docs/design/core-org-authority.md "Writes"; change spec §7 N2b/N3 exit): in `core` mode no route writes
// workspace_members, workspace_invites or workspaces.name outside the sync module, and every membership write goes
// through the core (server/identity/coreWrites.ts, which records it in core_write_log). A code search, so a new route
// or a new call can't slip past the rule unnoticed. The runtime half (each action leaves a core_write_log row) is in
// tests/core-org-writes.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8');

/** SQL or repo calls that write the three tables (membership rows, local invites, the workspace name). */
const LOCAL_WRITES: [string, RegExp][] = [
  ['SQL write to workspace_members', /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+workspace_members\b/i],
  ['SQL write to workspace_invites', /(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+workspace_invites\b/i],
  ['SQL write to workspaces', /(INSERT\s+INTO|UPDATE)\s+workspaces\b/i],
  ['insertMember', /\binsertMember\(/],
  ['setMemberRole', /\bsetMemberRole\(/],
  ['removeMemberRows / removeMembershipRows', /\bremove(Member|Membership)Rows\(/],
  ['deleteInvite', /\bdeleteInvite\(/],
  ['upsertInvite', /\bupsertInvite\(/],
  ['addMemberIfAbsent', /\baddMemberIfAbsent\(/],
  ['applyMembershipEnded', /\bapplyMembershipEnded\(/],
  ['setWorkspaceFields with a name', /setWorkspaceFields\([^)]*\{\s*name\b/],
  ['createWorkspace (local)', /(?<![.\w])createWorkspace\(\s*req\.user\.id/],
];

const hits = (src: string) => LOCAL_WRITES.filter(([, re]) => re.test(src)).map(([n]) => n);

test('the core-mode route module never writes the three tables itself', () => {
  const src = read('server/routes/workspacesCore.ts');
  assert.deepEqual(hits(src), [], 'server/routes/workspacesCore.ts must leave local writes to the sync module');
  // Every write goes through coreWrite (core_write_log) …
  for (const fn of ['createWorkspace', 'createImportOrg', 'renameWorkspace', 'invite', 'resendInvite', 'revokeInvite', 'changeRole', 'removeMember', 'transferOwnership']) {
    const start = src.indexOf(`export async function ${fn}(`);
    assert.ok(start >= 0, fn);
    const end = src.indexOf('\nexport ', start + 10);
    assert.match(src.slice(start, end < 0 ? undefined : end), /\bcoreWrite\(/, `${fn} calls coreWrite`);
  }
  // … and local changes go through the sync module only.
  assert.match(src, /from '\.\.\/identity\/writeThrough\.ts'/);
});

/** Each local write route in server/routes/workspaces.ts and what must come first in its handler. */
const ROUTES: [string, string][] = [
  ['post', '/workspaces'],
  ['patch', '/workspaces/:id'],
  ['delete', '/workspaces/:id'],
  ['post', '/workspaces/:id/members'],
  ['post', '/workspaces/:id/invites/:email/resend'],
  ['post', '/invites/:token/accept'],
  ['patch', '/workspaces/:id/members/:userId'],
  ['delete', '/workspaces/:id/members/:userId'],
  ['delete', '/workspaces/:id/invites/:email'],
];

function handler(src: string, method: string, route: string): string {
  const re = new RegExp(`(workspaceRoutes|publicWorkspaceRoutes)\\.${method}\\(\\s*'${route.replace(/[/:.]/g, (c) => `\\${c}`)}',`);
  const m = re.exec(src);
  assert.ok(m, `${method.toUpperCase()} ${route} exists`);
  const next = src.slice(m.index + m[0].length).search(/\n(workspaceRoutes|publicWorkspaceRoutes)\.\w+\(/);
  return src.slice(m.index, next < 0 ? undefined : m.index + m[0].length + next);
}

test('every local membership write in workspaces.ts sits behind the core-writes dispatch', () => {
  const src = read('server/routes/workspaces.ts');
  for (const [method, route] of ROUTES) {
    const body = handler(src, method, route);
    // `if (coreWritesActive()) return core.x(…)`, or a block `{ …parse the body… return core.x(…) }` without local writes.
    const guard = body.search(/coreWritesActive\(\)\)\s*(return\s+core\.\w+\(|core\.legacyInviteGone\(\)|\{[\s\S]{0,600}?return\s+core\.\w+\()/);
    assert.ok(guard >= 0, `${method.toUpperCase()} ${route}: dispatches to the core first`);
    for (const [name, re] of LOCAL_WRITES) {
      const w = body.search(re);
      if (w >= 0) assert.ok(guard < w, `${method.toUpperCase()} ${route}: ${name} only after the dispatch`);
    }
  }
  // GET /invites/:token answers "check your email" for workspace invites too.
  assert.match(handler(src, 'get', '/invites/:token'), /coreWritesActive\(\)\)\s*core\.legacyInviteGone\(\)/);
  // No other write route in the file touches the three tables.
  const all = [...src.matchAll(/(workspaceRoutes|publicWorkspaceRoutes)\.(post|patch|put|delete)\(\s*'([^']+)'/g)].map((m) => [m[2], m[3]] as [string, string]);
  for (const [method, route] of all) {
    if (ROUTES.some(([m, r]) => m === method && r === route)) continue;
    assert.deepEqual(hits(handler(src, method, route)), [], `${method.toUpperCase()} ${route} writes none of the three tables`);
  }
});

test('no other route module writes the three tables', () => {
  // auth.ts: password sign-up creates the first workspace; core mode needs AUTH_MODE=oidc, where password sign-up is
  // off. export.ts: an import makes a new workspace whose id is a new core org's (routes/export.ts creates it first).
  const allowed: Record<string, string[]> = { 'auth.ts': ['createWorkspace (local)'] };
  for (const f of fs.readdirSync(path.join(root, 'server/routes'))) {
    if (!f.endsWith('.ts') || f === 'workspaces.ts' || f === 'workspacesCore.ts') continue;
    const found = hits(read(`server/routes/${f}`)).filter((n) => !(allowed[f] ?? []).includes(n));
    assert.deepEqual(found, [], `server/routes/${f}`);
  }
  const exp = read('server/routes/export.ts');
  assert.match(exp, /if \(coreWritesActive\(\)\) \{[\s\S]*createImportOrg/, 'the import creates the core org first');
});

test('local invites and their auto-accept are off while writes go to the core', () => {
  const v = read('server/verification.ts');
  assert.match(v, /coreWritesActive\(\) \? \[\] : await workspaces\.liveInvitesFor/);
  const users = read('server/identity/users.ts');
  assert.match(users, /if \(!coreAuthority\(\)\) await createWorkspace\(/, 'no random-id personal workspace in core mode');
});
