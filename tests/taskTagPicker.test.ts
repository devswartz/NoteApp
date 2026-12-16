import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Every string of the picker is in the catalog (no component builds are run in unit tests).
const en = JSON.parse(readFileSync(new URL('../src/i18n/en.json', import.meta.url), 'utf8')) as Record<string, string>;

test('tag picker strings are in the catalog with their placeholders', () => {
  for (const k of ['tags.findOrCreate', 'tags.create', 'tags.noneYet', 'tags.add', 'tags.none', 'tags.remove', 'tags.menu', 'tags.change', 'tags.tag', 'tags.listLabel']) {
    assert.ok(en[k] && en[k] !== 'TODO', k);
  }
  assert.match(en['tags.create'], /\{name\}/);
  assert.match(en['tags.remove'], /\{name\}/);
  assert.match(en['tags.tag'], /\{name\}/);
});

test('the picker is wired into details, page task lines and Tasks rows', () => {
  const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
  assert.match(read('src/components/TaskDetail.tsx'), /<TagsField /);
  assert.match(read('src/editor/TaskRef.tsx'), /tags\.menu/);
  assert.match(read('src/components/TaskRow.tsx'), /<TaskTagsPopover /);
});
