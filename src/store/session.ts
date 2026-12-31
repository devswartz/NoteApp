// Signing in and out.
import { taskHistory } from './taskHistory.ts';
import {
  beforePasswordSignIn,
  endSession,
  get,
  migrateToWebSession,
  migrationPending,
  post,
  refreshSession,
  setSessionUser,
  setSignOutFinishedHandler,
  signInFollows,
  startSession,
  takeEndSessionUrl,
  webSessionRef,
} from '../api.ts';
import { SIGN_OUT_PENDING_KEY } from '../lib/signOutPending.ts';
import { emptyTree, set, useStore } from './state.ts';
import { clearLocalUserData, isNetworkError, offlineCache } from '../lib/offlineCache.ts';
import { LAST_USER_KEY } from './cache.ts';
import { dismissToast, errorToast, toast } from './toasts.ts';
import { loadWorkspaces } from './workspace.ts';
import { connectEvents, disconnectEvents } from './events.ts';
import { detectUnified, resetUnified } from './unified.ts';
import { resetAccessRequests } from './accessRequests.ts';
import type { AuthSession, User, Workspace } from '../../shared/types.ts';
import { detectPlatform, platform } from '../platform/index.ts';
import { t } from '../i18n/index.ts';
import { confirmDialog } from '../components/shell/dialogs.tsx';
import { uncachedCount, unsyncedOf } from '../lib/unsynced.ts';
import { stopSyncingUnsynced, syncUnsynced } from '../lib/unsyncedSync.ts';
import { leavePage, reloadOwed, startOver, startOverPending, startOverWaitsForNetwork, takeNotice } from '../lib/freshPage.ts';
import { endModules, workToLose } from '../modules/lifecycle.ts';

/** The account signed in on this device, for the other tabs (see the `storage` listener below). */
const SIGNED_IN_KEY = 'noteapp.signedInUser';
/** The session ended without a sign-out: the data is still here, but only signing in again opens it, also offline. */
const SESSION_LOST_KEY = 'noteapp.sessionLost';
/** How long a sign-out waits for unsent edits to reach the server before asking. */
const SIGN_OUT_SYNC_MS = 8_000;

/** This tab now shows `user`'s data. */
function adopt(user: User) {
  setSessionUser(user.id);
  platform.kv.remove(SESSION_LOST_KEY);
  platform.kv.set(SIGNED_IN_KEY, user.id);
  if (lostToast !== undefined) dismissToast(lostToast);
}

/** Someone else's cached notes and files must not be there for `user`; edits they haven't sent are kept for them. */
async function dropOthersData(user: User): Promise<boolean> {
  const last = await offlineCache.get<User>(LAST_USER_KEY);
  if (!last || last.id === user.id) return false;
  await clearLocalUserData();
  platform.kv.remove('noteapp.lastWs');
  return true;
}

/** Is a sign-out another tab wrote down (src/lib/signOutPending.ts) for the session this tab is on? Unnamed counts. */
function signOutIsOurs(raw: string | null): boolean {
  if (!raw) return false;
  try {
    const ref = (JSON.parse(raw) as { ref?: unknown } | null)?.ref;
    const mine = webSessionRef();
    return typeof ref !== 'string' || !ref || !mine || ref === mine;
  } catch {
    return true;
  }
}

/**
 * Another tab ended this session or signed in as someone else. This tab starts over (src/lib/freshPage.ts). Without a
 * network the reload may not come back, so the tab is signed out as it stands, at once: sockets closed, modules
 * unmounted and disposed, the sign-in screen shown; the reload follows when the network returns.
 */
function endedElsewhere() {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    disconnectEvents();
    stopSyncingUnsynced();
    forgetSession();
    void endModules();
    startOver();
  } else void leavePage();
}

// Another tab signed out or signed in as someone else: this tab would go on with the previous account's pages, and on
// the new session once there is one. A sign-out is seen as soon as the other tab has written it down, before its
// request to the server, so this tab stops also when that request cannot be sent.
if (typeof window !== 'undefined')
  window.addEventListener?.('storage', (e) => {
    const me = useStore.getState().user?.id;
    if (!me) return;
    if (e.key === SIGNED_IN_KEY && e.newValue !== me) endedElsewhere();
    else if (e.key === SIGN_OUT_PENDING_KEY && e.newValue && signOutIsOurs(e.newValue)) endedElsewhere();
  });

// A sign-out that was pending is finished (src/api.ts finishSignOut) and the core's own sign-out is due: go there,
// as a sign-out does (it comes back to /login). The entry is gone by now, so this happens once.
setSignOutFinishedHandler(() => {
  if (useStore.getState().user) return void takeEndSessionUrl(); // signed in otherwise meanwhile: that stays
  const to = takeEndSessionUrl();
  if (to && typeof window !== 'undefined') void leavePage(() => window.location.assign(to));
});

/**
 * Restore a session from the stored refresh token. If the server can't be
 * reached, open in offline mode with the last cached user and data; the
 * events socket keeps retrying and the session refreshes once back online.
 */
export async function bootstrap(): Promise<boolean> {
  let user: User | null = null;
  const notice = takeNotice(); // left by the page this one replaced (e.g. "your account was deleted")
  if (notice) toast(notice);
  try {
    const s = await refreshSession();
    if (!s) {
      // Never signed in here, or the server rejected the session. That is not a sign-out: this device's copy stays, for
      // the same account to sign in again (a different one drops it, dropOthersData).
      if (await offlineCache.get<User>(LAST_USER_KEY)) lostNotice();
      return false;
    }
    // AUTH_MODE=oidc and still on a local sign-in from before the cutover: move onto the web session now, while
    // nothing has been typed yet (src/api.ts migrateToWebSession). The page is leaving; give it time before going on.
    if (migrationPending() && (await migrateToWebSession('boot'))) await new Promise((r) => setTimeout(r, 15_000));
    user = s.user;
    await dropOthersData(user);
    adopt(user);
    void offlineCache.set(LAST_USER_KEY, user);
  } catch (e) {
    if (!isNetworkError(e)) {
      // The server answered with an error (e.g. 5xx): say so rather than pretending to be offline.
      errorToast(e);
      return false;
    }
    user = platform.kv.get(SESSION_LOST_KEY) ? null : await offlineCache.get<User>(LAST_USER_KEY);
    if (!user) return false;
    setSessionUser(user.id);
    set({ online: false });
  }
  set({ user });
  if (user.emailVerified === false) return true; // only the "check your email" screen until confirmed
  try {
    await loadWorkspaces();
  } catch {
    /* no cached workspaces yet: the app shows its empty state until online */
  }
  connectEvents();
  void detectUnified(); // account-wide calls available? (src/store/unified.ts)
  return true;
}

/** The server said this account's email isn't confirmed (403 email_unverified): show the "check your email" screen. */
export function markEmailUnverified() {
  const user = useStore.getState().user;
  if (!user || user.emailVerified === false) return;
  disconnectEvents();
  set({ user: { ...user, emailVerified: false } });
}

/**
 * Ask the server whether the signed-in user has confirmed their email (e.g. in another tab or on another
 * device). If so, load the app. Returns whether the email is now confirmed.
 */
export async function recheckEmailVerified(): Promise<boolean> {
  const me = await get<User>('/me');
  if (!me.emailVerified) return false;
  // Joining workspaces from pending invites happened when the email was confirmed: load them before showing the app.
  const workspaces = await get<Workspace[]>('/workspaces');
  void offlineCache.set(LAST_USER_KEY, me);
  set({ user: me, workspaces });
  connectEvents();
  return true;
}

export async function signIn(mode: 'login' | 'register', body: Record<string, unknown>) {
  // A session ended on this page and its reload is still due: nobody signs in before it. While it waits for the
  // network, signing in can't work either: say so and keep waiting (an offline reload may not come back).
  if (startOverWaitsForNetwork()) throw new Error(t('signIn.offline'));
  if (startOverPending()) await leavePage();
  // A sign-out of a web session that has not reached the server is tried again first (src/api.ts).
  await beforePasswordSignIn();
  const s = await post<AuthSession>(`/auth/${mode}`, body);
  // A different person signing in on this device must not inherit the previous
  // user's cached notes and files (they survive if that session ended without a
  // sign-out, e.g. the server was down at startup or refused the session).
  const other = await dropOthersData(s.user);
  await startSession(s);
  adopt(s.user);
  await offlineCache.set(LAST_USER_KEY, s.user);
  // A session ended on this page without a reload (sessionLost): the new one starts on a fresh page, which picks it
  // up as any page load does.
  if (reloadOwed()) await leavePage();
  // Load workspaces before publishing the user, so the first signed-in render
  // already knows where to route (the /login route then redirects to /).
  if (s.user.emailVerified === false) {
    set({ user: s.user, workspaces: [] }); // the app shows "check your email" until the address is confirmed
    return;
  }
  const workspaces = await get<Workspace[]>('/workspaces');
  resetUnified(other);
  resetAccessRequests();
  set({ user: s.user, workspaces });
  connectEvents();
  void detectUnified();
}

/** Back to signed out in memory; what is stored on the device is the caller's business. */
function forgetSession() {
  setSessionUser(null);
  resetUnified(true);
  resetAccessRequests();
  set({ user: null, workspaces: [], wsId: null, tree: emptyTree, tasks: {}, members: [], treeLoaded: false, tasksLoaded: false });
}

let lostToast: number | undefined;
function lostNotice() {
  platform.kv.set(SESSION_LOST_KEY, '1');
  toast(t('session.lost'), { sticky: true });
  lostToast = useStore.getState().toasts.at(-1)?.id;
}

/**
 * The server refused the session (expired, or ended from elsewhere). Everything on this device stays; sign in again.
 * The page loads afresh. If it just did for the same reason (a server that keeps refusing must not reload it for ever),
 * it stays, signed out: nothing signed in is shown any more (modules unmount with the user), and the next sign-in
 * loads the page afresh before the new session is used (signIn).
 * The session is gone already, so nothing a module holds can still be stored: nobody is asked, and the modules are
 * ended at once (unmounted and disposed: nothing of this account stays connected), also when the page stays.
 */
export function sessionLost() {
  if (!useStore.getState().user) return;
  disconnectEvents();
  stopSyncingUnsynced();
  forgetSession();
  lostNotice();
  void endModules(); // the reload waits for it (freshPage beforeLeaving); it never rejects
  startOver({ unasked: true }); // the fresh page shows the same notice (bootstrap)
}

const unsentCount = (userId: string) => new Set(unsyncedOf(userId).map((c) => c.page)).size + uncachedCount();

/** Try to send what is unsent, then ask if some of it still is. False: stay signed in. */
async function readyToSignOut(userId: string, ask: boolean): Promise<boolean> {
  if (!unsentCount(userId)) return true;
  if (ask) toast(t('signOut.syncing'), { sticky: true });
  const note = ask ? useStore.getState().toasts.at(-1)?.id : undefined;
  try {
    await syncUnsynced(userId, { all: true, maxMs: SIGN_OUT_SYNC_MS });
  } catch {
    /* counted below */
  } finally {
    if (note !== undefined) dismissToast(note);
  }
  const n = unsentCount(userId);
  if (!n || !ask) return true;
  return confirmDialog({
    title: n === 1 ? t('signOut.unsynced.titleOne') : t('signOut.unsynced.title', { n }),
    message: uncachedCount() ? `${t('signOut.unsynced.message')} ${t('signOut.unsynced.locked')}` : t('signOut.unsynced.message'),
    confirmLabel: t('signOut.unsynced.confirm'),
  });
}

/**
 * The question's text for work a module has not stored. `modules`: workToLose(). Only Files' uploads need other words
 * than "a document you edited", which also stands for a module that cannot say what it holds.
 */
export function unsavedMessage(modules: readonly string[], leaving: 'signOut' | 'reload'): string {
  if (leaving === 'reload') return t('update.unsaved.message');
  return modules.includes('files') ? t('signOut.unsaved.messageAny') : t('signOut.unsaved.message');
}

interface SignOutOptions {
  ask?: boolean;
  discard?: boolean;
  /** Where to go instead of loading this page afresh. `fresh`: the sign-out has not reached the server (a core sign-in then asks for a fresh login). */
  leaveTo?: (fresh: boolean) => string;
}

let signingOut: Promise<boolean> | null = null;
/**
 * Sign out and remove this account's data from the device. Unsent edits are sent first; any that can't be are kept for
 * this account (src/lib/unsynced.ts) after asking. Resolves false when the user chose to stay signed in.
 * `ask: false` keeps them without asking; `discard` drops them (the account was deleted).
 * The page then loads afresh; `leaveTo` is where it goes instead (e.g. straight to another sign-in).
 */
export function signOut(opts: SignOutOptions = {}): Promise<boolean> {
  return (signingOut ??= doSignOut(opts).finally(() => (signingOut = null)));
}

async function doSignOut({ ask = true, discard = false, leaveTo }: SignOutOptions): Promise<boolean> {
  const userId = useStore.getState().user?.id;
  if (userId && !discard && !(await readyToSignOut(userId, ask))) return false;
  // A module holds work it has not stored yet (a document still saving, uploads still running or failed); it exists
  // only on this page, which is about to go. Every loaded module is asked, mounted or not (src/modules/lifecycle.ts).
  if (userId && !discard && ask) {
    const work = workToLose();
    if (work && !(await confirmDialog({ title: t('signOut.unsaved.title'), message: unsavedMessage(work, 'signOut'), confirmLabel: t('signOut.unsynced.confirm') }))) return false;
  }
  try {
    stopSyncingUnsynced();
    disconnectEvents();
    // The modules leave the page and are disposed while the session still exists; then it is ended.
    await endModules();
    await endSession();
  } finally {
    // Always wipe this device's copy of the user's data, even if a step above failed.
    await clearLocalUserData(discard ? userId : undefined);
    platform.kv.remove('noteapp.lastWs');
    platform.kv.remove(SIGNED_IN_KEY);
    platform.kv.remove(SESSION_LOST_KEY);
    forgetSession();
    taskHistory.clear();
    // Signed in through the Universal Core: end its session too (it comes back to /login). Otherwise go where the
    // caller said, or load this page afresh: either way nothing of this session stays in memory for the next one
    // (src/lib/freshPage.ts).
    // Going straight on to a sign-in (`leaveTo`) while this sign-out has not reached the server: the entry is marked
    // as beforeSignIn does, so that the session of that sign-in is the one used when it comes back.
    const to = takeEndSessionUrl() ?? (detectPlatform() === 'web' && leaveTo ? leaveTo(signInFollows()) : undefined);
    if (to) void leavePage(() => window.location.assign(to));
    else startOver();
  }
  return true;
}
