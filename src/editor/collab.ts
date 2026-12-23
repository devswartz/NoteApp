// Collaboration wiring for the note editor: the page's Y.Doc, the WebSocket
// provider (/collab/<pageId>), the IndexedDB offline cache, presence and the
// TipTap collaboration extensions.
//
// Owner: Collaboration (agent 4) may take this file over for cursors/presence;
// NoteEditor only uses the exports below.
import { useEffect, useMemo, useState } from 'react';
import { Extension, type Extensions } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { ReplaceStep } from '@tiptap/pm/transform';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import * as Y from 'yjs';
import { WebsocketProvider } from 'y-websocket';
import { IndexeddbPersistence } from 'y-indexeddb';
import { backoffMs, reauthorize, wsProtocols, wsUrl } from '../api.ts';
import type { User } from '../../shared/types.ts';
import { presenceFrom, samePresence, type PagePresence } from './collabPresenceModel.ts';
import { toast } from '../store/toasts.ts';
import { confirmDialog } from '../components/shell/dialogs.tsx';
import { platform } from '../platform/index.ts';
import { docToMarkdown } from './collabExport.ts';
import { CommentMark } from './collabComments.ts';
import { renderCaret } from './collabFollow.ts';
import { cacheOpened, mayCache } from '../lib/pageCache.ts';
import { clearUnsynced, isUnsynced, markUncached, markUnsynced, pageDbName } from '../lib/unsynced.ts';
import { useStore } from '../store/state.ts';

export type SyncStatus = 'connecting' | 'live' | 'offline';
/** What the page header shows: is everything I typed safely on the server? */
export type SaveState = 'saved' | 'saving' | 'offline';

/** Someone else on the page: one entry per person, with whether they can edit and how many tabs. */
export type PresenceUser = PagePresence;

/** y-websocket opens sockets itself; this subclass adds the current access token on every (re)connect. */
class AuthedWebSocket extends WebSocket {
  constructor(url: string | URL) {
    super(url, wsProtocols());
  }
}

/** The server persists a room 1 s after the last update (server/collab.ts SAVE_DEBOUNCE_MS). */
const SERVER_SAVE_DELAY_MS = 1100;

export interface CollabSession {
  doc: Y.Doc;
  provider: WebsocketProvider;
  /** True once the doc has content from IndexedDB or the server. */
  synced: boolean;
  /** True once the server's copy has been merged (so "empty" really means empty). */
  serverSynced: boolean;
}

interface Callbacks {
  onStatus: (s: SyncStatus) => void;
  onPresence: (users: PresenceUser[]) => void;
  onSave?: (s: SaveState) => void;
}

/** One Y.Doc + providers per page. The calling component must be keyed by page id. */
export function useCollab(pageId: string, user: User, cb: Callbacks): CollabSession {
  const { doc, provider } = useMemo(() => {
    const doc = new Y.Doc();
    const provider = new WebsocketProvider(wsUrl('/collab'), pageId, doc, { WebSocketPolyfill: AuthedWebSocket });
    return { doc, provider };
  }, [pageId]);
  const [synced, setSynced] = useState(false);
  const [serverSynced, setServerSynced] = useState(false);

  useEffect(() => {
    // Local cache for offline reading/editing; merges when the socket reconnects. Never for a locked page
    // (src/lib/pageCache.ts): it is dropped, and this cache closed, when the page gets locked.
    const dbName = pageDbName(pageId, user.id);
    const idb = mayCache(pageId) ? new IndexeddbPersistence(dbName, doc) : null;
    let idbOpen = !!idb;
    let idbLoaded = !idb;
    const closeIdb = () => {
      if (!idbOpen) return;
      idbOpen = false;
      void idb?.destroy();
    };
    const unregister = idb ? cacheOpened(pageId, useStore.getState().wsId, closeIdb) : () => {};
    if (!idb) queueMicrotask(() => setSynced(true)); // nothing local to wait for
    let connected = false;
    // Local edits the server may not have persisted yet, including those of an earlier visit (src/lib/unsynced.ts).
    let dirty = !!idb && isUnsynced(dbName);
    // The server ignores edits from someone who may only view (PageView keeps the answer here).
    const viewOnly = () => platform.kv.get(`noteapp.canEdit.${user.id}.${pageId}`) === '0';
    let timer: ReturnType<typeof setTimeout> | null = null;
    let reported: SaveState | null = null;
    // Only on change: this runs on every keystroke, and re-rendering the page header each time is costly.
    const report = () => {
      const next: SaveState = !connected ? 'offline' : dirty ? 'saving' : 'saved';
      if (next === reported) return;
      reported = next;
      cb.onSave?.(next);
    };
    const settle = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(function check() {
        const ws = provider.ws;
        // Wait until the socket has flushed what we sent, then for the server's save debounce.
        if (ws && ws.bufferedAmount > 0) {
          timer = setTimeout(check, 200);
          return;
        }
        if (connected && provider.synced && idbLoaded) {
          dirty = false;
          markUncached(pageId, false);
          if (idbOpen && !viewOnly()) clearUnsynced(dbName);
          report();
        }
      }, SERVER_SAVE_DELAY_MS);
    };

    const onStatusEv = ({ status }: { status: string }) => {
      connected = status === 'connected';
      cb.onStatus(connected ? 'live' : status === 'connecting' ? 'connecting' : 'offline');
      report();
    };
    const onSync = (s: boolean) => {
      if (!s) return;
      setSynced(true);
      setServerSynced(true);
      // Offline edits were just pushed by the sync handshake.
      if (dirty) settle();
      else report();
    };
    // Set when the server refused a change as too large: editing pauses, nothing syncs.
    const warnTooLarge = () => idb && warnBlocked(doc, idb);
    const onUpdate = (_u: Uint8Array, origin: unknown) => {
      if (origin === provider || origin === idb) return; // remote or cached, not a local edit
      dirty = true;
      if (!viewOnly()) {
        if (idbOpen) markUnsynced(dbName, pageId, user.id);
        else markUncached(pageId, true);
      }
      report();
      if (connected) settle();
    };
    idb?.once('synced', () => {
      idbLoaded = true;
      setSynced(true);
      if (dirty && connected) settle();
    });
    provider.on('status', onStatusEv);
    provider.on('sync', onSync);
    doc.on('update', onUpdate);
    // 4401 (token expired/rejected): refresh, then reconnect with backoff. The
    // counter resets only after the socket has stayed up for a while, because
    // the server accepts the socket before rejecting it.
    let authFailures = 0;
    let healthy: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let destroyed = false;
    provider.on('status', ({ status }: { status: string }) => {
      clearTimeout(healthy);
      if (status === 'connected') healthy = setTimeout(() => (authFailures = 0), 10_000);
    });
    provider.on('connection-close', (ev: CloseEvent | null) => {
      if (ev?.code === 1009) {
        // The server refused a change as too large (server/collab.ts MAX_SYNC_MESSAGE_BYTES).
        // Reconnecting would resend it forever, so stop, and offer to continue from the saved version.
        provider.shouldConnect = false;
        blockedDocs.add(doc); // SyncSizeGuard now refuses local edits, so nothing more is lost
        cb.onStatus('offline');
        warnTooLarge();
        return;
      }
      if (ev?.code === 4401) {
        provider.shouldConnect = false;
        const delay = authFailures === 0 ? 0 : backoffMs(authFailures);
        authFailures++;
        retry = setTimeout(async () => {
          const r = await reauthorize();
          if (!destroyed && r !== 'signed-out') provider.connect();
        }, delay);
      } else if (ev?.code === 4403) {
        provider.shouldConnect = false; // no access to this page
        cb.onStatus('offline');
      }
    });
    let last: PresenceUser[] = [];
    const onAwareness = () => {
      const next = presenceFrom(provider.awareness, user.id);
      if (samePresence(last, next)) return; // cursor moves don't change who's here
      last = next;
      cb.onPresence(next);
    };
    provider.awareness.on('change', onAwareness);
    return () => {
      destroyed = true;
      clearTimeout(healthy);
      clearTimeout(retry);
      if (timer) clearTimeout(timer);
      markUncached(pageId, false);
      doc.off('update', onUpdate);
      provider.awareness.off('change', onAwareness);
      provider.destroy();
      unregister();
      closeIdb();
      doc.destroy();
    };
  }, [doc, provider]); // eslint-disable-line react-hooks/exhaustive-deps

  return { doc, provider, synced, serverSynced };
}

/**
 * Publish whether this user can edit, so others' presence lists say "editing" or "viewing".
 * Call from the editor component; it follows live role changes.
 */
export function usePresenceRole(session: CollabSession, user: User, canEdit: boolean) {
  useEffect(() => {
    const aw = session.provider.awareness;
    const current = (aw.getLocalState()?.user ?? {}) as Record<string, unknown>;
    aw.setLocalStateField('user', { ...current, id: user.id, name: user.name, color: user.color, canEdit });
  }, [session, user.id, user.name, user.color, canEdit]);
}

/**
 * Largest paste/drop accepted into a page, in document positions (≈ characters).
 * Keeps a single change well under the server's 4 MB message limit even for
 * multi-byte text; bigger content belongs in an attachment.
 */
export const MAX_PASTE_SIZE = 1_000_000;

// ───────────── Changes too large to sync ─────────────

/** Docs whose sync was refused (1009): local editing is paused until reload. */
const blockedDocs = new WeakSet<Y.Doc>();
const idbFor = new WeakMap<Y.Doc, IndexeddbPersistence>();
let lastWarn = 0;

async function downloadUnsynced(doc: Y.Doc) {
  const md = docToMarkdown(doc.getXmlFragment('default'));
  const name = `unsynced-copy-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.md`;
  try {
    await platform.saveFile(name, new Blob([md], { type: 'text/markdown' }));
    toast(`Saved ${name}`);
  } catch {
    toast('Could not save the copy. Select the page text and copy it manually.', { tone: 'error' });
  }
}

/** Explain the blocked state and offer, in order: a copy of the unsynced content, then discard + reload. */
function warnBlocked(doc: Y.Doc, idb?: IndexeddbPersistence) {
  if (idb) idbFor.set(doc, idb);
  if (Date.now() - lastWarn < 4000) return;
  lastWarn = Date.now();
  toast('This page can’t sync: a change is too large. Editing is paused so nothing else is lost. Download a copy of your unsynced changes first.', {
    tone: 'error',
    action: {
      label: 'Download unsynced copy',
      run: () => {
        void downloadUnsynced(doc).then(() =>
          toast('Then discard this device’s unsynced changes to continue from the last saved version.', {
            tone: 'error',
            action: { label: 'Discard and reload', run: () => void discardAndReload(doc) },
          }),
        );
      },
    },
  });
}

async function discardAndReload(doc: Y.Doc) {
  const ok = await confirmDialog({
    title: 'Discard unsynced changes?',
    message: 'This discards every change on this device that hasn’t synced to the server (including earlier offline edits) and reloads the last saved version of this page. Download a copy first if you still need them.',
    confirmLabel: 'Discard and reload',
    danger: true,
  });
  if (!ok) return;
  const idb = idbFor.get(doc);
  if (idb) clearUnsynced(idb.name);
  void (idb ? idb.clearData() : Promise.resolve()).finally(() => location.reload());
}

/** Refuses pastes and drops too large to sync, and all local edits while the page is blocked, with an explanation. */
export const SyncSizeGuard = Extension.create<{ doc: Y.Doc | null }>({
  name: 'syncSizeGuard',
  addOptions() {
    return { doc: null };
  },
  addProseMirrorPlugins() {
    const doc = this.options.doc;
    return [
      new Plugin({
        key: new PluginKey('syncSizeGuard'),
        filterTransaction: (tr) => {
          if (doc && blockedDocs.has(doc) && tr.docChanged && !tr.getMeta('y-sync$')) {
            warnBlocked(doc);
            return false;
          }
          const ui = tr.getMeta('uiEvent');
          if (ui !== 'paste' && ui !== 'drop') return true;
          let size = 0;
          for (const step of tr.steps) if (step instanceof ReplaceStep) size += step.slice.size;
          if (size <= MAX_PASTE_SIZE) return true;
          toast(`That’s too large to add to a page (about ${(size / 1_000_000).toFixed(1)} million characters; the limit is 1 million). Split it up, or attach it as a file.`, {
            tone: 'error',
          });
          return false;
        },
      }),
    ];
  },
});

/**
 * TipTap extensions that bind the editor to the shared doc and show other people's carets.
 * Canvas boxes each bind their own fragment and share the page's awareness: a caret is
 * a relative position, so each editor only draws the ones that fall inside its fragment.
 *
 * `undoManager`: a text history kept outside the editor (a canvas box's, pageUndo.ts), instead of
 * one of the editor's own that goes with it.
 */
export function collabExtensions(session: CollabSession, user: User, field = 'default', undoManager?: Y.UndoManager): Extensions {
  return [
    SyncSizeGuard.configure({ doc: session.doc }),
    CommentMark, // anchors of comment threads (./collabComments.ts)
    // field: 'default', or 'box:<id>' on canvas pages
    Collaboration.configure({ document: session.doc, field, ...(undoManager ? { yUndoOptions: { undoManager } } : {}) }),
    CollaborationCaret.configure({
      provider: session.provider,
      user: { id: user.id, name: user.name, color: user.color },
      render: renderCaret, // tags carets with data-user-id so "follow" can find them (./collabFollow.ts)
    }),
  ];
}
