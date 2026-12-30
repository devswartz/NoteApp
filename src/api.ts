// API client: base URL, bearer-token session (access + rotating refresh token),
// JSON fetch wrapper with one transparent refresh-and-retry on 401.
//
// - The API base is the server the desktop shell injects (__NOTEAPP_API_URL__)
//   or the mobile app's (src/platform/serverUrl.ts), else VITE_API_URL (other shells, other origins), else the page's own
//   origin. WebSocket URLs are derived from it.
// - The access token lives only in memory. The refresh token is persisted
//   (tokenStore) and rotated on every refresh. Refreshes are single-flight per
//   tab and serialized across tabs, each reading the latest stored token.
import type {
  AdminNotebook,
  AuthSession,
  GrantPrincipalKind,
  GrantRole,
  Health,
  NotebookGrant,
  NotebookGrants,
  SearchResult,
  Task,
  TaskAudience,
  TaskPatch,
  Team,
  UnifiedTree,
  User,
  Visibility,
  WorkspaceInviteInput,
  WorkspaceInviteResult,
} from '../shared/types.ts';
import { EMAIL_UNVERIFIED } from '../shared/config.ts';
import { signUploadPath, type FileKey } from '../shared/fileLinks.ts';
import { detectPlatform, platform } from './platform/index.ts';
import { mobileServerUrl, REFRESH_TOKEN_KEY, serverBuild } from './platform/serverUrl.ts';
import { mayTryMigration, type MigrateTries } from './lib/authMigration.ts';
import { isLeaving, leavePage, startOverPending } from './lib/freshPage.ts';
import { createSignOutPending, FRESH_LOGIN_KEY, type LogoutAnswer, type SessionName, type Settled } from './lib/signOutPending.ts';

// The desktop shell injects its configured server before any script runs. Only
// trusted inside Tauri and only as a string, so a DOM element with that id
// (DOM clobbering) can't redirect the web build's API calls.
const injectedApiUrl = (globalThis as { __NOTEAPP_API_URL__?: unknown }).__NOTEAPP_API_URL__;
// The mobile shell: the locked production server, or (debug / internal builds) the one picked there
// (src/platform/serverUrl.ts).
const kind = detectPlatform();
const shellApiUrl =
  kind === 'tauri' && typeof injectedApiUrl === 'string' ? injectedApiUrl : kind === 'capacitor' ? mobileServerUrl(serverBuild()) : undefined;
const API_BASE = (shellApiUrl ?? import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');

/** Absolute or same-origin URL for an API path ("/me" → ".../api/me"). */
export const apiUrl = (path: string) => `${API_BASE}/api${path}`;
/** The web app is served by the API's own origin: the Universal Core sign-in (a same-origin cookie session) works here. */
export const sameOriginApi = () => API_BASE === '';

/**
 * URL to show or open a file the API returned ("/uploads/…"): on the API's origin, signed for the
 * signed-in user (shared/fileLinks.ts), since an <img> or download link can't send the token.
 * Anything else is returned unchanged.
 */
export const fileUrl = (url: string) => (url.startsWith('/uploads/') ? API_BASE + signUploadPath(url, currentFileKey()) : url);

/** The same file's plain, unsigned URL, for exports and copies that outlive the session (opening one signs it again: /open-file). */
export const plainFileUrl = (url: string) => (url.startsWith('/uploads/') ? API_BASE + url : url);

// ───────────── Upload link key ─────────────
// Comes with every session (login, refresh), so it rolls over with the access token; the server
// re-checks access on every file request, so a key only ever opens what its user can see.
let fileKey: FileKey | null = null;
let fileKeyFetch: Promise<void> | null = null;

/** While locked notes are unlocked on this sign-in: a key whose links also open files on locked pages (src/lib/lockedNotes.ts). */
let lockedFileKey: FileKey | null = null;
export function setLockedFileKey(k: FileKey | null) {
  lockedFileKey = k;
}

/** The key to sign upload links with, while it still has a little life left (else null: links render unsigned). */
function currentFileKey(): FileKey | null {
  if (lockedFileKey && lockedFileKey.e - Date.now() / 1000 > 60) return lockedFileKey;
  if (!fileKey) return null;
  const left = fileKey.e - Date.now() / 1000;
  if (left < 15 * 60) {
    // Nearly expired (a device that slept through refreshes): fetch a new one for next time.
    fileKeyFetch ??= api<FileKey>('/files/key')
      .then((k) => void (fileKey = k))
      .catch(() => {})
      .finally(() => (fileKeyFetch = null));
  }
  return left > 60 ? fileKey : null;
}

/** ws(s):// URL on the API's origin for a WebSocket path ("/api/events", "/collab"). */
export function wsUrl(path: string): string {
  const base = API_BASE || `${location.protocol}//${location.host}`;
  return base.replace(/^http/, 'ws') + path;
}

/** WebSocket subprotocols carrying the access token (the server never echoes the token). */
export function wsProtocols(): string[] {
  return access ? ['noteapp.v1', `bearer.${access.token}`] : ['noteapp.v1'];
}

// ───────────── Token storage ─────────────
// The refresh token lives in platform secure storage (the OS keychain in the shells).
const REFRESH_KEY = REFRESH_TOKEN_KEY;
export const tokenStore = {
  get: (): Promise<string | null> => platform.secureStorage.get(REFRESH_KEY),
  async set(token: string | null): Promise<void> {
    if (token) await platform.secureStorage.set(REFRESH_KEY, token);
    else await platform.secureStorage.remove(REFRESH_KEY);
    platform.kv.remove('noteapp.token'); // pre-refresh-token sessions
  },
};

// ───────────── Session ─────────────
let access: { token: string; expiresAt: number } | null = null;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let refreshing: Promise<AuthSession | null> | null = null;

/** Whose data this tab shows; null when signed out. */
let sessionUser: string | null = null;
export function setSessionUser(id: string | null) {
  sessionUser = id;
}

export function getAccessToken(): string | null {
  return access?.token ?? null;
}

/** Adopt a session returned by /auth/login, /auth/register or /auth/refresh. */
export async function startSession(s: AuthSession) {
  await tokenStore.set(s.refreshToken);
  access = { token: s.accessToken, expiresAt: Date.now() + s.expiresIn * 1000 };
  if (s.fileKey) fileKey = s.fileKey;
  if (refreshTimer) clearTimeout(refreshTimer);
  // Refresh a minute before expiry so sockets and requests always have a valid token.
  refreshTimer = setTimeout(() => void refreshSession(), Math.max(5_000, (s.expiresIn - 60) * 1000));
}

// ───────────── Universal Core sign-in (web) ─────────────
// With the core on, the web signs in through the server (BFF, docs/design/core-auth-migration.md §5.3): the server
// keeps an HttpOnly session cookie and the browser never holds a token. Same-origin requests and sockets carry the
// cookie on their own, so nothing else here changes: no Authorization header is sent while `access` is null.
let cookieSession = false;
let endSessionUrl: string | null = null;
export const inCookieSession = () => cookieSession;
/** After sign-out of a core session: where to end the core's own session (RP-initiated logout), once. */
export function takeEndSessionUrl(): string | null {
  const u = endSessionUrl;
  endSessionUrl = null;
  return u;
}

// ───────────── A sign-out the server has not heard of yet (src/lib/signOutPending.ts) ─────────────
// Only the server can end the cookie session. A sign-out that could not reach it is written down on the device and
// finished before anything uses the cookie again: cookieUser() below is the one place a cookie session is adopted
// (page load, reload, another tab, a socket's or a module's re-check all come through it), and it waits for that.
// Until then the app stays signed out, its requests leave the cookie out (api()), and the sign-out is sent again
// when the network returns and at growing intervals. It names the session it was meant for, so the server never ends
// a newer one with it.
/** How long the sign-out request may take. */
const SIGN_OUT_TIMEOUT_MS = 10_000;
/** After an attempt without a certain answer, the next one that isn't asked for waits this long (requests on the sign-in page). */
const SIGN_OUT_RETRY_GAP_MS = 5_000;

async function sendSignOut(ref: string | null): Promise<LogoutAnswer | null> {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  const csrf = csrfToken();
  if (csrf) headers.set('X-CSRF-Token', csrf);
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), SIGN_OUT_TIMEOUT_MS);
  try {
    const r = await fetch(apiUrl('/auth/oidc/logout'), {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(ref ? { for: ref } : {}),
      signal: stop.signal,
    });
    // Only our server's own JSON counts as an answer (signOutPending.ts `certain`): not a page that something on the
    // way put in its place.
    const json: unknown = r.headers.get('content-type')?.includes('json') ? await r.json().catch(() => null) : null;
    const body = (json && typeof json === 'object' && !Array.isArray(json) ? json : {}) as Record<string, unknown>;
    const url = body.endSessionUrl;
    return {
      status: r.status,
      ok: body.ok === true,
      error: typeof body.error === 'string',
      code: typeof body.code === 'string' ? body.code : undefined,
      session: typeof body.session === 'string' ? body.session : undefined,
      endSessionUrl: typeof url === 'string' || url === null ? url : undefined,
    };
  } catch {
    return null; // no network, or no answer in time
  } finally {
    clearTimeout(timer);
  }
}

/** How long the question "which session is this?" may take when Sign out is pressed. */
const SESSION_NAME_TIMEOUT_MS = 4_000;

/** Which session the browser's cookie holds right now, from the server. Null: no certain answer. */
async function sessionName(): Promise<SessionName | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), SESSION_NAME_TIMEOUT_MS);
  try {
    const r = await fetch(apiUrl('/me'), { credentials: 'same-origin', signal: stop.signal });
    const json: unknown = r.headers.get('content-type')?.includes('json') ? await r.json().catch(() => null) : null;
    const body = (json && typeof json === 'object' && !Array.isArray(json) ? json : null) as Record<string, unknown> | null;
    if (!body) return null;
    if (r.status === 401) return { signedIn: false, ref: null };
    if (!r.ok || typeof body.id !== 'string') return null;
    return { signedIn: true, ref: typeof body.sessionRef === 'string' && body.sessionRef ? body.sessionRef : null };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const signOutPending = createSignOutPending({
  kv: platform.kv,
  send: sendSignOut,
  name: sessionName,
  // Its own lock: finishing runs inside the refresh lock (refreshSession), and these locks don't nest.
  lock: (fn) => platform.withLock('noteapp-sign-out', fn),
  newId: () => newActionKey(),
});

/** A confirmed sign-out has not reached the server yet: nothing may use the cookie session. */
export const signOutUnfinished = () => sameOriginApi() && !!signOutPending.pending();
/** The pending sign-out (for the other tabs: src/store/session.ts) and the session this tab is on. */
export const pendingSignOut = () => signOutPending.pending();
export const webSessionRef = () => signOutPending.session();

let onSignOutFinished: () => void = () => {};
/** Called when a pending sign-out was finished and the core's own sign-out is due (takeEndSessionUrl). */
export function setSignOutFinishedHandler(fn: () => void) {
  onSignOutFinished = fn;
}

let finishing: Promise<Settled> | null = null;
let lastUnfinishedAt = 0;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryAttempt = 0;

/** Try again later while this page stays open: ~5 s, 10 s, 20 s … up to 5 minutes apart. Never reloads the page. */
function retrySignOutLater() {
  if (typeof window === 'undefined' || retryTimer) return;
  const ms = Math.min(300_000, 5_000 * 2 ** retryAttempt++);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void finishSignOut();
  }, ms);
}

/**
 * Finish a pending sign-out. Resolves once the server has answered or could not. `asked`: the user pressed Sign in.
 * `force`: don't skip because an attempt has just failed.
 */
function finishSignOut({ asked = false, force = asked }: { asked?: boolean; force?: boolean } = {}): Promise<Settled> {
  if (!sameOriginApi() || !signOutPending.pending()) return Promise.resolve({ outcome: 'nothing', done: true, endSessionUrl: null });
  // Offline, or tried a moment ago: no request (the 'online' listener and the timer come back to it).
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (!force && (offline || Date.now() - lastUnfinishedAt < SIGN_OUT_RETRY_GAP_MS)) {
    if (!offline) retrySignOutLater();
    return Promise.resolve({ outcome: 'unfinished', done: false, endSessionUrl: null });
  }
  // One at a time; the user's own (Sign in) is not answered by an attempt that was already running unasked.
  if (finishing && asked) return finishing.catch(() => null).then(() => finishSignOut({ asked, force }));
  finishing ??= signOutPending
    .settle({ asked })
    .then((s) => {
      if (s.done) {
        retryAttempt = 0;
        if (s.endSessionUrl) {
          endSessionUrl = s.endSessionUrl;
          setTimeout(() => onSignOutFinished(), 0);
        }
      } else {
        lastUnfinishedAt = Date.now();
        if (s.outcome === 'unfinished') retrySignOutLater();
      }
      return s;
    })
    .finally(() => {
      finishing = null;
    });
  return finishing;
}

if (typeof window !== 'undefined')
  window.addEventListener?.('online', () => {
    // A page that is about to load afresh (src/lib/freshPage.ts) leaves it to the fresh page.
    if (isLeaving() || startOverPending()) return;
    retryAttempt = 0;
    void finishSignOut({ force: true });
  });

/**
 * Before a sign-in starts (the sign-in page's button, an invite's): finish a pending sign-out first.
 * `goTo`: the core's own sign-out is due, go there instead (it comes back to /login). `fresh`: the sign-out could not
 * be confirmed, so the sign-in asks the core for a fresh login (`fresh=1`) rather than be answered from a session
 * that should be over. Signing in is never held back: after one bounded attempt it goes ahead.
 */
export async function beforeSignIn(): Promise<{ goTo: string | null; fresh: boolean }> {
  if (!sameOriginApi()) return { goTo: null, fresh: false };
  const s = await finishSignOut({ asked: true }).catch((): Settled => ({ outcome: 'unfinished', done: false, endSessionUrl: null }));
  if (s.endSessionUrl) return { goTo: takeEndSessionUrl() ?? s.endSessionUrl, fresh: false };
  return { goTo: null, fresh: signInFollows() };
}

/**
 * A sign-in is about to start and nothing more is tried for a pending sign-out (it was tried a moment ago: by
 * beforeSignIn, or by the sign-out this sign-in follows at once). Returns whether the sign-in should ask the core for
 * a fresh login.
 */
export function signInFollows(): boolean {
  if (!sameOriginApi()) return false;
  const fresh = signOutPending.freshLoginOwed();
  const entry = signOutPending.pending();
  // Still pending for a session nobody can name: it can never be finished unasked, and it must not keep the new
  // sign-in out. (One for a named session stays: the server tells it apart from the new session.)
  if (entry && entry.ref === null) signOutPending.drop();
  // For a named session it stays, marked: the new session is told apart by its name (cookieUser).
  else if (entry) signOutPending.markSignIn();
  return fresh;
}

/**
 * Before a sign-in with a password (a token session, not the cookie): a pending sign-out of the cookie session is
 * tried once more, as the sign-in page's other button does. The core's own sign-out is not gone to from here; if it
 * was due, the next sign-in through the core asks for a fresh login instead.
 */
export async function beforePasswordSignIn(): Promise<void> {
  if (!sameOriginApi() || !signOutPending.pending()) return;
  const { goTo } = await beforeSignIn().catch(() => ({ goTo: null }));
  if (goTo) platform.kv.set(FRESH_LOGIN_KEY, '1');
}

/** The signed-in user of a cookie session, or null. Only tried on the API's own origin and without a stored refresh token. */
async function cookieUser(): Promise<AuthSession | null> {
  if (!sameOriginApi()) return null;
  // A sign-out is pending: finish it first. Until the server has answered, or when it ended the session just now,
  // this browser is signed out and the session is not even asked for.
  const out = await finishSignOut();
  // Still pending, but a sign-in was started meanwhile (beforeSignIn: the server kept refusing the sign-out, and
  // signing in must stay possible). The session is asked for its name only: another name than the one the sign-out
  // was meant for is the new sign-in and is used; the same name, no name or no answer is not.
  const kept = out.done ? null : signOutPending.pending();
  const notNamed = kept?.signIn && kept.ref ? kept.ref : null;
  if (out.outcome !== 'nothing' && out.outcome !== 'other' && !notNamed) {
    cookieSession = false;
    return null;
  }
  const res = await fetch(apiUrl('/me'), { credentials: 'same-origin' }).catch((e: unknown) => {
    if (notNamed) return null;
    throw e;
  });
  if (!res || res.status === 401 || res.status === 404) {
    cookieSession = false;
    if (res) signOutPending.rememberSession(null, false);
    return null;
  }
  if (!res.ok) {
    if (notNamed) return null;
    throw new ApiError(res.status, `Session check failed (${res.status})`);
  }
  const { sessionRef, ...user } = (await res.json()) as AuthSession['user'] & { sessionRef?: unknown };
  if (notNamed) {
    if (typeof sessionRef !== 'string' || !sessionRef || sessionRef === notNamed) {
      cookieSession = false;
      return null;
    }
    signOutPending.drop(); // a newer session: the sign-out is not for it
  } else if (signOutPending.pending()) {
    // Another tab signed out while this answer was on its way: it is not used.
    cookieSession = false;
    return null;
  }
  cookieSession = true;
  access = null;
  signOutPending.rememberSession(typeof sessionRef === 'string' && sessionRef ? sessionRef : null, true);
  return { user, accessToken: '', refreshToken: '', expiresIn: 300 } as AuthSession;
}

// ───────────── Moving a local web sign-in onto the web session (AUTH_MODE=oidc) ─────────────
// Browsers signed in before the cutover keep a local refresh token, which rotates forever, so they never got the web
// session cookie that the suite modules' BFFs verify (docs/combined-app/session-verify.md). The server marks their
// refreshes with `migrate: 'oidc'` (server/routes/auth.ts); this moves them over once, without losing work:
//   - only on the API's own origin (the native, Capacitor and Tauri apps keep their tokens; they never get the mark);
//   - at a safe moment: app start (nothing typed yet) or a suite module's 401 (the module can't work anyway), and only
//     once no write is in flight; page text lives in IndexedDB (y-indexeddb) and syncs after the round trip;
//   - silently where the core can (prompt=none; the server falls back to the normal core sign-in for the same page);
//   - with guards so a core that keeps refusing can't loop: app start tries at most every 10 minutes and gives up
//     for a day after 3 tries (the local sign-in keeps working); a module's 401 at most once a minute.
/** The server's mark on a local web sign-in in AUTH_MODE=oidc (server/routes/auth.ts OIDC_MIGRATE). */
export const OIDC_MIGRATE = 'oidc';
const MIGRATE_KEY = 'noteapp.oidcMigrate';
let migrationWanted = false;
/** This tab runs on a local sign-in the server wants moved onto a web session. */
export const migrationPending = () => migrationWanted && !cookieSession && sameOriginApi();

/** The web session took over: forget the local sign-in here and end it on the server (best effort). */
async function dropLocalSignIn(presented: string, latest: string) {
  if ((await tokenStore.get()) === presented) await tokenStore.set(null);
  access = null;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  migrationWanted = false;
  try {
    window.localStorage.removeItem(MIGRATE_KEY);
  } catch {
    /* ignore */
  }
  fetch(apiUrl('/auth/logout'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken: latest }) }).catch(() => {});
}

let writesInFlight = 0;
async function writesSettled(maxMs: number) {
  const until = Date.now() + maxMs;
  while (writesInFlight > 0 && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  return writesInFlight === 0;
}

/**
 * Start moving this tab onto a web session (see above). Resolves true when the page is navigating to the core sign-in,
 * false when nothing was done (not needed, guarded, or writes still pending).
 */
export async function migrateToWebSession(trigger: 'boot' | 'module'): Promise<boolean> {
  if (typeof window === 'undefined' || !migrationPending()) return false;
  if (!(await writesSettled(5_000))) return false;
  let tries: MigrateTries | null = null;
  try {
    tries = JSON.parse(window.localStorage.getItem(MIGRATE_KEY) ?? 'null') as MigrateTries | null;
  } catch {
    tries = null;
  }
  const { ok, next } = mayTryMigration(trigger, tries, Date.now());
  if (!ok) return false;
  try {
    window.localStorage.setItem(MIGRATE_KEY, JSON.stringify(next));
  } catch {
    return false; // no storage, no guard: don't risk a loop
  }
  const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.location.assign(apiUrl(`/auth/oidc/login?silent=1&return=${encodeURIComponent(here)}`));
  return true;
}

// CSRF (combined-app plan N7, server/identity/csrf.ts): the server gives a cookie session a token in a cookie our own
// scripts can read; every same-origin write sends it back in X-CSRF-Token. A write refused with code csrf_token (a
// session from before the token, or one whose token went missing) comes back with a fresh cookie and is retried once.
export const CSRF_TOKEN_CODE = 'csrf_token';
const UNSAFE = (m: string) => m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS';
function csrfToken(): string | null {
  if (typeof document === 'undefined') return null;
  for (const part of document.cookie.split(';')) {
    const i = part.indexOf('=');
    const name = part.slice(0, i).trim();
    if (name === '__Host-nv_csrf' || name === 'nv_csrf') return decodeURIComponent(part.slice(i + 1).trim()) || null;
  }
  return null;
}
/** Adds X-CSRF-Token to a same-origin cookie-session write. */
function withCsrf(headers: Headers, method: string): Headers {
  if (cookieSession && sameOriginApi() && UNSAFE(method)) {
    const t = csrfToken();
    if (t) headers.set('X-CSRF-Token', t);
  }
  return headers;
}

/** Forget the session locally and revoke it on the server (best effort). */
export async function endSession() {
  const refreshToken = await tokenStore.get();
  // A cookie session, or a page that never got to ask (it started offline on the web without a stored token: only a
  // cookie session can be behind it). The sign-out is written down first and stays until the server has answered
  // (src/lib/signOutPending.ts): a request that fails here is finished later, before the cookie is used again.
  if (sameOriginApi() && (cookieSession || (!refreshToken && detectPlatform() === 'web'))) {
    cookieSession = false;
    // Whatever asks for the session meanwhile (a request answered 401) waits for this attempt and sends no second one.
    const first = signOutPending.begin().then((s) => {
      if (!s.done) lastUnfinishedAt = Date.now();
      return s;
    });
    const mine = (finishing = first.finally(() => {
      if (finishing === mine) finishing = null;
    }));
    endSessionUrl = (await first).endSessionUrl;
  }
  access = null;
  fileKey = null;
  lockedFileKey = null;
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
  await tokenStore.set(null);
  if (refreshToken) {
    fetch(apiUrl('/auth/logout'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refreshToken }) }).catch(
      () => {},
    );
  }
}

/**
 * Exchange the stored refresh token for a new session. Resolves to the session
 * (including the user), or null if signed out / the refresh token is no longer
 * valid. Network errors reject, so callers can tell "offline" from "signed out".
 */
export function refreshSession(): Promise<AuthSession | null> {
  // Serialized across tabs/windows so two never spend the same refresh token.
  refreshing ??= platform.withLock('noteapp-auth-refresh', async () => {
    const refreshToken = await tokenStore.get();
    if (!refreshToken) return cookieUser();
    const res = await fetch(apiUrl('/auth/refresh'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refreshToken }),
    });
    if (res.status === 401) {
      // Another tab may have rotated it meanwhile; only clear if it's still ours.
      if ((await tokenStore.get()) === refreshToken) await tokenStore.set(null);
      access = null;
      return null;
    }
    if (!res.ok) throw new ApiError(res.status, `Refresh failed (${res.status})`);
    const s = (await res.json()) as AuthSession & { migrate?: string };
    if (s.migrate === OIDC_MIGRATE && sameOriginApi()) {
      // AUTH_MODE=oidc and this browser still runs on a pre-cutover local sign-in. If a web session exists already
      // (we just came back from the core), switch to it and drop the local token; otherwise migrateToWebSession()
      // does the core sign-in at a safe moment (bootstrap, a module's 401).
      migrationWanted = true;
      const c = await cookieUser().catch(() => null);
      if (c && c.user.id !== s.user.id) {
        // The core sign-in landed on another account: keep this one and don't try again in this tab.
        cookieSession = false;
        migrationWanted = false;
      } else if (c) {
        await dropLocalSignIn(refreshToken, s.refreshToken);
        return c;
      }
    }
    await startSession(s);
    return s;
  })
    .then((s) => {
      if (!s || !sessionUser || s.user.id === sessionUser) return s;
      // Someone else signed in in another tab: this one still shows the previous account, so start over as the new one.
      access = null;
      return leavePage();
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/**
 * After a socket was rejected with 4401: refresh the session. 'signed-out'
 * means the refresh token was definitively rejected (the app is told to sign
 * out); 'retry' means the server couldn't be reached and the caller should
 * back off and try again.
 */
export async function reauthorize(): Promise<'ok' | 'signed-out' | 'retry'> {
  try {
    if (await refreshSession()) return 'ok';
    notifyUnauthorized();
    return 'signed-out';
  } catch {
    return 'retry';
  }
}

/** Exponential backoff with jitter: ~1 s, 2 s, 4 s … capped at 30 s. */
export const backoffMs = (attempt: number) => Math.min(30_000, 1000 * 2 ** attempt) * (0.75 + Math.random() / 2);

/** A valid access token, refreshing first if it is about to expire. */
export async function freshAccessToken(): Promise<string | null> {
  if (access && access.expiresAt - Date.now() > 30_000) return access.token;
  try {
    return (await refreshSession())?.accessToken ?? null;
  } catch {
    return access?.token ?? null; // offline: try what we have
  }
}

// ───────────── Requests ─────────────
/** The server's code for "re-authorise at the core, then try again" (core-first membership writes). */
export const REAUTH_REQUIRED = 'reauth_required';

export class ApiError extends Error {
  /** Server request id (X-Request-Id), to match a report with the server log. */
  requestId?: string;
  /** Stable machine-readable code from the server, e.g. 'email_unverified'. */
  code?: string;
  /** Extra fields of the error answer (e.g. `url` with code manage_at_core). */
  details?: Record<string, unknown>;
  constructor(public status: number, message: string, requestId?: string | null, code?: string) {
    super(message);
    this.requestId = requestId ?? undefined;
    this.code = code;
  }
}

const RETRYABLE_STATUS = new Set([502, 503, 504]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * fetch with retries for safe requests (GET/HEAD): network errors and
 * 502/503/504 (a restarting server or proxy) are retried twice with backoff.
 * Writes are never retried, so they can't be applied twice.
 */
async function fetchWithRetry(url: string, init: RequestInit): Promise<Response> {
  const method = (init.method ?? 'GET').toUpperCase();
  const tries = method === 'GET' || method === 'HEAD' ? 3 : 1;
  for (let i = 0; ; i++) {
    try {
      const res = await fetch(url, init);
      if (i + 1 < tries && RETRYABLE_STATUS.has(res.status)) {
        await sleep(400 * 3 ** i);
        continue;
      }
      return res;
    } catch (e) {
      // Known offline: fail fast so the offline cache can answer.
      if (i + 1 >= tries || (typeof navigator !== 'undefined' && !navigator.onLine)) throw e;
      await sleep(400 * 3 ** i);
    }
  }
}

let onUnauthorized: () => void = () => {};
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}
/** Called when the session is gone for good (refresh token rejected). */
export const notifyUnauthorized = () => onUnauthorized();

let onEmailUnverified: () => void = () => {};
/** Called when the server answers 403 `email_unverified`: the app then shows its "check your email" screen. */
export function setEmailUnverifiedHandler(fn: () => void) {
  onEmailUnverified = fn;
}

/**
 * Membership and workspace writes (docs/design/core-org-authority.md): one Idempotency-Key per user action, so a
 * retry or a double click can't invite twice when the identity core is the authority. The server prefixes it.
 */
const IDEMPOTENT_WRITE = /^\/workspaces(\/import)?$|^\/workspaces\/[^/]+(\/(members|invites|transfer-ownership)(\/.*)?)?$/;
const newActionKey = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;

/** Where the app goes back to after a re-authorisation (and the note that tells the user to try again). */
export const REAUTH_NOTE_KEY = 'noteapp.reauth';
/** Set before a re-authorisation; the members panel says "try that again" once when it finds it. */
export const REAUTH_RESUME_KEY = 'noteapp.reauth.resume';

/**
 * 401 reauth_required (a web session from before core writes): one silent re-authorisation at the core (prompt=none;
 * the server falls back to the normal sign-in when needed), back to this page. Once per minute at most, so a core that
 * keeps refusing can't loop the page.
 */
function startReauth(): boolean {
  if (typeof window === 'undefined' || !cookieSession) return false;
  try {
    const prev = Number(window.sessionStorage.getItem(REAUTH_NOTE_KEY) ?? 0);
    if (Date.now() - prev < 60_000) return false;
    window.sessionStorage.setItem(REAUTH_NOTE_KEY, String(Date.now()));
    window.sessionStorage.setItem(REAUTH_RESUME_KEY, '1');
  } catch {
    /* no sessionStorage: still go */
  }
  const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  window.location.assign(apiUrl(`/auth/oidc/login?silent=1&return=${encodeURIComponent(here)}`));
  return true;
}

export async function api<T = unknown>(path: string, init: RequestInit & { json?: unknown } = {}, retry = true): Promise<T> {
  // /auth/* are the public sign-in endpoints (no token), except asking for a new confirmation email, which needs one.
  // Account deletion (/auth/account…) is signed in too, and its 401 means "wrong password", not "session over".
  const signedIn = path === '/auth/resend-verification' || path.startsWith('/auth/account');
  const isAuth = path.startsWith('/auth/') && !signedIn;
  const method = (init.method ?? 'GET').toUpperCase();
  // Same-origin only: core-first writes need the web (cookie) session anyway, and from another origin (the native shells)
  // a custom header means a CORS preflight that an older server would refuse.
  if (sameOriginApi() && method !== 'GET' && method !== 'HEAD' && IDEMPOTENT_WRITE.test(path.split('?')[0]) && !new Headers(init.headers).has('Idempotency-Key')) {
    // Set on init itself, so the retry below (after a refresh) sends the same key.
    const h = new Headers(init.headers);
    h.set('Idempotency-Key', newActionKey());
    init = { ...init, headers: h };
  }
  const headers = withCsrf(new Headers(init.headers), method);
  const token = isAuth ? null : await freshAccessToken();
  if (token) headers.set('Authorization', `Bearer ${token}`);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(init.json);
  }
  const write = UNSAFE(method);
  if (write) writesInFlight++;
  let res: Response;
  try {
    // A sign-out is pending: the cookie of the session that should be over is not sent with anything.
    res = await fetchWithRetry(apiUrl(path), { ...init, headers, body, ...(signOutUnfinished() ? { credentials: 'omit' as const } : {}) });
  } finally {
    if (write) writesInFlight--;
  }
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (res.status === 401 && data?.code === REAUTH_REQUIRED) {
    // The session is fine; the core wants a new permission for this change. Re-authorise and come back.
    if (startReauth()) throw new ApiError(401, 'Signing you in again to make this change…', data?.requestId, REAUTH_REQUIRED);
    throw new ApiError(401, data?.error ?? 'Sign in again to make this change.', data?.requestId ?? res.headers.get('x-request-id'), REAUTH_REQUIRED);
  }
  // The server just set a fresh CSRF cookie with this refusal: send the write again, once.
  if (res.status === 403 && data?.code === CSRF_TOKEN_CODE && retry && cookieSession) return api<T>(path, init, false);
  if (res.status === 401 && !isAuth && !path.startsWith('/auth/account')) {
    // A refresh that couldn't be answered (offline, 5xx) throws from here: only a refused one means signed out.
    if (retry && (await refreshSession())) return api<T>(path, init, false);
    onUnauthorized();
  }
  if (!res.ok) {
    if (res.status === 403 && data?.code === EMAIL_UNVERIFIED) onEmailUnverified();
    const err = new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data?.requestId ?? res.headers.get('x-request-id'), data?.code);
    if (data && typeof data === 'object') err.details = data as Record<string, unknown>;
    throw err;
  }
  return data as T;
}

/** Authenticated binary download: the body plus the server's suggested file name. */
export async function download(path: string): Promise<{ blob: Blob; filename: string | null }> {
  const send = async () =>
    fetchWithRetry(apiUrl(path), { headers: { Authorization: `Bearer ${(await freshAccessToken()) ?? ''}` } });
  let res = await send();
  if (res.status === 401 && (await refreshSession().catch(() => null))) res = await send();
  if (!res.ok) {
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    throw new ApiError(res.status, data?.error ?? `Download failed (${res.status})`, data?.requestId ?? res.headers.get('x-request-id'));
  }
  const cd = res.headers.get('content-disposition') ?? '';
  const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
  const plain = /filename="([^"]+)"/i.exec(cd);
  return { blob: await res.blob(), filename: star ? decodeURIComponent(star[1]) : (plain?.[1] ?? null) };
}

export const get = <T,>(p: string) => api<T>(p);
export const post = <T,>(p: string, json?: unknown) => api<T>(p, { method: 'POST', json: json ?? {} });
export const patch = <T,>(p: string, json: unknown) => api<T>(p, { method: 'PATCH', json });
export const del = <T,>(p: string) => api<T>(p, { method: 'DELETE' });
export const put = <T,>(p: string, json: unknown) => api<T>(p, { method: 'PUT', json });

export async function upload(file: File): Promise<{ url: string; name: string; size: number }> {
  return api('/uploads', {
    method: 'POST',
    body: file,
    headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(file.name) },
  });
}

// ───────────── Unified workspaces (docs/design/unified-workspaces-server-notes.md, phase 2) ─────────────
// Typed calls for the account-wide API. Only use them when the server has the "unified" feature
// (src/store/unified.ts: detectUnified / useUnified); older servers 404 on most of these.

/** `?workspace=a,b` (none: every workspace the user is in). */
const wsQuery = (ids?: readonly string[] | null) => (ids?.length ? `workspace=${ids.map(encodeURIComponent).join(',')}` : '');
const qs = (...parts: string[]) => {
  const q = parts.filter(Boolean).join('&');
  return q ? `?${q}` : '';
};

export const unifiedApi = {
  /** GET /api/health: `features` includes 'unified' on servers with the account-wide calls. */
  health: () => get<Health>('/health'),

  /** GET /tree: every notebook the user can see, grouped by workspace, plus their sections and pages. */
  tree: () => get<UnifiedTree>('/tree'),

  /** GET /tasks: open tasks (+ done in the last 30 days) across workspaces. */
  tasks: (workspaceIds?: readonly string[] | null) => get<Task[]>(`/tasks${qs(wsQuery(workspaceIds))}`),

  /** GET /tasks/completed: done tasks across workspaces, newest first; `before` = a completedAt cursor. */
  completedTasks: (o: { workspaceIds?: readonly string[] | null; before?: string | null; limit?: number } = {}) =>
    get<Task[]>(
      `/tasks/completed${qs(wsQuery(o.workspaceIds), o.before ? `before=${encodeURIComponent(o.before)}` : '', o.limit ? `limit=${o.limit}` : '')}`,
    ),

  /** GET /search across workspaces (page hits carry workspaceId). */
  search: (q: string, o: { workspaceIds?: readonly string[] | null; limit?: number } = {}) =>
    get<SearchResult>(`/search${qs(`q=${encodeURIComponent(q)}`, wsQuery(o.workspaceIds), o.limit ? `limit=${o.limit}` : '')}`),

  /** PATCH /me {defaultWorkspaceId}: where new notebooks and standalone tasks land by default. */
  setDefaultWorkspace: (workspaceId: string) => patch<User>('/me', { defaultWorkspaceId: workspaceId }),

  // ── Notebooks and their grants (Manage only; no access is a 404, access without Manage a 403 not_manager) ──

  /**
   * POST /workspaces/:id/notebooks. New UIs always send visibility (decision 1: 'private', then share);
   * omitting it means shared (old clients).
   */
  createNotebook: (workspaceId: string, body: { name: string; color?: string; visibility: Visibility }) =>
    post<{ id: string; sectionId: string }>(`/workspaces/${workspaceId}/notebooks`, body),
  grants: (notebookId: string) => get<NotebookGrants>(`/notebooks/${notebookId}/grants`),
  /** Replace every grant (400 last_manager / has_locked_page are shown as messages). */
  putGrants: (notebookId: string, grants: NotebookGrant[]) =>
    api<NotebookGrants>(`/notebooks/${notebookId}/grants`, {
      method: 'PUT',
      json: { grants: grants.map(({ principalKind, principalId, role }) => ({ principalKind, principalId, role })) },
    }),
  /** Add or change one grant. */
  addGrant: (notebookId: string, g: { principalKind: GrantPrincipalKind; principalId: string; role: GrantRole }) =>
    post<NotebookGrants>(`/notebooks/${notebookId}/grants`, g),
  removeGrant: (notebookId: string, kind: GrantPrincipalKind, principalId: string) =>
    del<NotebookGrants>(`/notebooks/${notebookId}/grants/${kind}/${encodeURIComponent(principalId)}`),
  /** Owners/admins: Manage on a notebook nobody can manage any more (409 has_manager otherwise). */
  takeOver: (notebookId: string) => post<NotebookGrants>(`/notebooks/${notebookId}/take-over`),
  /** Owners/admins: every notebook of the workspace with owner and grants, no content. */
  adminNotebooks: (workspaceId: string) => get<{ notebooks: AdminNotebook[] }>(`/workspaces/${workspaceId}/notebooks/all`),

  // ── Members and invites ──

  /** Add or invite someone, optionally into Teams and with notebooks (only ones the inviter manages). */
  invite: (workspaceId: string, body: WorkspaceInviteInput) => post<WorkspaceInviteResult>(`/workspaces/${workspaceId}/members`, body),

  // ── Teams (the name stays "Teams", decision 4) ──

  teams: (workspaceId: string) => get<Team[]>(`/workspaces/${workspaceId}/teams`),
  createTeam: (workspaceId: string, body: { name: string; parentId?: string | null; color?: string; memberIds?: string[] }) =>
    post<Team>(`/workspaces/${workspaceId}/teams`, body),
  updateTeam: (teamId: string, body: { name?: string; parentId?: string | null; color?: string; position?: number }) =>
    patch<Team>(`/teams/${teamId}`, body),
  deleteTeam: (teamId: string) => del<unknown>(`/teams/${teamId}`),
  setTeamMembers: (teamId: string, userIds: string[]) => api<unknown>(`/teams/${teamId}/members`, { method: 'PUT', json: { userIds } }),

  // ── Tasks ──

  /**
   * POST /workspaces/:id/tasks with an explicit audience. New UIs always send one (decision 2: 'private' by
   * default; 'team' needs teamId); the server treats a missing audience as 'workspace' (old clients).
   */
  createTask: (workspaceId: string, input: TaskPatch & { title: string; id?: string; audience: TaskAudience }) =>
    post<Task>(`/workspaces/${workspaceId}/tasks`, input),
};
