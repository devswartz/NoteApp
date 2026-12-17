// /open/<app>/<coreOrgId>#… resolver and the sign-in hash round trip (src/openLink.ts, src/pages/OpenLink.tsx).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveOpen, splitReturn, stashReturnHash, takeReturnHash } from '../src/openLink.ts';
import { modulePath } from '../src/modules/registry.ts';

const ORG = '0b7d6c1e-4f6a-4c55-9a51-2f0f3b1c9e01';
const wss = [{ id: 'w1' }, { id: 'w2', orgId: ORG.toUpperCase() }];

function mem() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
}

test('a matching core org goes to /w/<wsId>/<app> with the same hash', () => {
  assert.deepEqual(resolveOpen('docs', ORG, '#/doc/abc', wss), { kind: 'go', to: '/w/w2/docs#/doc/abc' });
  assert.deepEqual(resolveOpen('sheets', ORG, '', wss), { kind: 'go', to: '/w/w2/sheets' });
});

// Docs (@suite-app/docs-web) takes the #/doc/<id> it was opened with off the URL and moves to its own route,
// /w/<wsId>/docs/doc/<id> (its in-app links use that form too). That path form has to open the same doc when it is
// loaded cold: the host hands the module the path below basePath, and the module reads the doc id from it.
test('a docs link ends on /w/<wsId>/docs/doc/<id>, which opens that doc', async () => {
  const { docIdOf } = await import('@suite-app/docs-web');
  const to = resolveOpen('docs', ORG, '#/doc/abc123', wss);
  assert.deepEqual(to, { kind: 'go', to: '/w/w2/docs#/doc/abc123' });
  assert.equal(modulePath('/w/w2/docs/doc/abc123', '/w/w2/docs'), '/doc/abc123');
  assert.equal(docIdOf(modulePath('/w/w2/docs/doc/abc123', '/w/w2/docs')), 'abc123');
  assert.equal(docIdOf(modulePath('/w/w2/docs', '/w/w2/docs')), null, 'the list');
  // Signed out on the path form: no hash to keep, the whole path goes back after sign-in.
  assert.deepEqual(splitReturn('/w/w2/docs/doc/abc123'), { back: '/w/w2/docs/doc/abc123', hash: '' });
});

test('unknown app, and no workspace for the org', () => {
  assert.deepEqual(resolveOpen('mail', ORG, '#/x', wss), { kind: 'unknown-app' });
  assert.deepEqual(resolveOpen('files', '11111111-1111-1111-1111-111111111111', '#/x', wss), { kind: 'no-access' });
  assert.deepEqual(resolveOpen('files', '', '', wss), { kind: 'no-access' });
});

test('splitReturn keeps path+search for the server and the hash for the client', () => {
  assert.deepEqual(splitReturn(`/open/docs/${ORG}#/doc/1`), { back: `/open/docs/${ORG}`, hash: '#/doc/1' });
  assert.deepEqual(splitReturn('/w/w1/files?a=1#/f/2'), { back: '/w/w1/files?a=1', hash: '#/f/2' });
  assert.deepEqual(splitReturn('/flow'), { back: '/flow', hash: '' });
  for (const bad of [undefined, 5, '', 'https://evil.example', '//evil.example', '/\\evil', '/login']) assert.equal(splitReturn(bad), null);
});

test('the stashed hash comes back once, for the same page only, and not when old', () => {
  const s = mem();
  stashReturnHash('/open/docs/o', '#/doc/1', s, 1000);
  assert.equal(takeReturnHash('/other', s, 2000), null, 'another page');
  stashReturnHash('/open/docs/o', '#/doc/1', s, 1000);
  assert.equal(takeReturnHash('/open/docs/o', s, 2000), '#/doc/1');
  assert.equal(takeReturnHash('/open/docs/o', s, 2000), null, 'only once');
  stashReturnHash('/open/docs/o', '#/doc/1', s, 1000);
  assert.equal(takeReturnHash('/open/docs/o', s, 1000 + 2 * 60 * 60 * 1000), null, 'too old');
  stashReturnHash('/a', '#x', s, 1000);
  stashReturnHash('/a', '', s, 1000);
  assert.equal(takeReturnHash('/a', s, 1001), null, 'a later sign-in without a hash clears it');
});
