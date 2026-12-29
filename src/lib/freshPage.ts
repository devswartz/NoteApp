// One loaded page serves one session. When the session ends or the account changes, the page is loaded afresh, so
// nothing of the previous session (a module, a socket, anything held in memory) is still there for the next one.
import { detectPlatform } from '../platform/index.ts';

const NOTICE_KEY = 'noteapp.notice';
let leaving = false;
let pending = false;

// A page that must go is not held back by a "leave this page?" question: this listener is added before any module
// loads, so it runs first and keeps theirs from asking. The question would leave a page that has no session.
if (typeof window !== 'undefined')
  window.addEventListener?.(
    'beforeunload',
    (e) => {
      if (leaving) e.stopImmediatePropagation();
    },
    true,
  );

/** Leave this page now, without a "leave this page?" question. Never resolves: the page is going. */
export function leavePage(go: () => void = () => window.location.reload()): Promise<never> {
  leaving = true;
  document.documentElement.classList.add('leaving'); // nothing to click in a page that is going
  go();
  return new Promise<never>(() => {});
}

/** Would the browser ask before leaving this page now (a module holds changes it has not stored yet)? */
export function leaveWouldAsk(): boolean {
  if (typeof window === 'undefined' || typeof Event === 'undefined') return false;
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
}

/**
 * The session of this page has ended: load the page afresh, once the caller has finished (it may still go to /login).
 * Without a network the reload waits until it is back, since an offline reload may not come back at all.
 * The web app only: the desktop and mobile shells load no modules.
 */
export function startOver(): void {
  if (pending || typeof window === 'undefined' || detectPlatform() !== 'web') return;
  pending = true;
  if (navigator.onLine === false) window.addEventListener('online', () => void leavePage(), { once: true });
  else {
    document.documentElement.classList.add('leaving');
    setTimeout(() => void leavePage(), 0);
  }
}

/** A reload is due (startOver): nobody signs in on this page before it. */
export const startOverPending = () => pending;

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
