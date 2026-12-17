// Regression (2026-12-17): every import in Notivelo's Sheets failed with "the file could not be read". sheets-web
// 0.1.11 started its import worker from the site-absolute URL "/assets/importWorker-*.js" (with @vite-ignore), which
// Notivelo's build never emitted: the URL returned index.html and the worker failed to load. From 0.1.12 the package
// uses new URL("assets/…", import.meta.url), which Vite follows and emits. A suite module must not load files by a
// site-absolute /assets/ URL: Notivelo's build can't see them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const SCOPE = 'node_modules/@suite-app';
const packages = fs.existsSync(SCOPE) ? fs.readdirSync(SCOPE) : [];

/** A site-absolute "/assets/..." URL string in JavaScript (quoted with ", ' or `). */
const ABS_ASSET = /["'`]\/assets\/[A-Za-z0-9._-]+["'`]/g;

const jsFiles = (dir: string) => fs.readdirSync(dir).filter((f) => f.endsWith('.js')).map((f) => path.join(dir, f));

test('no suite module loads a file by a site-absolute /assets/ URL', { skip: packages.length === 0 }, () => {
  const found: string[] = [];
  for (const p of packages)
    for (const f of jsFiles(path.join(SCOPE, p))) for (const m of fs.readFileSync(f, 'utf8').matchAll(ABS_ASSET)) found.push(`${f}: ${m[0]}`);
  assert.deepEqual(found, []);
});

test('sheets-web refers to its import worker relative to the module, and ships it', { skip: !packages.includes('sheets-web') }, () => {
  const dir = path.join(SCOPE, 'sheets-web');
  const refs = jsFiles(dir).flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/new URL\(\s*["'`](assets\/importWorker-[\w-]+\.js)["'`],\s*import\.meta\.url/g)].map((m) => m[1]));
  assert.ok(refs.length > 0, 'new URL("assets/importWorker-….js", import.meta.url) in the package');
  for (const r of refs) assert.ok(fs.existsSync(path.join(dir, r)), `${r} is in the package`);
});
