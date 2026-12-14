// scripts/store-screenshots.mjs: the committed PNGs map to the right display types with accepted sizes, and a version
// that isn't editable is refused before any write (it must never touch a review submission).
import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain .mjs script without types
import { localSets, replaceScreenshots } from '../scripts/store-screenshots.mjs';

test('committed iOS screenshots map to APP_IPHONE_67 / APP_IPHONE_61 / APP_IPAD_PRO_3GEN_129', () => {
  const sets = localSets('IOS');
  assert.deepEqual(
    sets.map((s: { type: string }) => s.type),
    ['APP_IPHONE_67', 'APP_IPHONE_61', 'APP_IPAD_PRO_3GEN_129'],
  );
  for (const s of sets) {
    assert.ok(s.files.length >= 1 && s.files.length <= 10);
    const names = s.files.map((f: { name: string }) => f.name);
    assert.deepEqual(names, [...names].sort(), 'file name order is the upload order');
    for (const f of s.files) assert.match(f.md5, /^[0-9a-f]{32}$/);
  }
});

test('committed Mac screenshots map to APP_DESKTOP', () => {
  const sets = localSets('MAC_OS');
  assert.equal(sets.length, 1);
  assert.equal(sets[0].type, 'APP_DESKTOP');
});

for (const state of ['WAITING_FOR_REVIEW', 'IN_REVIEW', 'PENDING_DEVELOPER_RELEASE', 'READY_FOR_DISTRIBUTION']) {
  test(`a version ${state} is refused without any request`, async () => {
    const calls: string[] = [];
    const api = async (method: string, path: string) => {
      calls.push(`${method} ${path}`);
      return { data: [] };
    };
    const all = async (path: string) => {
      calls.push(`GET ${path}`);
      return [];
    };
    await assert.rejects(
      replaceScreenshots({
        api,
        all,
        app: { id: 'app' },
        version: { id: 'v', attributes: { versionString: '1.5.88', appVersionState: state } },
        platform: 'IOS',
      }),
      /doesn't allow screenshot changes.*never removes a version from review/s,
    );
    assert.deepEqual(calls, []);
  });
}

test('an editable version: old screenshots deleted, new ones reserved in order, set reordered (dry run makes no writes)', async () => {
  const writes: string[] = [];
  const api = async (method: string, path: string) => {
    if (method !== 'GET') writes.push(`${method} ${path.split('?')[0]}`);
    return { data: { id: 'x', attributes: { primaryLocale: 'en-US' } } };
  };
  const all = async (path: string) => {
    if (path.includes('/appStoreVersionLocalizations?')) return [{ id: 'loc', attributes: { locale: 'en-US' } }];
    if (path.includes('/appScreenshotSets?')) return [{ id: 'set67', attributes: { screenshotDisplayType: 'APP_IPHONE_67' } }];
    if (path.startsWith('/v1/appScreenshotSets/set67/appScreenshots')) {
      return [{ id: 'old1', attributes: { sourceFileChecksum: 'nope', assetDeliveryState: { state: 'COMPLETE' } } }];
    }
    return [];
  };
  const result = await replaceScreenshots({
    api,
    all,
    dry: true,
    app: { id: 'app' },
    version: { id: 'v', attributes: { versionString: '1.5.88', appVersionState: 'PREPARE_FOR_SUBMISSION' } },
    platform: 'IOS',
  });
  assert.match(result, /APP_IPHONE_67 \d+ replaced/);
  // In a dry run api() itself only logs writes; here the fake records them: delete the old one, create the missing sets.
  assert.ok(writes.includes('DELETE /v1/appScreenshots/old1'));
  assert.equal(writes.filter((w) => w === 'POST /v1/appScreenshotSets').length, 2);
  assert.ok(!writes.some((w) => /reviewSubmission|appStoreVersionSubmission/.test(w)));
});
