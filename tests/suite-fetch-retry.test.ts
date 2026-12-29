// Regression (2026-12-29): one 10-second connect timeout to GitHub in scripts/fetch-suite-packages.mjs turned main's CI
// red and held up a release. The script now tries transient failures again, and only those. Each test runs the real
// script in a scratch repo, with api.github.com pointed at a local fake server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TGZ = Buffer.from('not really a tarball, but the script only hashes it');
const TOKEN = 'fake-token-never-logged';
const FILE = 'vendor/suite/pkg-1.0.0.tgz';

type Step = (res: http.ServerResponse) => void;
const status = (code: number, headers: Record<string, string> = {}): Step => (res) => void res.writeHead(code, headers).end();
const body = (bytes: Buffer): Step => (res) => void res.writeHead(200, { 'content-length': String(bytes.length) }).end(bytes);
/** Promises the whole body, sends half and drops the connection. */
const broken: Step = (res) => {
  res.writeHead(200, { 'content-length': String(TGZ.length) });
  res.write(TGZ.subarray(0, 10), () => setTimeout(() => res.destroy(), 20));
};
const hang: Step = () => {};
const reset: Step = (res) => void res.destroy();
const release = body(Buffer.from(JSON.stringify({ assets: [{ name: 'pkg-1.0.0.tgz', url: 'https://api.github.com/asset/1' }] })));

/** `release` and `asset` are what the fake server does on each request in turn; the last one repeats. */
async function run(plan: { release?: Step[]; asset?: Step[]; env?: Record<string, string>; pinned?: string }) {
  const hits = { release: 0, asset: 0 };
  const server = http.createServer((req, res) => {
    const kind = req.url!.startsWith('/asset/') ? 'asset' : 'release';
    const steps = (kind === 'asset' ? plan.asset : plan.release) ?? [kind === 'asset' ? body(TGZ) : release];
    steps[Math.min(hits[kind]++, steps.length - 1)](res);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-fetch-'));
  const put = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  put('scripts/fetch.mjs', fs.readFileSync('scripts/fetch-suite-packages.mjs', 'utf8'));
  put('package.json', JSON.stringify({ dependencies: { pkg: `file:${FILE}` } }));
  put('package-lock.json', JSON.stringify({ packages: { 'node_modules/pkg': { integrity: `sha512-${createHash('sha512').update(TGZ).digest('base64')}` } } }));
  put('vendor/suite/sources.json', JSON.stringify({ 'pkg-1.0.0.tgz': { repo: 'o/r', tag: 'v1', sha256: plan.pinned ?? createHash('sha256').update(TGZ).digest('hex') } }));
  put('fake-github.mjs', `const real = globalThis.fetch;\nglobalThis.fetch = (url, init) => real(String(url).replace('https://api.github.com', 'http://127.0.0.1:${(server.address() as AddressInfo).port}'), init);\n`);

  try {
    const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(dir, 'fake-github.mjs')).href, path.join(dir, 'scripts/fetch.mjs')], {
      env: { ...process.env, SUITE_PACKAGES_TOKEN: TOKEN, GITHUB_ACTIONS: '', SUITE_FETCH_RETRY_BASE_MS: '5', ...plan.env },
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
    assert.ok(!out.includes(TOKEN), 'the token is never printed');
    const vendored = fs.readdirSync(path.join(dir, 'vendor/suite')).filter((f) => f !== 'sources.json');
    const saved = vendored.includes('pkg-1.0.0.tgz') ? fs.readFileSync(path.join(dir, FILE)) : null;
    return { code, out, hits, vendored, saved };
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

type Result = Awaited<ReturnType<typeof run>>;
const succeeded = (r: Result) => {
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(r.saved, TGZ);
  assert.deepEqual(r.vendored, ['pkg-1.0.0.tgz']);
};
const failed = (r: Result, message: RegExp) => {
  assert.notEqual(r.code, 0, r.out);
  assert.match(r.out, message);
  assert.deepEqual(r.vendored, [], 'nothing is left for a later step to use');
};

test('a timeout, then success', async () => {
  const r = await run({ release: [hang, release], env: { SUITE_FETCH_ATTEMPT_TIMEOUT_MS: '2000' } });
  succeeded(r);
  assert.equal(r.hits.release, 2);
  assert.match(r.out, /attempt 1\/4 failed: timed out; trying again in/);
});

test('a dropped connection, then success', async () => {
  const r = await run({ release: [reset, release] });
  succeeded(r);
  assert.match(r.out, /attempt 1\/4 failed: network error/);
});

test('503 and 429, then success', async () => {
  const r = await run({ release: [status(503), release], asset: [status(429), body(TGZ)] });
  succeeded(r);
  assert.deepEqual(r.hits, { release: 2, asset: 2 });
  assert.match(r.out, /HTTP 503; trying again/);
});

test('a download that breaks off, then success', async () => {
  const r = await run({ asset: [broken, body(TGZ)] });
  succeeded(r);
  assert.equal(r.hits.asset, 2);
});

test('a redirect to storage that fails is retried without logging its signed URL', async () => {
  const r = await run({ asset: [status(302, { location: '/asset/signed?sig=SECRETSIG' }), status(502), body(TGZ)] });
  succeeded(r);
  assert.ok(!r.out.includes('SECRETSIG'), r.out);
});

test('Retry-After is respected, up to the cap; a rate-limit 403 is retried', async () => {
  const r = await run({ release: [status(403, { 'retry-after': '1' }), release], asset: [status(429, { 'retry-after': '3600' }), body(TGZ)], env: { SUITE_FETCH_RETRY_AFTER_CAP_MS: '1200' } });
  succeeded(r);
  assert.match(r.out, /HTTP 403; trying again in 1\.0 s/);
  assert.match(r.out, /HTTP 429; trying again in 1\.2 s/);
});

for (const code of [401, 403, 404]) {
  test(`${code} fails at once`, async () => {
    const r = await run({ release: [status(code)] });
    failed(r, new RegExp(`HTTP ${code}${code === 404 ? ' \\(no such release/asset' : ''}`));
    assert.equal(r.hits.release, 1);
  });
}

test('a wrong checksum fails at once and leaves no tarball', async () => {
  const r = await run({ pinned: '0'.repeat(64) });
  failed(r, /sha256 is not the pinned/);
  assert.deepEqual(r.hits, { release: 1, asset: 1 });
});

test('gives up after the last attempt', async () => {
  const r = await run({ asset: [broken] });
  failed(r, /gave up after 4 attempt/);
  assert.equal(r.hits.asset, 4);
});

test('the overall limit stops the retries', async () => {
  const r = await run({ release: [status(503, { 'retry-after': '30' })], env: { SUITE_FETCH_TOTAL_TIMEOUT_MS: '10000' } });
  failed(r, /HTTP 503 \(gave up after 1 attempt/);
});
