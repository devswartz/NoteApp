// Suite module packages that load a file by a site-absolute /assets/... URL (Sheets' XLSX/CSV import worker) get that
// file copied into the build (src/modules/packageAssets.ts, the suiteModuleAssets plugin in vite.config.ts).
// Regression: 2026-12-17 every import in Notivelo's Sheets failed with "the file could not be read" because the
// worker was not in dist/ and its URL returned index.html.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { referencedAssets, suitePackageAssets } from '../src/modules/packageAssets.ts';
import { precacheFiles, type BuildFile } from '../src/sw/precache.ts';

function fakeNodeModules(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-assets-'));
  for (const [rel, body] of Object.entries(files)) {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, body);
  }
  return root;
}

// The shape sheets-web 0.1.11 ships (importFlow chunk).
const WORKER_REF = `new Worker(new URL(\n/* @vite-ignore */\n"/assets/importWorker-q7TSDvxX.js",\n"" + import.meta.url\n), { type: "module" })`;

test('lists the assets a package refers to by /assets/ URL, with their source maps', () => {
  const nm = fakeNodeModules({
    '@suite-app/sheets-web/importFlow-abc.js': WORKER_REF,
    '@suite-app/sheets-web/assets/importWorker-q7TSDvxX.js': 'self.onmessage=()=>{}',
    '@suite-app/sheets-web/assets/importWorker-q7TSDvxX.js.map': '{}',
    '@suite-app/sheets-web/assets/unused.js': '',
    '@suite-app/docs-web/index.js': 'import "./x.js"; const u = "/api/assets/x.js";',
  });
  const got = suitePackageAssets(nm).map((a) => [a.pkg, a.fileName]);
  assert.deepEqual(got, [
    ['@suite-app/sheets-web', 'assets/importWorker-q7TSDvxX.js'],
    ['@suite-app/sheets-web', 'assets/importWorker-q7TSDvxX.js.map'],
  ]);
});

test('a referenced asset missing from the package fails the build instead of the import', () => {
  const nm = fakeNodeModules({ '@suite-app/sheets-web/importFlow-abc.js': WORKER_REF });
  assert.throws(() => suitePackageAssets(nm), /refers to \/assets\/importWorker-q7TSDvxX\.js/);
});

test('no @suite-app packages installed: nothing to copy', () => {
  assert.deepEqual(suitePackageAssets(fakeNodeModules({ 'other/index.js': '"/assets/a.js"' })), []);
});

test('the copied assets stay out of the service worker precache', () => {
  const bundle: Record<string, BuildFile> = {
    'index.html': { type: 'asset' },
    'assets/index-1.js': { type: 'chunk', moduleIds: ['/src/main.tsx'] },
    'assets/importWorker-q7TSDvxX.js': { type: 'asset' },
  };
  assert.deepEqual(precacheFiles(bundle, ['assets/importWorker-q7TSDvxX.js']), ['index.html', 'assets/index-1.js']);
});

test('installed @suite-app/sheets-web: its import worker is found and copied', { skip: !fs.existsSync('node_modules/@suite-app/sheets-web') }, () => {
  const sheets = suitePackageAssets().filter((a) => a.pkg === '@suite-app/sheets-web');
  const refs = referencedAssets('node_modules/@suite-app/sheets-web');
  assert.ok([...refs].some((f) => /^assets\/importWorker-[\w-]+\.js$/.test(f)), 'sheets-web refers to its import worker');
  for (const f of refs) assert.ok(sheets.some((a) => a.fileName === f), `${f} is copied`);
});
