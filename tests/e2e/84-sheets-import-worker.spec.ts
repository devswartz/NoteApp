// Sheets' XLSX/CSV import worker is reachable from the Notivelo app and parses an Excel file. Owner: Sheets module.
// Regression (2026-12-17): @suite-app/sheets-web starts its worker from the site-absolute URL /assets/importWorker-*.js.
// Notivelo's build did not contain that file, the URL returned index.html, the worker failed to load and every import
// showed "Import failed: the file could not be read. It may be damaged or too large." The fixture has the structure of
// the file that failed (tests/fixtures/sheets/make-guest-list-xlsx.py), none of its data.
import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import { suitePackageAssets } from '../../src/modules/packageAssets.ts';

const workers = fs.existsSync('node_modules/@suite-app/sheets-web')
  ? suitePackageAssets().filter((a) => a.pkg === '@suite-app/sheets-web' && /\/importWorker-[\w-]+\.js$/.test(a.fileName))
  : [];
const fixture = fs.readFileSync(new URL('../fixtures/sheets/guest-list-shape.xlsx', import.meta.url)).toString('base64');

test('the Sheets import worker is served as JavaScript', async ({ request }) => {
  test.skip(workers.length === 0, '@suite-app/sheets-web is not installed');
  for (const w of workers) {
    const res = await request.get(`/${w.fileName}`);
    expect(res.status(), w.fileName).toBe(200);
    expect(res.headers()['content-type']).toMatch(/javascript/);
  }
});

test('a missing asset is a 404, not the app page', async ({ request }) => {
  const res = await request.get('/assets/importWorker-doesNotExist.js');
  expect(res.status()).toBe(404);
  expect(res.headers()['content-type'] ?? '').not.toMatch(/html/);
});

test('the import worker loads under the app CSP and parses an Excel workbook', async ({ page }) => {
  test.skip(workers.length === 0, '@suite-app/sheets-web is not installed');
  await page.goto('/index.html'); // a static path (the SPA fallback would serve the same page and CSP)
  for (const w of workers) {
    // Started exactly as the package does: new Worker(new URL('/assets/…', import.meta.url), { type: 'module' }).
    const result = await page.evaluate(
      async ([url, b64]) => {
        const file = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]);
        return await new Promise<Record<string, unknown>>((resolve) => {
          const worker = new Worker(new URL(url, location.href), { type: 'module' });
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
      [`/${w.fileName}`, fixture] as const,
    );
    expect(result, w.fileName).toEqual({ ok: true, sheets: ['Guests'] });
  }
});
