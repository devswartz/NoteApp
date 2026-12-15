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

import { enabledModules, modulePath } from '../src/modules/registry.ts';

test('Files module: off by default, on with the flag, never in native shells', () => {
  assert.deepEqual(enabledModules('web', () => false), []);
  assert.deepEqual(enabledModules('web', (n) => n === 'files').map((m) => m.id), ['files']);
  assert.deepEqual(enabledModules('tauri', () => true), []);
  assert.deepEqual(enabledModules('capacitor', () => true), []);
});

test('ModuleProps.path is the path below basePath', () => {
  assert.equal(modulePath('/w/1/files', '/w/1/files'), '/');
  assert.equal(modulePath('/w/1/files/', '/w/1/files'), '/');
  assert.equal(modulePath('/w/1/files/doc/2', '/w/1/files'), '/doc/2');
  assert.equal(modulePath('/w/1/filesX/doc', '/w/1/files'), '/');
});

test('every vendored suite package is pinned: a sha256 in sources.json and an integrity in the lockfile', () => {
  const read = (p: string) => JSON.parse(fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8'));
  const pkg = read('package.json');
  const sources = read('vendor/suite/sources.json');
  const lock = read('package-lock.json');
  const vendored = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies } as Record<string, string>).filter(([, spec]) =>
    spec.startsWith('file:vendor/suite/'),
  );
  assert.ok(vendored.some(([name]) => name === '@suite/contracts'), '@suite/contracts comes from vendor/suite');
  for (const [name, spec] of vendored) {
    const asset = spec.slice('file:vendor/suite/'.length);
    assert.match(sources[asset]?.sha256 ?? '', /^[0-9a-f]{64}$/, `${asset}: sha256 pinned`);
    assert.match(lock.packages[`node_modules/${name}`]?.integrity ?? '', /^sha512-/, `${name}: locked`);
  }
});

test('the host takes the module contract from @suite/contracts, as types only (no local stub left)', () => {
  assert.equal(fs.existsSync(new URL('../src/modules/contract.ts', import.meta.url)), false);
  for (const f of ['registry.ts', 'ModuleHost.tsx', 'stub/FilesStub.tsx']) {
    const src = fs.readFileSync(new URL(`../src/modules/${f}`, import.meta.url), 'utf8');
    assert.match(src, /import type \{[^}]+\} from '@suite\/contracts'/, f);
    assert.doesNotMatch(src, /import \{[^}]*\} from '@suite\/contracts'/, `${f}: value import`);
  }
});

function cssFiles(dir: URL): URL[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? cssFiles(new URL(`${e.name}/`, dir)) : e.name.endsWith('.css') ? [new URL(e.name, dir)] : [],
  );
}
const noComments = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');

test('no CSS under src reaches into .suite-module through .ProseMirror or bare element selectors (plan N2)', () => {
  const files = cssFiles(new URL('../src/', import.meta.url));
  assert.ok(files.length >= 10, 'found the stylesheets');
  for (const f of files) {
    const css = noComments(fs.readFileSync(f, 'utf8'));
    const unscoped = css.replace(/\.ProseMirror:where\(:not\(\.suite-module \.ProseMirror\)\)/g, '');
    assert.equal(/\.ProseMirror(?![-\w])/.test(unscoped), false, `unscoped .ProseMirror in ${f.pathname}`);
  }
  const base = noComments(fs.readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8'));
  for (const bare of [/^button \{/m, /^a \{/m, /^code \{/m, /^mark \{/m, /^::placeholder/m, /^::selection/m, /^:focus-visible \{/m, /^input,$/m, /^select\.input \{/m, /^textarea\.feedback-text \{/m, /^ {2}h1, h2, h3 \{/m, /^ {2}\* \{/m])
    assert.equal(bare.test(base), false, String(bare));
  const tasks = noComments(fs.readFileSync(new URL('../src/styles/tasks.css', import.meta.url), 'utf8'));
  assert.equal(/button\.cal-more \{|div\.qa-foot \{/.test(tasks), false, 'tasks.css element.class rules');
  const canvas = noComments(fs.readFileSync(new URL('../src/styles/canvas.css', import.meta.url), 'utf8'));
  assert.equal(/^\[data-page-color='\w+'\] \{/m.test(canvas), false, 'canvas.css bare attribute rules');
});
