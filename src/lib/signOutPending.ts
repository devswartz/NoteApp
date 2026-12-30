// A confirmed sign-out that the server has not heard of yet.
//
// The web session is an HttpOnly cookie: only the server can end it. A sign-out that cannot reach the server (no
// network, a timeout, an error answer) therefore leaves the session alive, and the next page load would simply be signed
// in again. So the sign-out is written down on the device before the request goes out, and removed only when the
// server has answered for certain. While it is written down, nothing uses the cookie: the app stays signed out and the
// sign-out is sent again (src/api.ts: the gate in cookieUser, credentials left out of requests, the retry).
//
// What is stored (localStorage, SIGN_OUT_PENDING_KEY): `{ v, id, ref }`.
//   id   random, only to tell one entry from the next.
//   ref  the server's name for the session the sign-out was meant for (GET /api/me `sessionRef`, kept in
//        WEB_SESSION_KEY so a page that started offline knows it too). No secret, no personal data: it opens nothing.
//        The server ends a session only when its ref is this one (POST /api/auth/oidc/logout `for`), so a sign-out
//        that arrives late can never end a newer session: someone signed in again, another person, another tab.
//        null when it is not known. Then nobody can tell whether the cookie is still that session: the app stays
//        signed out and sends nothing by itself; pressing Sign in ends whatever session the browser holds, then signs in.
// Storage that is blocked: the entry lives in memory for this page (the app stays signed out until it is reloaded).
//
// Plain functions with everything from outside passed in, so the node tests run them (tests/sign-out-pending.test.ts).

export const SIGN_OUT_PENDING_KEY = 'noteapp.signOutPending';
/** The ref of the web session this browser is signed in on (written at each session check, removed at sign-out). */
export const WEB_SESSION_KEY = 'noteapp.webSession';
/** A late sign-out finished without the core's own sign-out: the next sign-in asks the core for a fresh login. */
export const FRESH_LOGIN_KEY = 'noteapp.freshLogin';
/** The server's refusal that comes with a new CSRF cookie: send once more (src/api.ts). */
const CSRF_TOKEN_CODE = 'csrf_token';

export interface PendingSignOut {
  v: 1;
  id: string;
  ref: string | null;
  /** A sign-in was started while this was pending (see `markSignIn`). */
  signIn?: true;
}

/** The server's answer to the sign-out request, as far as it matters here. */
export interface LogoutAnswer {
  status: number;
  /** Error code of a refusal (`csrf_token`: a new CSRF cookie came with it). */
  code?: string;
  /** 'ended' | 'none' (no live session) | 'other' (the browser holds another session: nothing was ended). */
  session?: string;
  endSessionUrl?: string | null;
}

export interface SignOutDeps {
  /** Device storage that never throws (platform.kv). */
  kv: { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void };
  /**
   * Send the sign-out for session `ref` (null: for whatever session the browser holds), with the CSRF token the
   * browser has at that moment. Null when no answer came (no network, timed out).
   */
  send(ref: string | null): Promise<LogoutAnswer | null>;
  /** One attempt at a time across tabs. */
  lock<T>(fn: () => Promise<T>): Promise<T>;
  newId(): string;
}

export type Outcome =
  /** Nothing was pending. */
  | 'nothing'
  /** The server ended the session now. */
  | 'ended'
  /** The server has no live session for this browser (it ended earlier, or never was). */
  | 'none'
  /** The browser holds a newer session: it stays, and the entry is dropped. */
  | 'other'
  /** No certain answer: still pending. */
  | 'unfinished'
  /** Pending for a session nobody can name: nothing is sent unasked. */
  | 'unknown';

export interface Settled {
  outcome: Outcome;
  /** Nothing is pending any more. */
  done: boolean;
  /** Where the core's own session ends (RP-initiated logout), when the server gave it. */
  endSessionUrl: string | null;
}

const result = (outcome: Outcome, endSessionUrl: string | null = null): Settled => ({
  outcome,
  done: outcome !== 'unfinished' && outcome !== 'unknown',
  endSessionUrl,
});

function parse(raw: string | null): PendingSignOut | null {
  if (!raw) return null;
  try {
    const e = JSON.parse(raw) as Partial<PendingSignOut> | null;
    if (!e || typeof e !== 'object' || typeof e.id !== 'string' || !e.id) return { v: 1, id: 'unreadable', ref: null };
    return { v: 1, id: e.id, ref: typeof e.ref === 'string' && e.ref ? e.ref : null, ...(e.signIn === true ? { signIn: true as const } : {}) };
  } catch {
    // Something is written there that we can't read: still a sign-out, for a session we can't name.
    return { v: 1, id: 'unreadable', ref: null };
  }
}

export function createSignOutPending(deps: SignOutDeps) {
  /** The entry when storage would not keep it. */
  let memory: PendingSignOut | null = null;
  let memoryRef: string | null = null;

  const pending = (): PendingSignOut | null => parse(deps.kv.get(SIGN_OUT_PENDING_KEY)) ?? memory;

  function write(entry: PendingSignOut) {
    const raw = JSON.stringify(entry);
    deps.kv.set(SIGN_OUT_PENDING_KEY, raw);
    memory = deps.kv.get(SIGN_OUT_PENDING_KEY) === raw ? null : entry;
  }

  /** Remove `entry`, unless another tab has written a newer one meanwhile. */
  function clear(entry: PendingSignOut) {
    if (memory?.id === entry.id) memory = null;
    if (parse(deps.kv.get(SIGN_OUT_PENDING_KEY))?.id === entry.id) deps.kv.remove(SIGN_OUT_PENDING_KEY);
  }

  async function attempt(entry: PendingSignOut, late: boolean): Promise<Settled> {
    const send = () => deps.send(entry.ref).catch(() => null);
    let a = await send();
    // Refused for the CSRF token only: the answer brought a new cookie for the session the browser holds. Sending
    // again is safe, because the server still ends that session only if it is the one named by `ref`.
    if (a?.status === 403 && a.code === CSRF_TOKEN_CODE) a = await send();
    if (!a) return result('unfinished');
    // This server has no web sessions at all (AUTH_MODE=local): nothing to end.
    const none = a.status === 404;
    if (!none && (a.status < 200 || a.status > 299)) return result('unfinished');
    clear(entry);
    if (!none && a.session === 'other') return result('other');
    const url = !none && typeof a.endSessionUrl === 'string' && a.endSessionUrl ? a.endSessionUrl : null;
    // Finished late and the core's own sign-out can't follow: the next sign-in must not be answered from the core's
    // session without asking.
    if (late && !url) deps.kv.set(FRESH_LOGIN_KEY, '1');
    return result(none || a.session === 'none' ? 'none' : 'ended', url);
  }

  return {
    pending,

    /** The session this browser is signed in on, as the server names it (null: not known). */
    session: (): string | null => memoryRef ?? deps.kv.get(WEB_SESSION_KEY),

    /** A session check answered: signed in on `ref` (null: the server names none, or signed out). */
    rememberSession(ref: string | null, signedIn: boolean) {
      memoryRef = ref;
      if (ref) deps.kv.set(WEB_SESSION_KEY, ref);
      else deps.kv.remove(WEB_SESSION_KEY);
      if (signedIn) deps.kv.remove(FRESH_LOGIN_KEY);
    },

    /**
     * The user confirmed signing out of session `ref`: write it down, then tell the server. This first request is sent
     * also when the session can't be named: it is the sign-out of the page the user is on.
     */
    async begin(ref: string | null): Promise<Settled> {
      const entry: PendingSignOut = { v: 1, id: deps.newId(), ref };
      write(entry);
      memoryRef = null;
      deps.kv.remove(WEB_SESSION_KEY);
      return deps.lock(() => attempt(entry, false));
    },

    /**
     * Finish what is pending, if anything. `asked`: the user pressed Sign in, so a sign-out for a session nobody can
     * name is sent too (it ends whatever session the browser holds, just before a new one starts).
     */
    settle({ asked = false }: { asked?: boolean } = {}): Promise<Settled> {
      if (!pending()) return Promise.resolve(result('nothing'));
      return deps.lock(async () => {
        const entry = pending(); // another tab may have finished it while this one waited
        if (!entry) return result('nothing');
        if (entry.ref === null && !asked) return result('unknown');
        return attempt(entry, true);
      });
    },

    /**
     * A sign-in is starting although the sign-out for a named session could not be finished (the server keeps
     * answering with errors). The entry stays, marked: when the browser then holds a session with another name, that
     * is the new sign-in, and it is used (src/api.ts cookieUser). The old session's name never is.
     */
    markSignIn() {
      const entry = pending();
      if (entry && entry.ref && !entry.signIn) write({ ...entry, signIn: true });
    },

    /** Give up on the entry (a sign-in is starting and the sign-out could not be finished or named). */
    drop() {
      const entry = pending();
      if (!entry) return;
      clear(entry);
      deps.kv.set(FRESH_LOGIN_KEY, '1');
    },

    /** The next sign-in should ask the core for a fresh login. */
    freshLoginOwed: (): boolean => !!pending() || deps.kv.get(FRESH_LOGIN_KEY) === '1',
  };
}

export type SignOutPending = ReturnType<typeof createSignOutPending>;
