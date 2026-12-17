// The server keeps answering while the background version sweep and "Export my data" run.
//
// On Postgres every statement used to go through the synchronous compat layer (server/platform/db/pg/compat.ts:
// the main thread blocks on Atomics.wait for each answer), so the 5-minute sweep (server/data/versions/repo.ts) and
// GET /me/export (server/userExport.ts) held the event loop for their whole run: 1.8 s and 2–6 s locally, a stall for
// every user. Their reads now go over the asynchronous read connection and they yield between pages, so the longest
// stall is one page's work. Measured here on both engines with a 5 ms heartbeat timer and
// perf_hooks.monitorEventLoopDelay: the histogram alone missed the Atomics.wait stalls (it showed ~10 ms during a 3 s
// stall), the heartbeat catches them. The bound is generous for a busy CI runner but still far below the
// multi-second blocking it guards against.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import * as Y from 'yjs';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

/** Longest acceptable event-loop stall while a sweep or an export runs. */
const MAX_STALL_MS = 750;
const PAGES = 240;
const PARAGRAPHS = 40;

let app: TestApp;
let u: TestUser;
let pageIds: string[] = [];

/** A page's Yjs state with `n` paragraphs of text (a few KB each page). */
function content(seed: number, n = PARAGRAPHS) {
  const doc = new Y.Doc();
  const frag = doc.getXmlFragment('default');
  for (let i = 0; i < n; i++) {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText(`Page ${seed} paragraph ${i}: the quick brown fox jumps over the lazy dog, ${'lorem ipsum '.repeat(6)}`)]);
    frag.insert(frag.length, [p]);
  }
  return Buffer.from(Y.encodeStateAsUpdate(doc));
}

before(async () => {
  app = await startTestApp();
  u = await app.signUp('LoopWatcher');
  const tree = (await app.call('GET', `/workspaces/${u.wsId}/tree`, u.token)).data;
  const sectionId = tree.sections[0].id as string;
  for (let i = 0; i < PAGES; i++) {
    const r = await app.call('POST', `/sections/${sectionId}/pages`, u.token, { title: `Loop page ${i}` });
    assert.equal(r.status, 200);
    pageIds.push(r.data.id as string);
  }
  const { db } = await import('../server/db.ts');
  const at = new Date().toISOString();
  const set = db.prepare('UPDATE pages SET ydoc = ?, updated_at = ? WHERE id = ?');
  db.transaction(() => pageIds.forEach((id, i) => set.run(content(i), at, id)))();
});
after(() => app.close());

/** Run `work` while watching the event loop; the longest stall seen (ms) and how long the work took. */
async function watch<T>(work: () => Promise<T>): Promise<{ result: T; stallMs: number; heartbeatMs: number; tookMs: number }> {
  const h = monitorEventLoopDelay({ resolution: 10 });
  let last = performance.now();
  let heartbeatMs = 0;
  const beat = setInterval(() => {
    const t = performance.now();
    heartbeatMs = Math.max(heartbeatMs, t - last);
    last = t;
  }, 5);
  h.enable();
  const t0 = performance.now();
  try {
    const result = await work();
    const tookMs = performance.now() - t0;
    // One more turn so a stall at the very end is seen too.
    await new Promise((r) => setTimeout(r, 20));
    return { result, stallMs: h.max / 1e6, heartbeatMs, tookMs };
  } finally {
    h.disable();
    clearInterval(beat);
  }
}

test('the version sweep does not block the event loop', async () => {
  const { withSystemScope } = await import('../server/data/db.ts');
  const repo = await import('../server/data/versions/repo.ts');
  const { db } = await import('../server/db.ts');
  const ours = () => pageIds.filter((id) => db.prepare('SELECT 1 FROM page_versions WHERE page_id = ?').get(id)).length;
  assert.equal(ours(), 0);
  const { stallMs, heartbeatMs, tookMs } = await watch(() => withSystemScope('housekeeping', (exec) => repo.sweep(exec)));
  console.log(`sweep: ${PAGES} pages in ${tookMs.toFixed(0)} ms, longest stall ${stallMs.toFixed(0)} ms (heartbeat ${heartbeatMs.toFixed(0)} ms)`);
  assert.equal(ours(), PAGES, 'every edited page got its snapshot');
  assert.ok(stallMs < MAX_STALL_MS, `the event loop stalled for ${stallMs.toFixed(0)} ms during the sweep`);
  assert.ok(heartbeatMs < MAX_STALL_MS, `a 5 ms timer waited ${heartbeatMs.toFixed(0)} ms during the sweep`);
});

test('GET /me/export does not block the event loop', async () => {
  const { stallMs, heartbeatMs, tookMs, result } = await watch(async () => {
    const r = await fetch(`${app.origin}/api/me/export`, { headers: { authorization: `Bearer ${u.token}` } });
    return { status: r.status, bytes: (await r.arrayBuffer()).byteLength };
  });
  console.log(`export: ${PAGES} pages, ${result.bytes} bytes in ${tookMs.toFixed(0)} ms, longest stall ${stallMs.toFixed(0)} ms (heartbeat ${heartbeatMs.toFixed(0)} ms)`);
  assert.equal(result.status, 200);
  assert.ok(stallMs < MAX_STALL_MS, `the event loop stalled for ${stallMs.toFixed(0)} ms during the export`);
  assert.ok(heartbeatMs < MAX_STALL_MS, `a 5 ms timer waited ${heartbeatMs.toFixed(0)} ms during the export`);
});
