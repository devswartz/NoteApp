// The service worker's precache list leaves the suite modules out (src/sw/precache.ts): they are lazy, big (Slides
// ~13 MB) and only shown where the server lists them, so installing the worker must not download them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { precacheFiles, suiteModuleFiles, type BuildFile } from '../src/sw/precache.ts';

const nm = '/home/runner/work/NoteApp/NoteApp/node_modules';
const bundle: Record<string, BuildFile> = {
  'index.html': { type: 'asset', originalFileNames: ['index.html'] },
  'assets/index-a1.js': { type: 'chunk', moduleIds: ['/app/src/main.tsx', `${nm}/react/index.js`], viteMetadata: { importedCss: new Set(['assets/index-a1.css']) } },
  'assets/index-a1.js.map': { type: 'asset' },
  'assets/index-a1.css': { type: 'asset', originalFileNames: [] },
  'assets/ModuleHost-b2.js': { type: 'chunk', moduleIds: ['/app/src/modules/ModuleHost.tsx'] },
  'assets/index-c3.js': { type: 'chunk', moduleIds: [`${nm}/@suite-app/slides-web/index.js`], viteMetadata: { importedCss: new Set(['assets/index-c3.css']), importedAssets: new Set([]) } },
  'assets/index-c3.css': { type: 'asset' },
  'assets/fonts-d4.js': { type: 'chunk', moduleIds: [`${nm}/@suite-app/slides-web/fonts-DluIX8RY.js`] },
  'assets/web-e5.css': { type: 'asset', originalFileNames: [`${nm}/@suite-app/docs-web/web.css`] },
  'assets/files-f6.js': { type: 'chunk', moduleIds: ['C:\\w\\node_modules\\@suite-app\\files-web\\index.js'] },
  'assets/contracts-g7.js': { type: 'chunk', moduleIds: [`${nm}/@suite/contracts/index.js`] },
};

test('suite module chunks, their CSS and their assets are found (POSIX and Windows paths)', () => {
  assert.deepEqual([...suiteModuleFiles(bundle)].sort(), ['assets/files-f6.js', 'assets/fonts-d4.js', 'assets/index-c3.css', 'assets/index-c3.js', 'assets/web-e5.css']);
});

test('the precache has the app (shell, host chunks, CSS) and none of the suite modules or source maps', () => {
  assert.deepEqual(precacheFiles(bundle).sort(), ['assets/ModuleHost-b2.js', 'assets/contracts-g7.js', 'assets/index-a1.css', 'assets/index-a1.js', 'index.html']);
});

test('vite.config.ts builds the service worker precache with precacheFiles', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
  assert.match(src, /precacheFiles\(bundle/);
});
