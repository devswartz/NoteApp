// The undo history of batch task edits (src/store/taskHistory.ts) and its place in a page's undo (src/editor/pageUndo.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as Y from 'yjs';
import { ActionHistory } from '../src/store/taskHistory.ts';
import { PageUndo } from '../src/editor/pageUndo.ts';

const log: string[] = [];
const step = (name: string) => ({ undo: () => void log.push(`undo ${name}`), redo: () => void log.push(`redo ${name}`) });

test('a batch is one step: undo takes it back, redo re-applies it, a new action ends redo', () => {
  log.length = 0;
  const h = new ActionHistory();
  h.record(step('a'), 'p');
  h.record(step('b'), 'p');
  assert.equal(h.undo('p'), true);
  assert.equal(h.redo('p'), true);
  assert.equal(h.undo('p'), true);
  h.record(step('c'), 'p');
  assert.equal(h.redo('p'), false);
  assert.equal(h.undo('p'), true);
  assert.equal(h.undo('p'), true);
  assert.equal(h.undo('p'), false);
  assert.deepEqual(log, ['undo b', 'redo b', 'undo b', 'undo c', 'undo a']);
});

test('steps belong to where they were made', () => {
  log.length = 0;
  const h = new ActionHistory();
  h.record(step('page'), 'p');
  h.record(step('list'), 'tasks');
  assert.equal(h.undo('p'), true);
  assert.deepEqual(log, ['undo page']);
  h.clear('p');
  assert.equal(h.redo('p'), false);
  assert.equal(h.undo('tasks'), true);
});

test("a toast's Undo takes back its own step, once", () => {
  log.length = 0;
  const h = new ActionHistory();
  const a = h.record(step('a'), 'p');
  const b = h.record(step('b'), 'p');
  h.undoEntry(a); // not the latest: taken back, and nothing left to redo of it
  h.undoEntry(a);
  h.undoEntry(b); // the latest: a normal undo
  h.undoEntry(b);
  assert.equal(h.redo('p'), true);
  assert.equal(h.undo('p'), true);
  assert.deepEqual(log, ['undo a', 'undo b', 'redo b', 'undo b']);
});

test('a redo asked for while the undo is still going waits for it', async () => {
  const order: string[] = [];
  let finish!: () => void;
  const h = new ActionHistory();
  h.record(
    {
      undo: () => new Promise<void>((r) => (finish = r)).then(() => void order.push('undone')),
      redo: () => void order.push('redone'),
    },
    'p',
  );
  h.undo('p');
  h.redo('p');
  assert.deepEqual(order, []);
  finish();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(order, ['undone', 'redone']);
});

test('on a page, task steps and text changes undo in the order they were made', () => {
  log.length = 0;
  const doc = new Y.Doc();
  const text = doc.getText('t');
  const um = new Y.UndoManager(text, { captureTimeout: 10_000 });
  const page = new PageUndo();
  page.add({ manager: () => um });
  const h = new ActionHistory();
  page.addActions(h, 'p');

  text.insert(0, 'one');
  h.record(step('batch'), 'p');
  text.insert(3, ' two'); // a step of its own, though typed within the capture time

  assert.equal(page.undo(), true);
  assert.equal(text.toString(), 'one');
  assert.deepEqual(log, []);
  assert.equal(page.undo(), true);
  assert.deepEqual(log, ['undo batch']);
  assert.equal(text.toString(), 'one');
  assert.equal(page.undo(), true);
  assert.equal(text.toString(), '');
  assert.equal(page.canUndo(), false);

  assert.equal(page.redo(), true);
  assert.equal(text.toString(), 'one');
  assert.equal(page.redo(), true);
  assert.deepEqual(log, ['undo batch', 'redo batch']);
  assert.equal(page.redo(), true);
  assert.equal(text.toString(), 'one two');
  assert.equal(page.canRedo(), false);
});

test('a new change on either side ends redo on the other', () => {
  const doc = new Y.Doc();
  const text = doc.getText('t');
  const um = new Y.UndoManager(text, { captureTimeout: 0 });
  const page = new PageUndo();
  page.add({ manager: () => um });
  const h = new ActionHistory();
  page.addActions(h, 'p');

  text.insert(0, 'a');
  page.undo();
  h.record(step('batch'), 'p'); // ends the text redo
  assert.equal(page.canRedo(), false);

  page.undo();
  assert.equal(page.canRedo(), true);
  text.insert(0, 'b'); // ends the task redo
  assert.equal(page.canRedo(), false);
  page.dispose();
  assert.equal(h.top('undo', 'p'), undefined);
});
