// One loaded page serves one session. When the session ends or the account changes, the page is loaded afresh, so
// nothing of the previous session (a module, a socket, anything held in memory) is still there for the next one.
import { detectPlatform } from '../platform/index.ts';

const NOTICE_KEY = 'noteapp.notice';
const RELOADED_KEY = 'noteapp.reloadedAt';
/** A reload nobody asked for (the server ended the session) happens once in this time at most. */
export const AUTO_RELOAD_EVERY_MS = 60_000;

let leaving = false;
let pending = false;
let owed = false;

if (typeof window !== 'undefined') {
  // A page that must go is not held back by a "leave this page?" question: this listener is added before any module
  // loads, so it runs first and keeps theirs from asking. The question would leave a page that has no session.
  window.addEventListener?.(
    'beforeunload',
    (e) => {
      if (leaving) e.stopImmediatePropagation();
    },
    true,
  );
  // Back to a page that had left (the browser kept it as it was, hidden and without a session): load it afresh.
  window.addEventListener?.('pageshow', (e) => {
    if (leaving && (e as PageTransitionEvent).persisted) window.location.reload();
  });
}

/** How long a page that is going waits for `beforeLeaving` at most; then it goes anyway. */
export const CLOSE_DOWN_MAX_MS = 4_000;
let closeDown: (() => Promise<unknown> | null) | null = null;
/**
 * What is ended before this page goes (the suite modules: src/modules/lifecycle.ts). `fn` returns null when there is
 * nothing to wait for. Whatever it does (throws, rejects, never settles), the page goes after CLOSE_DOWN_MAX_MS.
 */
export function beforeLeaving(fn: () => Promise<unknown> | null): void {
  closeDown = fn;
}

/** This page is going: nothing asks any more. */
export const isLeaving = () => leaving;

/** Leave this page now, without a "leave this page?" question. Never resolves: the page is going. */
export function leavePage(go: () => void = () => window.location.reload()): Promise<never> {
  leaving = true;
  document.documentElement.classList.add('leaving'); // nothing to click in a page that is going
  let wait: Promise<unknown> | null = null;
  try {
    wait = closeDown?.() ?? null;
  } catch {
    wait = null;
  }
  if (!wait) go();
  else {
    let gone = false;
    const leave = () => {
      if (gone) return;
      gone = true;
      go();
    };
    setTimeout(leave, CLOSE_DOWN_MAX_MS);
    void Promise.resolve(wait).then(leave, leave);
  }
  return new Promise<never>(() => {});
}

/**
 * Hand the page to something that should replace it (`apply`: the waiting new version), and load it again after `ms`
 * whatever `apply` did. The timer is set first, so an `apply` that throws cannot leave a page that never goes.
 */
export function handOver(apply: () => void, ms: number): void {
  setTimeout(() => window.location.reload(), ms);
  try {
    apply();
  } catch {
    // the reload above still comes
  }
}

/**
 * Would the browser ask before leaving this page now (a module holds changes it has not stored yet)?
 * Asks the page's own `beforeunload` listeners, the only thing every module has. They say "ask" the ways a browser
 * accepts: preventDefault(), a `returnValue` (a text, or the empty string that cancels), or a text returned from
 * `window.onbeforeunload`.
 */
export function leaveWouldAsk(): boolean {
  if (typeof window === 'undefined' || typeof Event === 'undefined') return false;
  let said = false;
  let e: Event | null = null;
  try {
    // The browser's own kind of event: `returnValue` takes a text, and a text returned from `onbeforeunload` counts.
    e = document.createEvent('BeforeUnloadEvent');
    e.initEvent('beforeunload', false, true);
  } catch {
    e = null;
  }
  if (!e) {
    // No such event here: a plain one, whose `returnValue` we watch ourselves.
    const plain = new Event('beforeunload', { cancelable: true });
    Object.defineProperty(plain, 'returnValue', {
      configurable: true,
      get: () => !plain.defaultPrevented,
      set: (v: unknown) => {
        if (v === false || v === '') plain.preventDefault();
        else if (typeof v === 'string') said = true;
      },
    });
    e = plain;
  }
  window.dispatchEvent(e);
  const text = (e as Event & { returnValue?: unknown }).returnValue;
  return said || e.defaultPrevented || (typeof text === 'string' && text !== '');
}

/** One automatic reload per AUTO_RELOAD_EVERY_MS; none when that can't be remembered (storage is blocked). */
function mayReloadUnasked(): boolean {
  try {
    const now = Date.now();
    const prev = Number(sessionStorage.getItem(RELOADED_KEY) ?? 0);
    if (prev && Math.abs(now - prev) < AUTO_RELOAD_EVERY_MS) return false;
    sessionStorage.setItem(RELOADED_KEY, String(now));
    return sessionStorage.getItem(RELOADED_KEY) === String(now);
  } catch {
    return false;
  }
}

/**
 * The session of this page has ended: load the page afresh, once the caller has finished (it may still go to /login).
 * Without a network the reload waits until it is back, since an offline reload may not come back at all.
 * `unasked`: nobody asked for this (the server ended the session), so a server that keeps doing it must not reload the
 * page for ever: after one such reload the next ones are put off until someone signs in (reloadOwed). False then.
 * The web app only: the desktop and mobile shells load no modules.
 */
export function startOver({ unasked = false }: { unasked?: boolean } = {}): boolean {
  if (typeof window === 'undefined' || detectPlatform() !== 'web') return false;
  if (pending) return true;
  if (unasked && !mayReloadUnasked()) {
    owed = true;
    return false;
  }
  pending = true;
  if (navigator.onLine === false) window.addEventListener('online', () => void leavePage(), { once: true });
  else {
    document.documentElement.classList.add('leaving');
    setTimeout(() => void leavePage(), 0);
  }
  return true;
}

/** A reload is on its way (startOver): nobody signs in on this page before it. */
export const startOverPending = () => pending;

/** That reload waits for the network to come back. */
export const startOverWaitsForNetwork = () => pending && !leaving && typeof navigator !== 'undefined' && navigator.onLine === false;

/** A session ended on this page and its reload was put off: the next sign-in loads the page afresh before it is used. */
export const reloadOwed = () => owed;

/** Say `message` to the user: now, or on the fresh page when this one is about to go. */
export function sayAfterReload(message: string, now: (message: string) => void): void {
  if (!pending && !leaving) return now(message);
  try {
    sessionStorage.setItem(NOTICE_KEY, message);
  } catch {
    now(message);
  }
}

/** The message left by sayAfterReload for this page, once. */
export function takeNotice(): string | null {
  try {
    const m = sessionStorage.getItem(NOTICE_KEY);
    if (m) sessionStorage.removeItem(NOTICE_KEY);
    return m;
  } catch {
    return null;
  }
}
