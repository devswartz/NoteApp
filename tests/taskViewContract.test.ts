// The shared task-view cases (tests/contracts/task-views.json) against the web's rules and the server's saved-view
// matcher. The Apple, Windows and Android apps run the same file (branch rewrite/native).
// The web decides: UPDATE_TASK_CASES=1 rewrites every "expect" with what the web does now. Read the diff afterwards.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { after, mock, test } from 'node:test';
import { sectionAncestry } from '../shared/sections.ts';
import type { Tag, TaskViewQuery, Team } from '../shared/types.ts';
import { matchName, viewMatcher } from '../shared/taskViewMatch.ts';
import { CASES_FILE, formatCases, readCases, tasksOf, webAnswer, type TaskViewCase } from './contracts/taskViewCases.ts';

const file = readCases();
const update = process.env.UPDATE_TASK_CASES === '1';
const homeZone = process.env.TZ;
const setZone = (tz: string | undefined) => {
  if (tz === undefined) delete process.env.TZ;
  else process.env.TZ = tz;
};
after(() => setZone(homeZone));

/** Run with the clock at the case's moment, in its zone. */
function atCaseTime<T>(c: TaskViewCase, run: () => T): T {
  setZone(c.zone);
  mock.timers.enable({ apis: ['Date'], now: new Date(c.now) });
  try {
    // A platform that ignored TZ would test the machine's zone instead of the case's.
    assert.equal(Intl.DateTimeFormat().resolvedOptions().timeZone, c.zone);
    return run();
  } finally {
    mock.timers.reset();
    setZone(homeZone);
  }
}

if (update) {
  for (const c of file.cases) c.expect = atCaseTime(c, () => webAnswer(file, c));
  writeFileSync(CASES_FILE, formatCases(file));
}

test('task-view cases: unique ids, the fixed layout', () => {
  assert.equal(new Set(file.cases.map((c) => c.id)).size, file.cases.length);
  assert.equal(readFileSync(CASES_FILE, 'utf8').replaceAll('\r\n', '\n'), formatCases(file), 'run UPDATE_TASK_CASES=1 (see tests/contracts/README.md)');
});

for (const c of file.cases) {
  test(`web, ${c.id}: ${c.rule}`, () => {
    assert.deepEqual(atCaseTime(c, () => webAnswer(file, c)), c.expect);
  });

  // The server answers "is this task in the view?" only: no order, no groups, and a subtask is always listed itself.
  test(`server, ${c.id}`, () => {
    const tasks = tasksOf(file, c);
    const tags = file.world.tags as unknown as Tag[];
    const teams = file.world.teams as unknown as Team[];
    const tag = (id: string) => tags.find((x) => x.id === id);
    const team = (id: string) => teams.find((x) => x.id === id);
    const place = (pageId: string) => {
      const page = file.world.pages.find((p) => p.id === pageId);
      const section = file.world.sections.find((s) => s.id === page?.sectionId);
      return section && { notebookId: section.notebookId, sectionIds: sectionAncestry(file.world.sections, section.id).map((s) => s.id) };
    };
    const got = atCaseTime(c, () => {
      const matches = viewMatcher(c.view as unknown as TaskViewQuery, {
        me: file.world.me,
        zone: c.zone,
        place,
        tagName: (id) => (tag(id) ? matchName(tag(id)!.name) : undefined),
        team: (id) => (team(id) ? { name: matchName(team(id)!.name), parentId: team(id)!.parentId } : undefined),
      });
      return tasks.filter(matches).map((t) => t.id);
    });
    const listed = new Set([...c.expect.groups.flatMap((g) => g.ids), ...(c.expect.completed ?? [])]);
    const underParent = (id: string) => {
      const t = tasks.find((x) => x.id === id)!;
      return !!t.parentId && !t.dueDate && listed.has(t.parentId);
    };
    const same = () => assert.deepEqual(got.filter((id) => !underParent(id)).sort(), [...listed].sort());
    if (c.differs?.server) assert.throws(same, 'the server now matches the web: remove "differs.server" from the case');
    else same();
  });
}
