// A page save that fails must not lose the edits silently: the room keeps them in memory (for the retry) when its
// last client leaves, and shutdown reports the failure (the server then exits non-zero) instead of exiting 0.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { collabClient, synced, waitFor } from './helpers/collab.ts';

let app: TestApp;
// Imported after startTestApp has pointed the server at a test database.
let db: typeof import('../server/db.ts').db;
let liveDocState: typeof import('../server/collab.ts').liveDocState;
let shutdownCollab: typeof import('../server/collab.ts').shutdownCollab;
/** While true, every collab save of a page's doc fails (as a database outage would). Works on SQLite and Postgres. */
let failSaves = false;
before(async () => {
  app = await startTestApp();
  ({ db } = await import('../server/db.ts'));
  ({ liveDocState, shutdownCollab } = await import('../server/collab.ts'));
  const prepare = db.prepare.bind(db);
  // The collab save's statement (server/data/pages/core.ts saveRoom) refuses to run while failSaves is set.
  db.prepare = ((sql: string) => {
    if (!sql.startsWith('UPDATE pages SET ydoc = ?, text = ?, updated_at')) return prepare(sql);
    const real = prepare(sql);
    return {
      run: (...args: unknown[]) => {
        if (failSaves) throw new Error('save refused');
        return real.run(...args);
      },
    };
  }) as typeof db.prepare;
});
after(async () => {
  failSaves = false;
  await app.close();
});

const textOf = (state: Uint8Array | null) => {
  const d = new Y.Doc();
  if (state) Y.applyUpdate(d, state);
  return d.getXmlFragment('default').toString();
};
const storedText = (pageId: string) => {
  const row = db.prepare('SELECT ydoc FROM pages WHERE id = ?').get(pageId) as { ydoc: Buffer | null };
  return textOf(row.ydoc ? new Uint8Array(row.ydoc) : null);
};

test('failed saves keep the edits in memory, shutdown reports them, a later save stores them', async () => {
  const owner = await app.signUp('Saver');
  const nb = await app.call('POST', `/workspaces/${owner.wsId}/notebooks`, owner.token, { name: 'N' });
  const sec = await app.call('POST', `/notebooks/${nb.data.id}/sections`, owner.token, { name: 'S' });
  const pageId = (await app.call('POST', `/sections/${sec.data.id}/pages`, owner.token, { title: 'P' })).data.id as string;

  const c = collabClient(app, pageId, owner.token);
  try {
    await synced(c);
    failSaves = true;
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('#tag edit')]);
    c.doc.getXmlFragment('default').push([p]);
    await waitFor(() => textOf(liveDocState(pageId)).includes('#tag edit'), 3000, 'server has the edit');
  } finally {
    // The last client leaves while the save fails: the room (and the edit) stays for the retry.
    c.destroy();
  }
  await new Promise((r) => setTimeout(r, 300));
  assert.ok(textOf(liveDocState(pageId)).includes('#tag edit'), 'edit kept in memory after a failed save');
  assert.ok(!storedText(pageId).includes('#tag edit'));

  // Shutdown can't save it either: it says so.
  assert.equal(shutdownCollab(), false);

  // Once the database takes writes again, the next save stores the edit and the idle room is dropped.
  failSaves = false;
  assert.equal(shutdownCollab(), true);
  assert.ok(storedText(pageId).includes('#tag edit'), 'edit stored');
  assert.equal(liveDocState(pageId), null, 'idle room dropped once saved');
});
