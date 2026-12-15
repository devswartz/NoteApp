// Signing in and out.
import { endSession, get, migrateToWebSession, migrationPending, post, refreshSession, startSession, takeEndSessionUrl } from '../api.ts';
import { emptyTree, set, useStore } from './state.ts';
import { clearLocalUserData, isNetworkError, offlineCache } from '../lib/offlineCache.ts';
import { LAST_USER_KEY } from './cache.ts';
import { errorToast } from './toasts.ts';
import { loadWorkspaces } from './workspace.ts';
import { connectEvents, disconnectEvents } from './events.ts';
import { detectUnified, resetUnified } from './unified.ts';
import { resetAccessRequests } from './accessRequests.ts';
import type { AuthSession, User, Workspace } from '../../shared/types.ts';
import { platform } from '../platform/index.ts';

/**
 * Restore a session from the stored refresh token. If the server can't be
 * reached, open in offline mode with the last cached user and data; the
 * events socket keeps retrying and the session refreshes once back online.
 */
export async function bootstrap(): Promise<boolean> {
  let user: User | null = null;
  try {
    const s = await refreshSession();
    if (!s) {
      // No session, or the server rejected the refresh token: forget this device's copy.
      await clearLocalUserData();
      return false;
    }
    // AUTH_MODE=oidc and still on a local sign-in from before the cutover: move onto the web session now, while
    // nothing has been typed yet (src/api.ts migrateToWebSession). The page is leaving; give it time before going on.
    if (migrationPending() && (await migrateToWebSession('boot'))) await new Promise((r) => setTimeout(r, 15_000));
    user = s.user;
    void offlineCache.set(LAST_USER_KEY, user);
  } catch (e) {
    if (!isNetworkError(e)) {
      // The server answered with an error (e.g. 5xx): say so rather than pretending to be offline.
      errorToast(e);
      return false;
    }
    user = await offlineCache.get<User>(LAST_USER_KEY);
    if (!user) return false;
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
  const s = await post<AuthSession>(`/auth/${mode}`, body);
  // A different person signing in on this device must not inherit the previous
  // user's cached notes and files (they survive if that session ended without a
  // sign-out, e.g. the server was down at startup).
  const last = await offlineCache.get<User>(LAST_USER_KEY);
  if (last && last.id !== s.user.id) await clearLocalUserData();
  await startSession(s);
  await offlineCache.set(LAST_USER_KEY, s.user);
  // Load workspaces before publishing the user, so the first signed-in render
  // already knows where to route (the /login route then redirects to /).
  if (s.user.emailVerified === false) {
    set({ user: s.user, workspaces: [] }); // the app shows "check your email" until the address is confirmed
    return;
  }
  const workspaces = await get<Workspace[]>('/workspaces');
  resetUnified(!!last && last.id !== s.user.id);
  resetAccessRequests();
  set({ user: s.user, workspaces });
  connectEvents();
  void detectUnified();
}

export async function signOut() {
  try {
    disconnectEvents();
    await endSession();
  } finally {
    // Always wipe this device's copy of the user's data, even if a step above failed.
    await clearLocalUserData();
    platform.kv.remove('noteapp.lastWs');
    resetUnified(true);
    resetAccessRequests();
    set({ user: null, workspaces: [], wsId: null, tree: emptyTree, tasks: {}, members: [], treeLoaded: false, tasksLoaded: false });
    // Signed in through the Universal Core: end its session too (it comes back to /login).
    const end = takeEndSessionUrl();
    if (end) window.location.assign(end);
  }
}
