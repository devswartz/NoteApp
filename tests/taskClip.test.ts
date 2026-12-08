// The task clipboard payload (src/lib/taskClip.ts) and where a paste in a note goes (src/editor/taskClipboard.ts):
// task-model.md §3, phase 3.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { JSONContent } from '@tiptap/core';
import {
  TASK_CLIP_ATTR,
  dueLabel,
  fragmentTaskIds,
  hasContent,
  makePayload,
  parsePayload,
  payloadFromHtml,
  payloadHtml,
  payloadText,
  taskUrl,
  topIds,
  withoutTaskLines,
} from '../src/lib/taskClip.ts';

const origin = { server: 'https://app.example', accountId: 'u1', workspaceId: 'w1' };
const p = (t: string): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
const ref = (id: string, content: JSONContent[] = []): JSONContent => ({ type: 'taskRef', attrs: { taskId: id }, ...(content.length ? { content } : {}) });

test('payload: round trip through JSON and through the HTML attribute (quotes, ampersands, angle brackets)', () => {
  const pl = makePayload('cut', [{ id: 'a', title: 'Fish & "chips" <now>', status: 'open', dueDate: '2026-12-12' }], origin, { from: { pageId: 'p1', box: 'box:b' } });
  assert.deepEqual(parsePayload(JSON.stringify(pl)), pl);
  const html = payloadHtml(pl);
  assert.ok(html.includes(TASK_CLIP_ATTR));
  assert.deepEqual(payloadFromHtml(`<meta charset="utf-8">${html}`), pl);
  assert.match(html, /Fish &amp; "chips" &lt;now&gt;/, 'the visible line is escaped');
  // A note's own serialisation as the inner HTML keeps the payload on the wrapper.
  assert.deepEqual(payloadFromHtml(payloadHtml(pl, { inner: '<p>x</p>' })), pl);
});

test('payload: anything else is not ours', () => {
  assert.equal(parsePayload('nope'), null);
  assert.equal(parsePayload(JSON.stringify({ v: 2, op: 'cut', tasks: [{ id: 'a' }] })), null);
  assert.equal(parsePayload(JSON.stringify({ v: 1, op: 'move', tasks: [{ id: 'a' }] })), null);
  assert.equal(parsePayload(JSON.stringify({ v: 1, op: 'copy', tasks: [] })), null);
  assert.equal(payloadFromHtml('<ul><li>x</li></ul>'), null);
});

test('plain text for other apps: "- [ ] Title (due 12 Dec)", notes and subtasks indented', () => {
  assert.equal(dueLabel('2026-12-12'), '12 Dec');
  assert.equal(dueLabel('2026-01-03', '09:30'), '3 Jan 09:30');
  assert.equal(dueLabel(null), '');
  const pl = makePayload(
    'copy',
    [
      { id: 'a', title: 'Plan', status: 'open', dueDate: '2026-12-12', notes: [p('a note'), ref('b'), { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p('tick')] }] }] },
      { id: 'b', title: 'Sub', status: 'done', parentId: 'a' },
      { id: 'c', title: 'Other', status: 'open' },
    ],
    origin,
  );
  assert.equal(payloadText(pl), ['- [ ] Plan (due 12 Dec)', '  a note', '  - [x] Sub', '  - [x] tick', '- [ ] Other'].join('\n'));
  assert.deepEqual(topIds(pl), ['a', 'c'], 'a listed subtask goes with its parent');
});

test('links: an HTML list of app links to each task', () => {
  const pl = makePayload('link', [{ id: 't 1', title: 'Call', status: 'open' }], origin);
  assert.equal(taskUrl('https://app.example/', 'w1', 't 1'), 'https://app.example/w/w1/tasks/all?task=t%201');
  assert.match(payloadHtml(pl, { base: 'https://app.example' }), /<a href="https:\/\/app\.example\/w\/w1\/tasks\/all\?task=t%201">Call<\/a>/);
});

test('fragments: task lines found (top-level first), text around them kept without them', () => {
  const frag = [p('before'), ref('a', [p('n'), ref('b')]), { type: 'bulletList', content: [{ type: 'listItem', content: [p('x')] }] }, ref('c')];
  assert.deepEqual(fragmentTaskIds(frag), { top: ['a', 'c'], all: ['a', 'b', 'c'] });
  const rest = withoutTaskLines(frag);
  assert.deepEqual(rest.map((n) => n.type), ['paragraph', 'bulletList']);
  assert.equal(hasContent(rest), true);
  assert.equal(hasContent(withoutTaskLines([ref('a'), { type: 'paragraph' }])), false);
});
