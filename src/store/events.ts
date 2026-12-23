// Live event client: applies server-pushed task/tree/member changes.
// Tracks the server's boot id + last sequence number, and reconnects with
// ?since= so missed events are replayed; on `resync` it reloads everything.
import { dropPageCache } from '../lib/pageCache.ts';
import { backoffMs, freshAccessToken, reauthorize, wsProtocols, wsUrl } from '../api.ts';
import { set, st } from './state.ts';
import { loadMembers, loadTags, loadTeams, loadTree, loadWorkspaces } from './workspace.ts';
import { savedViewsChanged } from '../pages/tasks/savedViews.ts';
import { loadTasks, removeTaskLocal, upsertTask } from './tasks.ts';
import { unifiedResync, unifiedTaskChanged, unifiedTaskDeleted, unifiedTreeChanged } from './unified.ts';
import type { EventMessage, ServerEvent } from '../../shared/types.ts';
import { commentsChanged } from '../editor/collabComments.ts';
import { loadUserTemplates } from '../editor/userTemplates.ts';
import { receiveNotification } from '../components/sharing/inbox.ts';
import { refreshCatchUpCount, useCatchUp } from '../components/sharing/catchup.ts';
import { activityChanged } from '../components/sharing/ActivityFeed.tsx';
import { isSharedPage, loadSharedPages, sharedTaskDeleted, sharedTaskEvent } from '../components/sharing/sharedPages.ts';
import { toast } from './toasts.ts';
import { accessRequestEvent } from './accessRequests.ts';
import { applyServerWorkspaceOrder } from './workspaceOrder.ts';
import { sidebar } from '../components/shell/sidebarState.ts';
import { syncUnsynced } from '../lib/unsyncedSync.ts';

let socket: WebSocket | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let attempts = 0;
let wanted = false;
/** Last event seen, for catch-up on reconnect. Reset when the server restarts. */
let cursor: { boot: string; seq: number } | null = null;
/** Backoff resets only after a socket has stayed up a while (the server may accept, then close with 4401). */
let healthyTimer: ReturnType<typeof setTimeout> | null = null;
const HEALTHY_AFTER_MS = 10_000;
const debounced = new Map<string, ReturnType<typeof setTimeout>>();
/** Catch up's count refresh after `activity` events: once per 30 s at most (a throttle, so steady activity still refreshes). */
let catchUpTimer: ReturnType<typeof setTimeout> | undefined;
function debounce(key: string, fn: () => void, ms = 250) {
  clearTimeout(debounced.get(key));
  debounced.set(key, setTimeout(fn, ms));
}

/** Notivelo Flow (src/flow/events.ts) listens here; Flow loads lazily, so nothing is imported for it. */
type FlowEvent = Extract<ServerEvent, { type: 'flow' }>;
let flowListener: ((ev: FlowEvent | { type: 'resync' }) => void) | null = null;
export function setFlowListener(fn: typeof flowListener) {
  flowListener = fn;
}

export function disconnectEvents() {
  wanted = false;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  socket?.close();
  socket = null;
}

/** Open the live event socket; reconnects with backoff until disconnectEvents(). */
export function connectEvents() {
  disconnectEvents();
  cursor = null; // new session: start fresh (bootstrap loads everything)
  wanted = true;
  attempts = 0;
  void open(true);
}

async function open(first: boolean) {
  if (!wanted) return;
  await freshAccessToken();
  if (!wanted || socket) return;
  const since = !first && cursor ? `?since=${cursor.boot}:${cursor.seq}` : '';
  // Without a cursor we can't ask for a replay, so reload what the channel feeds once we're live:
  // - the very first connect: the initial data was loaded over REST before (or while) this socket
  //   opened, and changes made in that gap would otherwise be lost until a reload (BUG-4);
  // - a reconnect before any hello ever arrived.
  const reloadWhenLive = !cursor;
  const ws = new WebSocket(wsUrl(`/api/events${since}`), wsProtocols());
  socket = ws;
  ws.onopen = () => {
    healthyTimer = setTimeout(() => (attempts = 0), HEALTHY_AFTER_MS);
    set({ online: true });
    // Edits made offline on pages that aren't open now, or kept from before a sign-out (src/lib/unsynced.ts).
    const me = st().user?.id;
    if (me) void syncUnsynced(me);
  };
  ws.onclose = (e) => {
    if (healthyTimer) clearTimeout(healthyTimer);
    if (socket !== ws) return; // replaced or disconnected deliberately
    socket = null;
    set({ online: false });
    if (!wanted) return;
    if (e.code === 4401) {
      // Access token expired or rejected: refresh, then reconnect with backoff
      // (so a server that keeps rejecting can't cause a tight loop).
      void reauthorize().then((r) => r !== 'signed-out' && schedule());
      return;
    }
    schedule();
  };
  ws.onmessage = (m) => {
    let msg: EventMessage;
    try {
      msg = JSON.parse(String(m.data)) as EventMessage;
    } catch {
      return;
    }
    if (msg.type === 'hello') {
      // Sent after any replay (or `resync`): from here on every change reaches us live.
      const hadCursor = !!cursor;
      cursor = { boot: msg.boot, seq: msg.seq };
      if (reloadWhenLive && !hadCursor) resync(); // close the gap before the first hello (see above)
      return;
    }
    if (typeof msg.seq === 'number' && cursor) cursor.seq = Math.max(cursor.seq, msg.seq);
    handle(msg);
  };
}

function schedule() {
  if (!wanted) return;
  retryTimer = setTimeout(() => void open(false), backoffMs(attempts++));
}

/** Reload everything the event channel feeds (after a gap we can't replay). */
function resync() {
  flowListener?.({ type: 'resync' });
  unifiedResync(); // the cross-workspace tree and task list, when in use (src/store/unified.ts)
  void loadWorkspaces();
  void loadSharedPages();
  if (!st().wsId) return;
  void loadTree();
  void loadTasks();
  void loadMembers();
  void loadTags();
  void loadTeams();
  savedViewsChanged(st().wsId);
  void loadUserTemplates();
}

function handle(ev: ServerEvent) {
  const { wsId } = st();
  unifiedEvent(ev);
  switch (ev.type) {
    case 'resync':
      resync();
      break;
    case 'task':
      if (ev.task.workspaceId === wsId) upsertTask(ev.task);
      else sharedTaskEvent(ev.task); // on a page shared with me from another workspace (#98)
      break;
    case 'task-deleted':
      if (ev.workspaceId === wsId) removeTaskLocal(ev.id);
      else sharedTaskDeleted(ev.id); // on a page shared with me from another workspace
      break;
    case 'tree':
      if (ev.workspaceId === wsId) debounce('tree', () => void loadTree(), 400);
      break;
    case 'members':
      if (ev.workspaceId === wsId) debounce('members', () => (void loadMembers(), void loadTeams())); // removed members leave their teams
      break;
    case 'tags':
      if (ev.workspaceId === wsId) debounce('tags', () => void loadTags());
      break;
    case 'teams':
      if (ev.workspaceId === wsId) debounce('teams', () => void loadTeams());
      break;
    case 'saved-views':
      // Account-level saved views (servers with 'saved-views').
      debounce('views:account', () => savedViewsChanged(wsId));
      break;
    case 'task-views':
      debounce(`views:${ev.workspaceId}`, () => savedViewsChanged(ev.workspaceId));
      break;
    case 'comments':
      if (ev.workspaceId === wsId || isSharedPage(ev.pageId)) commentsChanged(ev.pageId);
      break;
    case 'shared-pages':
      debounce('shared-pages', () => void loadSharedPages());
      break;
    case 'activity':
      if (ev.workspaceId === wsId) debounce('activity', activityChanged, 500);
      // Catch up's quiet tab count: at most every 30 s, never on each event.
      if (useCatchUp.getState().enabled && !catchUpTimer) catchUpTimer = setTimeout(() => ((catchUpTimer = undefined), void refreshCatchUpCount()), 30_000);
      break;
    case 'notification':
      receiveNotification(ev.notification);
      if (ev.notification.kind === 'mention' || ev.notification.kind === 'shared' || ev.notification.kind === 'assigned' || ev.notification.kind === 'access_request')
        toast(ev.notification.title);
      break;
    case 'page-locked':
      // Never keep a locked page on a device: drop its offline copy (closing its editor's cache first), then tell an
      // open page view, which closes its editor (for anyone but the owner the page is now gone).
      void dropPageCache(ev.pageId).finally(() => window.dispatchEvent(new CustomEvent('noteapp:page-locked', { detail: ev.pageId })));
      if (ev.workspaceId === wsId) debounce('tree', () => void loadTree(), 100);
      break;
    case 'templates':
      if (ev.workspaceId === wsId) debounce('templates', () => void loadUserTemplates(ev.workspaceId));
      break;
    case 'workspaces':
      debounce('ws', () => void loadWorkspaces());
      break;
    case 'flow':
      flowListener?.(ev);
      break;
    case 'grants':
      // My access to a notebook changed (unified workspaces): the per-workspace tree too.
      if (ev.workspaceId === wsId) debounce('tree', () => void loadTree(), 400);
      break;
    case 'access-request':
      accessRequestEvent(ev.id);
      break;
    case 'workspace-order':
      applyServerWorkspaceOrder(ev.order);
      break;
  }
}

/**
 * Unified workspaces: the socket carries events from every workspace the user is in. The handlers above apply the
 * open workspace's (the workspace of what is open, src/components/AppShell.tsx); an event of another workspace never
 * touches the open view (its notebooks, tree and members stay as they are), while the cross-workspace state below
 * takes events from every workspace, so the notebook dropdown, favourites and recents update without a reload.
 * Losing the open workspace (`workspaces` → loadWorkspaces) sends AppShell back to `/`, which opens the default one.
 *
 * Events from every workspace the user is in keep the cross-workspace state current
 * (src/store/unified.ts; each is a no-op until that state is loaded). Unknown event types stay ignored.
 */
function unifiedEvent(ev: ServerEvent) {
  switch (ev.type) {
    case 'task':
      unifiedTaskChanged(ev.task);
      break;
    case 'task-deleted':
      unifiedTaskDeleted(ev.id);
      break;
    case 'tree':
    case 'grants':
    case 'workspaces':
      unifiedTreeChanged();
      break;
    case 'page-locked':
      unifiedTreeChanged(100);
      sidebar.forgetRecent(ev.pageId); // recents span every workspace: a locked page leaves them wherever it is
      break;
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    set({ online: true });
    // Reconnect right away instead of waiting out the backoff.
    if (wanted && !socket) {
      if (retryTimer) clearTimeout(retryTimer);
      attempts = 0;
      void open(false);
    }
  });
  window.addEventListener('offline', () => set({ online: false }));
}
