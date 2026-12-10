// Legacy `default` text on canvas pages: native apps only show boxes, so the AI connector writes into real
// boxes ("default" means the first box), read_page reports real box ids, and text left in `default` moves into a
// box on the next write, read or open (adoptDefaultContent, done in code, idempotent). Classic pages keep `default`.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { BOXES_KEY, adoptDefaultContent, boxField, boxGeoms, fragmentIsEmpty, newBoxMap } from '../shared/pageDoc.ts';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';
import { collabClient, synced, waitFor } from './helpers/collab.ts';

let app: TestApp;
let u: TestUser;
let sec: string;
let token: string;
const tokens = new Map<string, { userId: string; scopes: string[]; clientId: string; clientName: string }>();

before(async () => {
  app = await startTestApp();
  const { setMcpTokenVerifier } = await import('../server/mcp/index.ts');
  setMcpTokenVerifier(async (t) => (tokens.get(t) ?? null) as never);
  u = await app.signUp('Boxes');
  sec = (await app.call('GET', `/workspaces/${u.wsId}/tree`, u.token)).data.sections[0].id;
  token = `tok-${u.user.id}`;
  tokens.set(token, { userId: u.user.id, scopes: ['notes:read', 'notes:write'], clientId: 'c', clientName: 'Test AI' });
});
after(() => app.close());

async function call(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${app.origin}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const data = await res.json();
  const r = data.result as { content: { text: string }[]; isError?: boolean };
  assert.equal(r.isError ?? false, false, r.content[0].text);
  return r.content[0].text;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = async (name: string, args: Record<string, unknown>): Promise<any> => JSON.parse(await call(name, args));

const para = (text: string) => {
  const p = new Y.XmlElement('paragraph');
  if (text) p.insert(0, [new Y.XmlText(text)]);
  return p;
};
const plain = (f: Y.XmlFragment) => f.toArray().map((n) => (n as Y.XmlElement).toArray().map((t) => (t as Y.XmlText).toString()).join('')).join('|');

/** A doc with `default` text and the given boxes (id → paragraphs). */
function legacyDoc(defaultText: string[], boxes: Record<string, string[]>) {
  const d = new Y.Doc();
  d.getXmlFragment('default').insert(0, defaultText.map(para));
  let y = 0;
  for (const [id, lines] of Object.entries(boxes)) {
    d.getXmlFragment(boxField(id)).insert(0, lines.map(para));
    d.getMap(BOXES_KEY).set(id, newBoxMap({ x: 0, y, w: 600, z: 1, wide: y === 0 }));
    y += 200;
  }
  return d;
}

/** A stored page with this doc and kind. */
async function storedPage(title: string, doc: Y.Doc, kind: 'canvas' | 'document' = 'canvas') {
  const pageId = (await app.call('POST', `/sections/${sec}/pages`, u.token, { title })).data.id as string;
  const { db } = await import('../server/db.ts');
  db.prepare('UPDATE pages SET ydoc = ?, kind = ? WHERE id = ?').run(Buffer.from(Y.encodeStateAsUpdate(doc)), kind, pageId);
  return pageId;
}

async function stored(pageId: string) {
  const { pageDocState } = await import('../server/collab.ts');
  const d = new Y.Doc();
  Y.applyUpdate(d, pageDocState(pageId)!);
  return d;
}

let n = 0;
const ids = () => `new${++n}`;

test('adoptDefaultContent: into an empty first box, before a full one, or a new box; idempotent', () => {
  const empty = legacyDoc(['Old a', 'Old b'], { b1: [] });
  assert.equal(adoptDefaultContent(empty, ids), 'b1');
  assert.equal(plain(empty.getXmlFragment(boxField('b1'))), 'Old a|Old b');
  assert.equal(empty.getXmlFragment('default').length, 0);
  const sv = Y.encodeStateVector(empty);
  assert.equal(adoptDefaultContent(empty, ids), null, 'second run does nothing');
  assert.deepEqual(Y.encodeStateVector(empty), sv, 'and writes nothing');

  const full = legacyDoc(['Old'], { top: ['Mine'], lower: ['Other'] });
  assert.equal(adoptDefaultContent(full, ids), 'top');
  assert.equal(plain(full.getXmlFragment(boxField('top'))), 'Old|Mine');
  assert.equal(plain(full.getXmlFragment(boxField('lower'))), 'Other');

  const none = legacyDoc(['Lonely'], {});
  const id = adoptDefaultContent(none, ids)!;
  assert.deepEqual(boxGeoms(none).map((b) => b.id), [id]);
  assert.equal(plain(none.getXmlFragment(boxField(id))), 'Lonely');

  const blank = legacyDoc([''], { b: [] });
  assert.equal(adoptDefaultContent(blank, ids), null, 'an empty paragraph is not text');
});

test('canvas page with an empty box plus default text: read_page moves it and reports the real box; version kept', async () => {
  const pageId = await storedPage('To talk about', legacyDoc(['Agenda item'], { b1: [] }));
  const text = await call('read_page', { page_id: pageId });
  assert.match(text, /<!-- box: b1 -->\nAgenda item/);
  assert.doesNotMatch(text, /box: default/);
  const d = await stored(pageId);
  assert.ok(fragmentIsEmpty(d.getXmlFragment('default')));
  assert.equal(plain(d.getXmlFragment(boxField('b1'))), 'Agenda item');
  const versions = (await app.call('GET', `/pages/${pageId}/versions`, u.token)).data as unknown[];
  assert.ok(versions.length >= 1, 'the page as it was is in Version history');

  // An old caller that still says "default" writes into that real box.
  const r = await json('replace_box_content', { page_id: pageId, box_id: 'default', content: 'Rewritten' });
  assert.equal(r.box_id, 'b1');
  const after = await stored(pageId);
  assert.equal(plain(after.getXmlFragment(boxField('b1'))), 'Rewritten');
  assert.equal(after.getXmlFragment('default').length, 0);
});

test('canvas page: the next write migrates default text, never loses it; append to "default" goes to the first box', async () => {
  const pageId = await storedPage('Write first', legacyDoc(['Keep this'], { b1: [] }));
  const added = await json('append_box', { page_id: pageId, content: 'Below' });
  assert.equal(added.new_box, true);
  const d = await stored(pageId);
  assert.ok(fragmentIsEmpty(d.getXmlFragment('default')));
  assert.equal(plain(d.getXmlFragment(boxField('b1'))), 'Keep this');
  assert.equal(plain(d.getXmlFragment(boxField(added.box_id))), 'Below');

  const more = await json('append_box', { page_id: pageId, box_id: 'default', content: 'More' });
  assert.equal(more.box_id, 'b1');
  assert.equal(more.new_box, false);
  assert.equal(plain((await stored(pageId)).getXmlFragment(boxField('b1'))), 'Keep this|More');

  // A task on a canvas page with only default text lands in a real box too.
  const lone = await storedPage('Tasks only', legacyDoc(['Notes'], {}));
  await json('create_task', { page_id: lone, title: 'Call Sam' });
  const t = await stored(lone);
  const [box] = boxGeoms(t);
  assert.ok(box, 'a box was made');
  assert.ok(fragmentIsEmpty(t.getXmlFragment('default')));
  assert.match(t.getXmlFragment(boxField(box.id)).toString(), /Notes[\s\S]*taskref/i);
});

test('canvas page opened in an editor: the text moves into a box once, live', async () => {
  const pageId = await storedPage('Opened', legacyDoc(['Seen now'], { b1: [] }));
  const editor = collabClient(app, pageId, u.token);
  await synced(editor);
  await waitFor(() => plain(editor.doc.getXmlFragment(boxField('b1'))) === 'Seen now', 3000, 'moved on open');
  assert.equal(editor.doc.getXmlFragment('default').length, 0);
  editor.destroy();
});

test('classic (document) page: default stays where it is; reads and writes use it', async () => {
  const pageId = await storedPage('Classic', legacyDoc(['Plain text'], {}), 'document');
  assert.match(await call('read_page', { page_id: pageId }), /<!-- box: default -->\nPlain text/);
  const added = await json('append_box', { page_id: pageId, content: 'Added' });
  assert.equal(added.box_id, 'default');
  assert.equal(added.new_box, false);
  await json('replace_box_content', { page_id: pageId, box_id: 'default', content: 'Replaced' });
  const d = await stored(pageId);
  assert.equal(plain(d.getXmlFragment('default')), 'Replaced');
  assert.equal(boxGeoms(d).length, 0, 'no boxes made');
});

test('new page: content goes into a real box; a blank page written as "default" gets one too', async () => {
  const made = await json('create_page', { section_id: sec, title: 'Fresh', content: 'Hello' });
  assert.equal(made.box_id, 'first');
  const d = await stored(made.page_id);
  assert.equal(plain(d.getXmlFragment(boxField('first'))), 'Hello');
  assert.equal(d.getXmlFragment('default').length, 0);

  const blank = await json('create_page', { section_id: sec, title: 'Blank' });
  const w = await json('replace_box_content', { page_id: blank.page_id, box_id: 'default', content: 'Typed' });
  assert.equal(w.box_id, 'first');
  const b = await stored(blank.page_id);
  assert.deepEqual(boxGeoms(b).map((x) => x.id), ['first']);
  assert.equal(plain(b.getXmlFragment(boxField('first'))), 'Typed');
  assert.match(await call('read_page', { page_id: blank.page_id }), /<!-- box: first -->/);
});
