// Remember the last place per workspace and user (src/components/shell/wsMemory.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchMemory, resolveNotes, viewFor, wsKey, type Existence } from '../src/components/shell/wsMemory.ts';

const has = (pages: string[], sections: string[], notebooks: string[]): Existence => ({
  page: (id) => pages.includes(id),
  section: (id) => sections.includes(id),
  notebook: (id) => notebooks.includes(id),
});

test('keys are per user and workspace', () => {
  assert.notEqual(wsKey('u1', 'a'), wsKey('u2', 'a'));
  assert.notEqual(wsKey('u1', 'a'), wsKey('u1', 'b'));
});

test('the remembered page is reopened while it exists', () => {
  const mem = { notes: '/w/a/p/p1', sec: 's1', nb: 'n1' };
  assert.deepEqual(resolveNotes(mem, 'a', has(['p1'], ['s1'], ['n1'])), { kind: 'path', path: '/w/a/p/p1' });
});

test('a deleted page falls back to its section, then its notebook, then nothing', () => {
  const mem = { notes: '/w/a/p/gone', sec: 's1', nb: 'n1' };
  assert.deepEqual(resolveNotes(mem, 'a', has([], ['s1'], ['n1'])), { kind: 'section', id: 's1' });
  assert.deepEqual(resolveNotes(mem, 'a', has([], [], ['n1'])), { kind: 'notebook', id: 'n1' });
  assert.equal(resolveNotes(mem, 'a', has([], [], [])), undefined);
});

test('nothing remembered, or a path from another workspace, gives the default', () => {
  assert.equal(resolveNotes(undefined, 'a', has([], [], [])), undefined);
  assert.equal(resolveNotes({ notes: '/w/b/p/p1' }, 'a', has(['p1'], [], [])), undefined);
});

test('a remembered section or notebook screen is kept while it exists', () => {
  assert.deepEqual(resolveNotes({ notes: '/w/a/notes?sec=s1' }, 'a', has([], ['s1'], [])), { kind: 'path', path: '/w/a/notes?sec=s1' });
  assert.equal(resolveNotes({ notes: '/w/a/notes?nb=n9' }, 'a', has([], [], [])), undefined);
});

test('each workspace keeps its own view; the device view is the fallback', () => {
  assert.equal(viewFor({ view: 'tasks' }, 'notes'), 'tasks');
  assert.equal(viewFor(undefined, 'notes'), 'notes');
  assert.equal(viewFor({}, undefined), undefined);
});

test('patchMemory merges per key and keeps identity when unchanged', () => {
  const a = patchMemory({}, 'u:a', { view: 'notes', notes: '/w/a/p/1' });
  const b = patchMemory(a, 'u:b', { view: 'tasks' });
  assert.equal(b['u:a'].view, 'notes');
  assert.equal(b['u:b'].view, 'tasks');
  assert.equal(patchMemory(b, 'u:a', { view: 'notes' }), b);
});
