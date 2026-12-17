// Combined-app plan N1: /x/<app>/* reaches the per-app backends, so it is not part of the SPA.
import './helpers/env.ts'; // before any server module: no default data/noteapp.db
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

import { ALL_MODULES, KNOWN_MODULE_IDS, enabledModules, moduleAvailable, moduleFeature, modulePath, routedModules } from '../src/modules/registry.ts';

test('Files module: shown only where /api/health lists module:files, and only on the web', () => {
  const on = ['unified', 'feed', 'module:files'];
  assert.equal(moduleFeature('files'), 'module:files');
  // Not known yet: nothing in the navigation, and the route waits (null) instead of deciding.
  assert.deepEqual(enabledModules('web', null), []);
  assert.equal(moduleAvailable('web', null, 'files'), null);
  // Prod: the server lists no module (no SUITE_MODULES), or /api/health could not be read ([]).
  assert.deepEqual(enabledModules('web', ['unified', 'tasks2', 'feed']), []);
  assert.deepEqual(enabledModules('web', []), []);
  assert.equal(moduleAvailable('web', ['unified'], 'files'), false);
  // Near misses don't count.
  assert.deepEqual(enabledModules('web', ['files', 'module:file', 'module:files-x', 'MODULE:FILES']), []);
  // Staging: listed.
  assert.deepEqual(enabledModules('web', on).map((m) => m.id), ['files']);
  assert.equal(moduleAvailable('web', on, 'files'), true);
  // Native shells: never, whatever the server says (plan A-N8); and no route is registered there.
  for (const shell of ['tauri', 'capacitor'] as const) {
    assert.deepEqual(enabledModules(shell, on), []);
    assert.equal(moduleAvailable(shell, on, 'files'), false);
    assert.deepEqual(routedModules(shell), []);
  }
  assert.deepEqual(routedModules('web').map((m) => m.id), ['docs', 'sheets', 'slides', 'files']);
});

test('the sidebar order is fixed whatever order the server lists the modules in', () => {
  const shuffled = ['module:files', 'module:slides', 'module:docs', 'module:sheets'];
  assert.deepEqual(enabledModules('web', shuffled).map((m) => m.id), ['docs', 'sheets', 'slides', 'files']);
  assert.deepEqual(enabledModules('web', ['module:files', 'module:docs']).map((m) => m.id), ['docs', 'files'], 'disabled ones are skipped');
});

test('Files, Docs, Sheets and Slides are all pinned; each shows only where the server lists it', () => {
  assert.deepEqual(KNOWN_MODULE_IDS, ['docs', 'sheets', 'slides', 'files']);
  assert.deepEqual(ALL_MODULES.map((m) => m.id), KNOWN_MODULE_IDS);
  const all = ['module:files', 'module:docs', 'module:sheets', 'module:slides'];
  // SUITE_MODULES=files,docs,sheets,slides: all four, in registry order (the sidebar order: Docs, Sheets, Slides, Files).
  assert.deepEqual(enabledModules('web', all).map((m) => m.id), ['docs', 'sheets', 'slides', 'files']);
  for (const id of ['docs', 'sheets', 'slides']) assert.deepEqual(enabledModules('web', [`module:${id}`]).map((m) => m.id), [id]);
  // SUITE_MODULES=files (staging today): only Files.
  assert.deepEqual(enabledModules('web', ['module:files']).map((m) => m.id), ['files']);
  for (const [id, title] of [['docs', 'Docs'], ['sheets', 'Sheets'], ['slides', 'Slides']] as const) {
    const m = ALL_MODULES.find((x) => x.id === id);
    assert.ok(m);
    assert.equal(m.title, title);
    assert.equal(m.apiBase, `/x/${id}`, 'matches the package manifest');
    assert.equal(m.Routes.$$typeof, Symbol.for('react.lazy'), 'lazy-loaded');
  }
});

test('Files module: the registry entry matches the package manifest and mounts at same-origin /x/files', () => {
  const files = ALL_MODULES.find((m) => m.id === 'files');
  assert.ok(files);
  assert.equal(files.title, 'Files');
  assert.equal(files.apiBase, '/x/files');
  assert.equal(files.icon, 'folder-open');
  assert.equal(typeof files.navIcon, 'object', 'a lucide icon component for the sidebar row');
  assert.equal(files.Routes.$$typeof, Symbol.for('react.lazy'), 'lazy-loaded');
});

test('the @suite-app/* packages are only ever imported dynamically, so they stay out of the main chunk', () => {
  const files = (dir: URL): URL[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(new URL(`${e.name}/`, dir)) : /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') ? [new URL(e.name, dir)] : [],
    );
  const dynamic: Record<string, number> = {};
  for (const f of files(new URL('../src/', import.meta.url))) {
    const src = fs.readFileSync(f, 'utf8');
    assert.doesNotMatch(src, /^\s*(import|export)\b[^;]*from\s*'@suite-app\//m, `static import in ${f.pathname}`);
    assert.doesNotMatch(src, /^\s*import\s*'@suite-app\//m, `side-effect import in ${f.pathname}`);
    for (const [, pkg] of src.matchAll(/import\('@suite-app\/([\w-]+)'\)/g)) dynamic[pkg] = (dynamic[pkg] ?? 0) + 1;
  }
  assert.deepEqual(dynamic, { 'files-web': 1, 'docs-web': 1, 'sheets-web': 1, 'slides-web': 1 }, 'one dynamic import each (src/modules/registry.ts)');
  assert.equal(fs.existsSync(new URL('../src/modules/stub', import.meta.url)), false, 'the stub is gone');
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
  for (const f of ['registry.ts', 'ModuleHost.tsx']) {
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
