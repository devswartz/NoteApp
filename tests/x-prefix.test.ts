// Combined-app plan N1: /x/<app>/* reaches the per-app backends, so it is not part of the SPA.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SPA_FALLBACK } from '../server/app.ts';

test('SPA fallback skips /x/ but still serves app pages', () => {
  for (const p of ['/x', '/x/', '/x/files/api/list', '/x/files/sync']) assert.equal(SPA_FALLBACK.test(p), false, p);
  for (const p of ['/', '/w/abc/files/folder', '/xylophone', '/w/x/notes', '/flow/x']) assert.equal(SPA_FALLBACK.test(p), true, p);
  for (const p of ['/api/x', '/mcp', '/s/abc']) assert.equal(SPA_FALLBACK.test(p), false, p);
});

test('service worker lets /x/ requests through untouched', () => {
  const sw = fs.readFileSync(new URL('../src/sw/sw.template.js', import.meta.url), 'utf8');
  const guard = sw.indexOf("p.startsWith('/x/')");
  assert.ok(guard > 0, 'has a /x/ guard');
  assert.ok(guard < sw.indexOf("req.mode === 'navigate'"), 'guard comes before navigation fallback');
  assert.ok(guard < sw.indexOf("caches.match(req"), 'guard comes before shell caching');
});

import { enabledModules } from '../src/modules/registry.ts';

test('Files module: off by default, on with the flag, never in native shells', () => {
  assert.deepEqual(enabledModules('web', () => false), []);
  assert.deepEqual(enabledModules('web', (n) => n === 'files').map((m) => m.id), ['files']);
  assert.deepEqual(enabledModules('tauri', () => true), []);
  assert.deepEqual(enabledModules('capacitor', () => true), []);
});

test('styles.css element resets and .ProseMirror rules do not reach into .suite-module (plan N2)', () => {
  const css = fs.readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  for (const bare of [/^button \{/m, /^a \{/m, /^code \{/m, /^mark \{/m, /^::placeholder/m, /^::selection/m, /^:focus-visible \{/m, /^input,$/m])
    assert.equal(bare.test(css), false, String(bare));
  assert.equal(/\.ProseMirror(?![-\w:])/.test(css.replace(/\.ProseMirror:where\(:not\(\.suite-module \.ProseMirror\)\)/g, '')), false, 'unscoped .ProseMirror');
});
