// Sends the unsent edits of pages that aren't open (src/lib/unsynced.ts): when the app is online again or its account
// signed in again, and before a sign-out. Open pages send their own (src/editor/collab.ts).
import * as Y from 'yjs';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import { freshAccessToken, wsProtocols, wsUrl } from '../api.ts';
import { clearUnsynced, covers, editsMade, uncachedCount, unsyncedOf } from './unsynced.ts';
import { pageIsOpen } from './pageCache.ts';

const MSG_SYNC = 0;
/** The server saves a page 1 s after its last update (server/collab.ts SAVE_DEBOUNCE_MS). */
const SERVER_SAVE_DELAY_MS = 1100;
const PAGE_TIMEOUT_MS = 15_000;
const PARALLEL = 4;

/** The connection never got to the page: no point in trying the other pages now. */
class Unreachable extends Error {}

/** Opens the page's socket; resolves with it and the server's state vector (its first message). */
function connect(page: string, signal: AbortSignal): Promise<{ ws: WebSocket; vector: Uint8Array }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Unreachable());
    const ws = new WebSocket(`${wsUrl('/collab')}/${encodeURIComponent(page)}`, wsProtocols());
    ws.binaryType = 'arraybuffer';
    signal.addEventListener('abort', () => (ws.close(), reject(new Unreachable())), { once: true });
    ws.onclose = (e) => reject(e.code === 4403 || e.code === 1009 ? new Error('refused') : new Unreachable());
    ws.onmessage = (m) => {
      if (!(m.data instanceof ArrayBuffer)) return;
      const dec = decoding.createDecoder(new Uint8Array(m.data));
      if (decoding.readVarUint(dec) !== MSG_SYNC || decoding.readVarUint(dec) !== syncProtocol.messageYjsSyncStep1) return;
      resolve({ ws, vector: decoding.readVarUint8Array(dec) });
    };
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Send one page's copy and check that the server took it. False: refused. */
async function sendPage(dbName: string, page: string, signal: AbortSignal): Promise<boolean> {
  const doc = new Y.Doc();
  const idb = new IndexeddbPersistence(dbName, doc);
  const sockets: WebSocket[] = [];
  try {
    await Promise.race([idb.whenSynced, new Promise((_, no) => signal.addEventListener('abort', () => no(new Unreachable()), { once: true }))]);
    const { ws, vector } = await connect(page, signal);
    sockets.push(ws);
    const enc = encoding.createEncoder();
    encoding.writeVarUint(enc, MSG_SYNC);
    syncProtocol.writeSyncStep2(enc, doc, vector);
    ws.send(encoding.toUint8Array(enc));
    do await wait(SERVER_SAVE_DELAY_MS);
    while (ws.bufferedAmount > 0 && ws.readyState === WebSocket.OPEN && !signal.aborted);
    if (ws.readyState !== WebSocket.OPEN) return false; // e.g. too large (1009)
    const check = await connect(page, signal);
    sockets.push(check.ws);
    return covers(check.vector, doc);
  } finally {
    for (const ws of sockets) ws.close();
    void idb.destroy();
    doc.destroy();
  }
}

let running: AbortController | null = null;
/** Stop sending (the session is ending). Copies not confirmed yet stay marked. */
export function stopSyncingUnsynced() {
  running?.abort();
  running = null;
}

/**
 * Send `user`'s unsent edits, giving up after `maxMs`. `all`: also pages open here, and wait for the open ones without
 * a copy (before a sign-out); otherwise open pages are left to their editor.
 */
export async function syncUnsynced(user: string, { all = false, maxMs = 120_000 } = {}): Promise<void> {
  stopSyncingUnsynced();
  const queue = unsyncedOf(user).filter((c) => all || !pageIsOpen(c.page));
  if (!queue.length && !(all && uncachedCount())) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const ctl = (running = new AbortController());
  const timer = setTimeout(() => ctl.abort(), maxMs);
  const until = Date.now() + maxMs;
  let reachable = true;
  const worker = async () => {
    for (let c = queue.shift(); c && reachable && !ctl.signal.aborted; c = queue.shift()) {
      const one = new AbortController();
      const stop = () => one.abort();
      ctl.signal.addEventListener('abort', stop, { once: true });
      const t = setTimeout(stop, PAGE_TIMEOUT_MS);
      try {
        const before = editsMade(c.dbName);
        const sent = await sendPage(c.dbName, c.page, one.signal);
        // Edited here meanwhile: those edits weren't in what was sent.
        if (sent && !ctl.signal.aborted && editsMade(c.dbName) === before) clearUnsynced(c.dbName);
      } catch (e) {
        if (e instanceof Unreachable) reachable = false;
      } finally {
        clearTimeout(t);
        ctl.signal.removeEventListener('abort', stop);
      }
    }
  };
  try {
    await Promise.race([freshAccessToken(), wait(maxMs)]);
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    while (all && reachable && uncachedCount() && !ctl.signal.aborted && Date.now() < until) await wait(100);
  } finally {
    clearTimeout(timer);
    if (running === ctl) running = null;
  }
}
