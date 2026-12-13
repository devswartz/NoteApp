// Who is the authority for workspaces, memberships and roles (docs/design/core-org-authority.md; Church Platform
// notivelo-core-org-authority-change-spec §2 "Flag"):
//
//   WORKSPACE_AUTHORITY=local   (default) Notivelo's own tables, exactly as before. Nothing below runs.
//   WORKSPACE_AUTHORITY=shadow  N2: local stays the truth; the core's memberships are read (sweep, webhooks, sign-in)
//                               into core_memberships and every access check is compared with the core's answer.
//   WORKSPACE_AUTHORITY=core    N3: workspace_members is a cache built from the core (core_memberships x org_workspaces
//                               x users.external_sub); webhooks and the sweep apply changes; unmapped team orgs with
//                               Notivelo installed get a workspace.
//
// Runtime override exactly like the auth-mode flag: the file <DATA_DIR>/workspace-authority (WORKSPACE_AUTHORITY_FILE)
// holds one word and wins over the env; PUT /api/admin/workspace-authority writes it; deleting it returns to the env.
// Rollback: `core` -> `shadow` or `local` at any time; local tables are never dropped in N0-N3.
//
// shadow/core need AUTH_MODE=oidc, CORE_API_URL set (not "off") and the notivelo-core private key readable. A
// local-only install (AUTH_MODE local/both, CORE_API_URL unset or off, no issuer) is forced to `local`; a configured
// install whose key is unreadable refuses to start in production (checkAuthorityConfig) and the admin PUT refuses.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config.ts';
import { log } from '../log.ts';
import { authMode, oidcSettings } from './config.ts';
import { coreServiceAuth, serviceKeyProblem } from './serviceToken.ts';

export type WorkspaceAuthority = 'local' | 'shadow' | 'core';
export const AUTHORITIES: WorkspaceAuthority[] = ['local', 'shadow', 'core'];
const parse = (v: string | undefined | null): WorkspaceAuthority | null => {
  const m = (v ?? '').trim().toLowerCase();
  return (AUTHORITIES as string[]).includes(m) ? (m as WorkspaceAuthority) : null;
};

export const authorityFile = () => process.env.WORKSPACE_AUTHORITY_FILE || path.join(DATA_DIR, 'workspace-authority');
let cached: { at: number; file: string; mode: WorkspaceAuthority | null } | null = null;

/** The runtime flag (null = none). Cached for a second. */
export function runtimeAuthority(): WorkspaceAuthority | null {
  const file = authorityFile();
  if (cached && cached.file === file && Date.now() - cached.at < 1000) return cached.mode;
  let mode: WorkspaceAuthority | null = null;
  try {
    mode = parse(fs.readFileSync(file, 'utf8'));
  } catch {
    mode = null;
  }
  cached = { at: Date.now(), file, mode };
  return mode;
}

/** Set (or clear, with null) the runtime flag. Atomic (write + rename); takes effect at once in this process. */
export function setRuntimeAuthority(mode: WorkspaceAuthority | null) {
  const file = authorityFile();
  if (mode === null) fs.rmSync(file, { force: true });
  else {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${mode}\n`);
    fs.renameSync(tmp, file);
  }
  cached = null;
}

/** What the flag asks for (runtime file, else env, else local), before the preconditions. */
export function requestedAuthority(env: NodeJS.ProcessEnv = process.env): WorkspaceAuthority {
  if (env === process.env) {
    const rt = runtimeAuthority();
    if (rt) return rt;
  }
  return parse(env.WORKSPACE_AUTHORITY) ?? 'local';
}

/**
 * A local-only install: no core to be governed by (AUTH_MODE is not oidc, no issuer, or CORE_API_URL unset/off).
 * Such an install is always `local` (spec §8: SQLite single-user, desktop, self-hosted).
 */
export function localOnly(env: NodeJS.ProcessEnv = process.env): boolean {
  if (authMode(env) !== 'oidc') return true;
  const s = oidcSettings(env);
  if (!s || !s.coreApiEnabled) return true;
  return !(env.CORE_API_URL ?? '').trim();
}

/** Why shadow/core can't be used now (null = they can). Never contains a secret. */
export function authorityProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  if (authMode(env) !== 'oidc') return 'WORKSPACE_AUTHORITY shadow/core needs AUTH_MODE=oidc';
  const s = oidcSettings(env);
  if (!s) return 'WORKSPACE_AUTHORITY shadow/core needs CORE_ISSUER';
  if (!s.coreApiEnabled || !(env.CORE_API_URL ?? '').trim()) return 'WORKSPACE_AUTHORITY shadow/core needs CORE_API_URL (the core /v1 resource)';
  return serviceKeyProblem(env);
}

const loggedForced = new Set<string>();

/**
 * The authority in effect. shadow/core fall back to `local` when the install is local-only (logged once per reason);
 * the key file is checked at start-up and on the admin PUT, not on every call.
 */
export function workspaceAuthority(env: NodeJS.ProcessEnv = process.env): WorkspaceAuthority {
  const want = requestedAuthority(env);
  if (want === 'local') return 'local';
  if (localOnly(env)) {
    const k = `${want}:local-only`;
    if (!loggedForced.has(k)) {
      loggedForced.add(k);
      log.warn('workspace authority forced to local (local-only install)', { requested: want });
    }
    return 'local';
  }
  return want;
}

export const coreAuthority = (env: NodeJS.ProcessEnv = process.env) => workspaceAuthority(env) === 'core';
export const shadowAuthority = (env: NodeJS.ProcessEnv = process.env) => workspaceAuthority(env) === 'shadow';
/**
 * Membership writes go to the core first (server/identity/coreWrites.ts): `core`, or `shadow` with CORE_WRITES=1 (the
 * staging rehearsal of N2b). Local invites, their mailer and their auto-accept at sign-up are off then.
 */
export function coreWritesActive(env: NodeJS.ProcessEnv = process.env): boolean {
  const a = workspaceAuthority(env);
  return a === 'core' || (a === 'shadow' && /^(1|true|yes|on)$/i.test((env.CORE_WRITES ?? '').trim()));
}

/** The core is read (sweep, webhook inbox, point lookups): shadow or core. */
export const coreReads = (env: NodeJS.ProcessEnv = process.env) => workspaceAuthority(env) !== 'local';

/**
 * Start-up check: null, or why the server must not start. Asking for shadow/core on a configured core install whose
 * key can't be read is an error (production exits); a local-only install is simply forced to local.
 */
export function checkAuthorityConfig(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.WORKSPACE_AUTHORITY ?? '').trim();
  if (raw && !parse(raw)) return `WORKSPACE_AUTHORITY must be local, shadow or core (got "${raw.slice(0, 20)}")`;
  const svc = coreServiceAuth(env);
  if (!svc) return `CORE_SERVICE_AUTH must be auto or private_key_jwt (got "${(env.CORE_SERVICE_AUTH ?? '').trim().slice(0, 20)}")`;
  // CORE_SERVICE_AUTH=private_key_jwt: every /v1 call uses the key, so a configured /v1 needs it readable in any mode.
  if (svc === 'private_key_jwt' && oidcSettings(env)?.coreApiEnabled) {
    const problem = serviceKeyProblem(env);
    if (problem) return `CORE_SERVICE_AUTH=private_key_jwt: ${problem}`;
  }
  const want = requestedAuthority(env);
  if (want === 'local' || localOnly(env)) return null;
  return authorityProblem(env);
}

/** Tests: forget the cached runtime flag. */
export function resetAuthorityCache() {
  cached = null;
  loggedForced.clear();
}
