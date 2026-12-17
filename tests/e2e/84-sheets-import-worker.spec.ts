// Sheets' XLSX/CSV import worker is in the built app, reachable, and parses an Excel file. Owner: Sheets module.
// Regression (2026-12-17): @suite-app/sheets-web 0.1.11 started its worker from "/assets/importWorker-*.js", a file
// Notivelo's build did not contain; the URL returned index.html, the worker failed to load and every import showed
// "Import failed: the file could not be read. It may be damaged or too large." 0.1.12 refers to it relative to the
// module, so Vite emits it. The fixture has the structure of the file that failed
// (tests/fixtures/sheets/make-guest-list-xlsx.py), none of its data.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';

const sheetsInstalled = fs.existsSync('node_modules/@suite-app/sheets-web');
// The built app (the e2e server serves dist/): the worker file and the chunk that starts it.
const workers = fs.existsSync('dist/assets') ? fs.readdirSync('dist/assets').filter((f) => /^importWorker-[\w-]+\.js$/.test(f)) : [];
const fixture = fs.readFileSync(new URL('../fixtures/sheets/guest-list-shape.xlsx', import.meta.url)).toString('base64');

test('the build contains the Sheets import worker, and the module chunk points at it', async () => {
  test.skip(!sheetsInstalled || !fs.existsSync('dist/assets'), 'no sheets-web or no local build');
  expect(workers).toHaveLength(1);
  const chunks = fs.readdirSync('dist/assets').filter((f) => f.endsWith('.js'));
  expect(chunks.some((f) => fs.readFileSync(`dist/assets/${f}`, 'utf8').includes(`assets/${workers[0]}`))).toBe(true);
});

test('a missing asset is a 404, not the app page', async ({ request }) => {
  const res = await request.get('/assets/importWorker-doesNotExist.js');
  expect(res.status()).toBe(404);
  expect(res.headers()['content-type'] ?? '').not.toMatch(/html/);
});

test('the import worker is served as JavaScript, loads under the app CSP and parses an Excel workbook', async ({ page, request }) => {
  test.skip(workers.length === 0, 'no sheets-web or no local build');
  const url = `/assets/${workers[0]}`;
  const res = await request.get(url);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toMatch(/javascript/);

  await page.goto('/index.html'); // a static path (the SPA fallback serves the same page and CSP)
  // Started as the package does: new Worker(url, { type: 'module' }).
  const result = await page.evaluate(
    async ([u, b64]) => {
      const file = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]);
      return await new Promise<Record<string, unknown>>((resolve) => {
        const worker = new Worker(new URL(u, location.href), { type: 'module' });
        const done = (r: Record<string, unknown>) => {
          worker.terminate();
          resolve(r);
        };
        worker.onmessage = (e: MessageEvent<{ ok: boolean; snapshot?: { sheets: Record<string, { name: string }> }; code?: string; message?: string }>) =>
          done(e.data.ok ? { ok: true, sheets: Object.values(e.data.snapshot!.sheets).map((s) => s.name) } : { ok: false, code: e.data.code, message: e.data.message });
        worker.onerror = (e) => done({ ok: false, workerError: e.message || 'the worker script failed to load' });
        setTimeout(() => done({ ok: false, timeout: true }), 20_000);
        worker.postMessage({ format: 'xlsx', file });
      });
    },
    [url, fixture] as const,
  );
  expect(result).toEqual({ ok: true, sheets: ['Guests'] });
});
