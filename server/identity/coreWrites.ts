// Core-first membership writes (docs/design/core-org-authority.md "Writes"; Church Platform change spec §4, orgs
// contract §14.3 and §15). From N3 every membership write goes to the core first; Notivelo writes locally only after a
// 2xx, using the response (versions included), and in `core` mode that local write is the cache update done by the
// sync module (orgSync.ts). Active in `core`, and in `shadow` with CORE_WRITES=1 (staging rehearsal).
//
//   tokens        the user-bound /v1 token of the web session (sessions.ts coreUserToken) for every write except
//                 POST /v1/orgs, which uses the notivelo-core service token (core:orgs.write)
//   idempotency   every call carries Idempotency-Key: the client's per-action key (header Idempotency-Key, reused on
//                 double clicks and retries), else one made here; stored in core_write_log before the call and reused on
//                 a retry within 24 h. Several core calls of one action get suffixed keys (resend = DELETE + POST).
//   If-Match      org_version (rename) or membership_version (role, remove, leave); a 412 re-reads and counts as done
//                 when the wanted state already holds, else "changed by someone else, reload"
//   errors        mapped exactly as spec §4 "Errors" (mapCoreError below); 429/503/timeouts: 503 + Retry-After, nothing
//                 written locally (the next sweep or point lookup settles an unknown outcome)
import crypto from 'node:crypto';
import type { Request } from 'express';
import { now } from '../db.ts';
import { withSystemScope } from '../data/db.ts';
import { first, run, value } from '../platform/db/index.ts';
import { HttpError } from '../http.ts';
import { log } from '../log.ts';
import { coreWritesActive } from './authority.ts';
import { assertServiceTokenRequest, CoreError, coreApiRequest, coreApiRequestWithToken, ServiceWriteRefused, type CoreApiResponse } from './core.ts';
import { coreUserToken, dropCoreUserToken, REAUTH_REQUIRED } from './sessions.ts';
import { alert } from './serviceToken.ts';

export { coreWritesActive };

/** The core's public origin (for its hosted pages, e.g. /orgs/{org}), from CORE_API_URL (…/v1) or the issuer. */
export function coreOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = (env.CORE_PUBLIC_ORIGIN || env.CORE_API_URL || env.CORE_ISSUER || '').trim();
  try {
    return raw ? new URL(raw).origin : null;
  } catch {
    return null;
  }
}

/** The core's org page, where owners close (delete) an org (Q9). */
export const coreOrgPageUrl = (org: string) => `${coreOrigin() ?? ''}/orgs/${encodeURIComponent(org)}`;

// ── Idempotency keys ──

const KEY_RE = /^[\x21-\x7e]{1,150}$/;

/** The action's key: the client's Idempotency-Key header (prefixed `notivelo:`), else a new `notivelo:<uuid>`. */
export function actionKey(req: Pick<Request, 'get'>): string {
  const k = req.get('idempotency-key')?.trim();
  if (k && KEY_RE.test(k)) return k.startsWith('notivelo:') ? k : `notivelo:${k}`;
  return `notivelo:${crypto.randomUUID()}`;
}

const DAY_MS = 86_400_000;

/** Record the write before the call. A retry with the same key and request reuses it; another request is refused. */
async function logBefore(key: string, w: CoreWrite, hash: string): Promise<void> {
  const ts = now();
  await withSystemScope('core write', async (db) => {
    const cur = await first<{ request_hash: string | null; created_at: string; actor_user_id: string | null }>(db, 'SELECT request_hash, created_at, actor_user_id FROM core_write_log WHERE idempotency_key = ?', [key]);
    if (cur) {
      // The key is the client's: another user's key (or another request) is never reused.
      if (cur.request_hash !== hash || cur.actor_user_id !== w.actorUserId) throw new HttpError(422, 'This request was already sent with different details. Reload and try again.', 'idempotency_key_reused');
      if (Date.now() - Date.parse(cur.created_at) > DAY_MS) throw new HttpError(422, 'This action is too old to retry. Reload and try again.', 'idempotency_key_expired');
      return;
    }
    await run(
      db,
      `INSERT INTO core_write_log (idempotency_key, action, workspace_id, actor_user_id, target_sub, request_hash, core_status, core_request_id, result, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?) ON CONFLICT (idempotency_key) DO NOTHING`,
      [key, w.action, w.workspaceId, w.actorUserId, w.targetSub ?? null, hash, ts],
    );
  });
}

async function logAfter(key: string, status: number, body: unknown, result: string): Promise<void> {
  const reqId = body && typeof body === 'object' && typeof (body as { request_id?: unknown }).request_id === 'string' ? String((body as { request_id: string }).request_id).slice(0, 100) : null;
  await withSystemScope('core write', (db) => run(db, 'UPDATE core_write_log SET core_status = ?, core_request_id = ?, result = ? WHERE idempotency_key = ?', [status, reqId, result.slice(0, 200), key])).catch(
    (err) => log.warn('core write log update failed', { err: err instanceof Error ? err.message : String(err) }),
  );
}

// ── The call ──

export interface CoreWrite {
  /** What the user did: create_workspace, rename, invite, invite_revoke, invite_resend, role, remove, leave, transfer, accept_pending. */
  action: string;
  workspaceId: string | null;
  actorUserId: string;
  targetSub?: string | null;
  method: 'POST' | 'PATCH' | 'DELETE';
  path: string;
  body?: unknown;
  /** The version for If-Match (PATCH/DELETE of an org or membership). */
  ifMatch?: number | null;
  /** 'user': the web session's core token; 'service': the notivelo-core token (POST /v1/orgs only). */
  token: 'user' | 'service';
  /** The web session (token 'user'). */
  sessionId?: string | null;
  /** Idempotency-Key for this call (actionKey(req), plus a suffix when one action makes several calls). */
  key: string;
  /** 412: re-read; true = the wanted state already holds (counts as done). */
  settle412?: () => Promise<boolean>;
  /** 404: drop the cached membership/org (best effort). */
  on404?: () => Promise<void>;
}

/** The answer of a successful write (any 2xx; `settled` when a 412 turned out to be done already). */
export interface CoreWriteResult {
  status: number;
  body: unknown;
  settled?: boolean;
}

const hashOf = (w: CoreWrite) => crypto.createHash('sha256').update(`${w.method} ${w.path}\n${w.body === undefined ? '' : JSON.stringify(w.body)}`).digest('hex');

/** A request without a web session (a native or password token) has no user-bound core token on the server. */
export function requireWebSession(req: Request): string {
  const sid = req.identity?.kind === 'bff' ? req.identity.bffSessionId : undefined;
  // Native apps (ADR-081) switch to the core directly on this code; older builds show the sentence.
  if (!sid)
    throw new HttpError(
      409,
      'Members and invitations of this workspace are now managed by your organisation’s sign-in service. Update the Notivelo app, or make this change in the web app.',
      'manage_at_core',
    );
  return sid;
}

/**
 * Send one write to the core, core_write_log around it. Returns the 2xx answer; any other answer becomes the HttpError
 * of spec §4 "Errors". Nothing local is written here.
 */
export async function coreWrite(w: CoreWrite): Promise<CoreWriteResult> {
  // Service token: only POST /v1/orgs with owner_sub = the acting user's sub (core.ts assertServiceTokenRequest),
  // checked here too so a refused write never reaches core_write_log.
  let actorSub: string | null = null;
  if (w.token === 'service') {
    actorSub = (await withSystemScope('core write', (db) => value<string | null>(db, 'SELECT external_sub FROM users WHERE id = ?', [w.actorUserId]))) ?? null;
    try {
      assertServiceTokenRequest(w.method, w.path, w.body, actorSub);
    } catch (err) {
      if (!(err instanceof ServiceWriteRefused)) throw err;
      alert('core_service_write_refused', { action: w.action, method: w.method, path: w.path.split('?')[0] });
      throw new HttpError(500, 'Something went wrong', 'service_write_refused');
    }
  }
  const hash = hashOf(w);
  await logBefore(w.key, w, hash);
  const headers: Record<string, string> = { 'idempotency-key': w.key };
  if (w.ifMatch !== undefined && w.ifMatch !== null) headers['if-match'] = `"${w.ifMatch}"`;
  let r: CoreApiResponse;
  try {
    if (w.token === 'service') r = await coreApiRequest(w.method, w.path, { body: w.body, headers, actorSub });
    else {
      const sid = w.sessionId;
      if (!sid) throw new HttpError(409, 'Members and invitations of this workspace are now managed by your organisation’s sign-in service. Update the Notivelo app, or make this change in the web app.', 'manage_at_core');
      const send = async () => coreApiRequestWithToken(w.method, w.path, await coreUserToken(sid), { body: w.body, headers });
      r = await send();
      if (r.status === 401) {
        // invalid_token: one fresh token, then reauth_required.
        dropCoreUserToken(sid);
        r = await send();
        if (r.status === 401) {
          dropCoreUserToken(sid);
          await logAfter(w.key, 401, r.body, 'reauth_required');
          throw new HttpError(401, 'Sign in again to change members.', REAUTH_REQUIRED);
        }
      }
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    await logAfter(w.key, 0, null, 'unavailable');
    log.warn('core write failed', { action: w.action, err: err instanceof Error ? err.message : String(err), status: err instanceof CoreError ? err.status : undefined });
    throw unavailable(null);
  }
  if (r.status >= 200 && r.status < 300) {
    await logAfter(w.key, r.status, r.body, 'ok');
    return { status: r.status, body: r.body };
  }
  const code = problemCode(r.body);
  await logAfter(w.key, r.status, r.body, code ?? `http_${r.status}`);
  if (r.status === 412 && w.settle412) {
    try {
      if (await w.settle412()) return { status: 200, body: null, settled: true };
    } catch (err) {
      log.warn('core write: re-read after 412 failed', { action: w.action, err: err instanceof Error ? err.message : String(err) });
    }
  }
  if (r.status === 404 && w.on404) await w.on404().catch(() => undefined);
  if (r.status === 403 && code === 'insufficient_scope' && w.sessionId) dropCoreUserToken(w.sessionId);
  throw mapCoreError(r.status, r.body, w.action);
}

function problemCode(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { code?: unknown; error?: unknown };
  return typeof b.code === 'string' ? b.code : typeof b.error === 'string' ? b.error : null;
}

function unavailable(retryAfter: string | null): HttpError {
  const s = Number(retryAfter);
  return new HttpError(503, 'Membership changes are unavailable, try again.', 'core_unavailable', { headers: { 'Retry-After': String(Number.isFinite(s) && s > 0 ? Math.min(Math.ceil(s), 3600) : 30) } });
}

const CONFLICTS: Record<string, string> = {
  last_owner: 'A workspace needs at least one owner. Make someone else an owner first.',
  already_member: 'That person is already a member.',
  personal_org: 'A personal workspace has no other members. Create a team workspace to work with others.',
  invitation_used: 'That invitation was already used or revoked.',
  org_not_active: 'This workspace is closing or suspended: membership changes are not possible.',
};

/** Spec §4 "Errors": the core's answer → what Notivelo returns. */
export function mapCoreError(status: number, body: unknown, action: string): HttpError {
  const code = problemCode(body);
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (status === 400 || status === 422) {
    const errs = Array.isArray(b.errors) ? (b.errors as { path?: unknown; code?: unknown }[]) : [];
    const field = errs.map((e) => (typeof e.path === 'string' ? e.path.replace(/^\//, '') : '')).filter(Boolean)[0] ?? null;
    if (code === 'idempotency_key_reused') return new HttpError(400, 'This request was already sent with different details. Reload and try again.', code);
    if (code === 'unknown_account') return new HttpError(400, 'That account is not active.', code);
    return new HttpError(400, field ? `Check the ${field} field.` : 'The request was not accepted. Check the details and try again.', code ?? 'invalid_request', field ? { extra: { field } } : undefined);
  }
  if (status === 401) return new HttpError(401, 'Sign in again to change members.', REAUTH_REQUIRED);
  if (status === 403) {
    if (code === 'insufficient_scope') return new HttpError(401, 'Sign in again to change members: your session needs a new permission.', REAUTH_REQUIRED);
    if (code === 'forbidden_role') return new HttpError(403, 'Only an owner can do this. Ask an owner.', 'forbidden_role');
    if (code === 'invitation_email_mismatch') return new HttpError(403, 'This invitation was sent to another email address.', code);
    return new HttpError(403, 'You can’t do that here.', code ?? 'forbidden');
  }
  if (status === 404) return new HttpError(404, action.startsWith('invite') ? 'Invitation not found.' : 'Not found. Notivelo may not be enabled for this workspace.', 'not_found');
  if (status === 409) return new HttpError(409, CONFLICTS[code ?? ''] ?? 'That conflicts with the current state. Reload and try again.', code ?? 'conflict');
  if (status === 410) return new HttpError(410, 'That invitation has expired. Send a new one.', code ?? 'invitation_expired');
  if (status === 412) return new HttpError(412, 'This was changed by someone else. Reload and try again.', 'version_conflict');
  if (status === 428) {
    alert('core_write_precondition_missing', { action });
    return new HttpError(500, 'Something went wrong', 'precondition_required');
  }
  if (status === 429 || status >= 500) return unavailable(typeof b.retry_after === 'string' || typeof b.retry_after === 'number' ? String(b.retry_after) : null);
  return new HttpError(502, 'The membership service answered unexpectedly. Try again.', code ?? `http_${status}`);
}

/** Tests and the code-search check: every membership write appears in core_write_log under its action. */
export const writeLogCount = (action?: string) =>
  withSystemScope('core write', async (db) => Number((await first<{ n: number }>(db, `SELECT COUNT(*) AS n FROM core_write_log${action ? ' WHERE action = ?' : ''}`, action ? [action] : []))?.n ?? 0));

/**
 * GET with the web session's user-bound token (GET /v1/orgs/{id}/invitations: owner/admin, not cached). A 401 gets one
 * fresh token; errors map as for writes.
 */
export async function coreUserGet(sessionId: string, path: string): Promise<unknown> {
  let r: CoreApiResponse;
  try {
    r = await coreApiRequestWithToken('GET', path, await coreUserToken(sessionId));
    if (r.status === 401) {
      dropCoreUserToken(sessionId);
      r = await coreApiRequestWithToken('GET', path, await coreUserToken(sessionId));
    }
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw unavailable(null);
  }
  if (r.status >= 200 && r.status < 300) return r.body;
  throw mapCoreError(r.status, r.body, 'invite_list');
}
