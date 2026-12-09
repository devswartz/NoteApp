// Workspace search matches the same rows on SQLite (FTS5 porter unicode61) and Postgres (tsvector, config nv_porter in
// server/migrations/pg/000-sqlite-compat.sql). CI runs this file on both engines with the same expectations: stop
// words kept, one-letter and prefix queries, Porter stemming, accents folded, terms with punctuation, and a LIMIT
// that cuts a deterministic answer.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp, type TestUser } from './helpers/app.ts';

let app: TestApp;
let u: TestUser;
const titles = [
  'The church choir',
  'Chunky soup',
  'A run to the café',
  'Running late',
  'The runner',
  'News of the week',
  'It has keys',
  'Generously given',
  'This is it',
  'Release 1.5.59 notes',
  'Mail ops@example.org',
  'To do: buy milk',
];
before(async () => {
  app = await startTestApp();
  u = await app.signUp('Sergio Search');
  for (const title of titles) await app.call('POST', `/workspaces/${u.wsId}/tasks`, u.token, { title });
});
after(() => app.close());

const hits = async (q: string, limit?: number) => {
  const r = await app.call('GET', `/workspaces/${u.wsId}/search?q=${encodeURIComponent(q)}${limit ? `&limit=${limit}` : ''}`, u.token);
  assert.equal(r.status, 200);
  // Only this test's tasks (a new workspace also holds starter tasks).
  return (r.data.tasks as { title: string }[]).map((t) => t.title).filter((t) => titles.includes(t)).sort();
};

test('stop words and one-letter queries match like FTS5 (nothing dropped, prefix)', async () => {
  assert.deepEqual(await hits('the'), ['A run to the café', 'News of the week', 'The church choir', 'The runner']);
  // "a"* finds every word starting with a
  assert.deepEqual(await hits('a'), ['A run to the café']);
  assert.deepEqual(await hits('to do'), ['To do: buy milk']);
});

test('prefixes as you type, stemmed like Porter', async () => {
  assert.deepEqual(await hits('chu'), ['Chunky soup', 'The church choir']);
  // run, running, runner (Porter keeps "runner"), not "ran"
  assert.deepEqual(await hits('running'), ['A run to the café', 'Running late', 'The runner']);
  // Porter (not Porter2): "news" → new, "has" → ha, "generously" → gener
  assert.deepEqual(await hits('new'), ['News of the week']);
  assert.deepEqual(await hits('has'), ['It has keys']);
  assert.deepEqual(await hits('key'), ['It has keys']);
  assert.deepEqual(await hits('general'), ['Generously given']);
});

test('accents fold both ways', async () => {
  assert.deepEqual(await hits('cafe'), ['A run to the café']);
  assert.deepEqual(await hits('café'), ['A run to the café']);
});

test('two-letter words and terms with punctuation', async () => {
  assert.ok((await hits('is')).includes('This is it'));
  assert.deepEqual(await hits('1.5.59'), ['Release 1.5.59 notes']);
  assert.deepEqual(await hits('ops@example.org'), ['Mail ops@example.org']);
});

test('a LIMIT cuts a deterministic answer', async () => {
  const a = await app.call('GET', `/workspaces/${u.wsId}/search?q=t&limit=3`, u.token);
  const b = await app.call('GET', `/workspaces/${u.wsId}/search?q=t&limit=3`, u.token);
  assert.equal(a.data.tasks.length, 3);
  assert.deepEqual(a.data.tasks, b.data.tasks);
});
