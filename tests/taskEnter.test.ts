// Enter on a task line: which settings the next task inherits (src/editor/taskEnter.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { enterCopySettings } from '../src/editor/taskEnter.ts';
import type { Task } from '../shared/types.ts';

const prev = {
  id: 't1', title: 'Call Sam', description: 'notes', status: 'done', priority: 2, dueDate: '2020-01-05', dueTime: '09:30',
  recurrence: 'daily', reminderAt: '2020-01-05T08:00:00Z', assigneeId: 'u2', teamId: 'tm1', tagIds: ['g1', 'g2'], parentId: null,
} as unknown as Task;
const known = { members: [{ id: 'u1' }, { id: 'u2' }], tags: [{ id: 'g1' }, { id: 'g2' }], teams: [{ id: 'tm1' }] };

test('copies assignee, tags, team, priority, due date and time; nothing else', () => {
  assert.deepEqual(enterCopySettings(prev, known), {
    assigneeId: 'u2', tagIds: ['g1', 'g2'], teamId: 'tm1', priority: 2, dueDate: '2020-01-05', dueTime: '09:30',
  });
});

test('an assignee who left is not copied', () => {
  assert.equal(enterCopySettings(prev, { ...known, members: [{ id: 'u1' }] }).assigneeId, null);
});

test('an unassigned task stays unassigned (not me)', () => {
  assert.equal(enterCopySettings({ ...prev, assigneeId: null }, known).assigneeId, null);
});

test('deleted tags and teams are dropped', () => {
  const p = enterCopySettings(prev, { ...known, tags: [{ id: 'g2' }], teams: [] });
  assert.deepEqual(p.tagIds, ['g2']);
  assert.equal(p.teamId, null);
});

test('previous task unknown: nothing to copy', () => {
  assert.deepEqual(enterCopySettings(undefined, known), {});
});
