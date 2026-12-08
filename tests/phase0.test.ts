// Phase 0 platform rules: UUIDv7 ids, the licence policy check, the string catalog, APP_NAME from config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { uuidv7, UUID_RE } from '../shared/uuid.ts';
// @ts-expect-error: plain .mjs build script without types
import { classify } from '../scripts/licences.mjs';
// @ts-expect-error: plain .mjs build script without types
import { hardCoded } from '../scripts/i18n.mjs';
import { t } from '../src/i18n/index.ts';
import en from '../src/i18n/en.json' with { type: 'json' };

test('uuidv7: version 7, RFC 9562 variant, time first, unique and ordered', () => {
  const at = Date.UTC(2026, 11, 8, 12, 0, 0);
  const id = uuidv7(at);
  assert.match(id, UUID_RE);
  assert.equal(id[14], '7');
  assert.ok('89ab'.includes(id[19]));
  assert.equal(parseInt(id.replace(/-/g, '').slice(0, 12), 16), at);
  const ids = Array.from({ length: 5000 }, () => uuidv7(at + 1));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual([...ids].sort(), ids, 'ids made in the same millisecond still sort in order');
  assert.ok(uuidv7() > id);
});

test('existing UUIDv4 ids stay valid', () => {
  assert.match(crypto.randomUUID(), UUID_RE);
});

test('licence policy: allow-list, banned list, OR picks the best, AND the worst', () => {
  assert.equal(classify('MIT'), 'allowed');
  assert.equal(classify('(MIT OR Apache-2.0)'), 'allowed');
  assert.equal(classify('MIT OR GPL-3.0-only'), 'allowed');
  assert.equal(classify('MIT AND GPL-2.0'), 'banned');
  assert.equal(classify('AGPL-3.0-or-later'), 'banned');
  assert.equal(classify('LGPL-3.0'), 'banned');
  assert.equal(classify('SSPL-1.0'), 'banned');
  assert.equal(classify('BUSL-1.1'), 'banned');
  assert.equal(classify('Elastic-2.0'), 'banned');
  assert.equal(classify('EPL-2.0'), 'unlisted');
  assert.equal(classify('Apache-2.0 WITH LLVM-exception'), 'allowed');
});

test('string catalog: t() fills placeholders and every key has English text', () => {
  assert.equal(t('about.thirdPartyCount', { count: 3 }), '3 packages');
  for (const [k, v] of Object.entries(en)) assert.ok(v && v !== 'TODO', k);
  assert.deepEqual(hardCoded('<p className="x">Hello there</p><b>{t("a.b")}</b><i title="Close me" />'), ['Hello there', 'Close me']);
});

test('the notices screen and the i18n rule have no hard-coded user-facing text', () => {
  assert.deepEqual(hardCoded(fs.readFileSync('src/components/ThirdPartyNotices.tsx', 'utf8')), []);
});

test('feature registry: keys are {app}.{feature} or {app}.{resource}.{unit}, unique, and all granted on the free plan', async () => {
  const { FEATURES, FEATURE_KEYS, freePlanValues, isFeatureKey } = await import('../shared/features.ts');
  const { MAX_UPLOAD_BYTES } = await import('../server/routes/files.ts');
  const { TRASH_DAYS } = await import('../server/trash.ts');
  const keys = FEATURES.map((f) => f.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const f of FEATURES) {
    assert.ok(isFeatureKey(f.key), f.key);
    assert.equal(f.key.split('.').length, f.kind === 'feature' ? 2 : 3, f.key);
  }
  const free = freePlanValues();
  for (const [k, v] of Object.entries(free)) assert.ok(v === true || (typeof v === 'number' && v > 0), k);
  assert.equal(FEATURE_KEYS.flow, 'notivelo.flow');
  assert.equal(free['notivelo.upload.bytes'], MAX_UPLOAD_BYTES);
  assert.equal(free['notivelo.trash.days'], TRASH_DAYS);
});
