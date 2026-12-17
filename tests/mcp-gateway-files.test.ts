// MCP gateway file inputs (server/mcpGateway/files.ts): the SSRF guards on ChatGPT's download_url and the download
// limits. The proxying itself (a tool with openai/fileParams, end to end through /mcp) is in tests/mcp-gateway.test.ts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type dns from 'node:dns';
import type { AddressInfo } from 'node:net';
import { allowedFileHost, blockedAddress, checkFileUrl, DEFAULT_FILE_HOSTS, DEFAULT_FILE_MAX_BYTES, downloadFile, fileParamsOf, guardedLookup, resolveFileArgs, setFileFetcher, type DownloadDeps } from '../server/mcpGateway/files.ts';

const HOSTS = DEFAULT_FILE_HOSTS;

test('checkFileUrl: https on an allowlisted host only', () => {
  const ok = ['https://files.oaiusercontent.com/file-abc?se=1&sig=x', 'https://oaiusercontent.com/x', 'https://cdn.openai.com/f', 'https://chatgpt.com/backend-api/files/x'];
  for (const u of ok) assert.equal(checkFileUrl(u, HOSTS).ok, true, u);
  const bad: [unknown, RegExp][] = [
    ['http://files.oaiusercontent.com/x', /https/],
    ['https://evil.com/x', /not accepted/],
    ['https://oaiusercontent.com.evil.com/x', /not accepted/],
    ['https://evil-oaiusercontent.com/x', /not accepted/],
    ['https://user:pw@files.oaiusercontent.com/x', /user name/],
    ['https://files.oaiusercontent.com:8443/x', /port/],
    ['https://127.0.0.1/x', /IP address/],
    ['https://[::1]/x', /IP address/],
    ['file:///etc/passwd', /https/],
    ['not a url', /not a URL/],
    ['', /missing/],
    [42, /missing/],
    [`https://files.oaiusercontent.com/${'a'.repeat(5000)}`, /too long/],
  ];
  for (const [u, why] of bad) {
    const r = checkFileUrl(u, HOSTS);
    assert.equal(r.ok, false, String(u));
    if (!r.ok) assert.match(r.reason, why, String(u));
  }
  assert.equal(allowedFileHost('FILES.OaiUserContent.com.', HOSTS), true);
  assert.equal(allowedFileHost('example.org', ['example.org']), true);
});

test('blockedAddress: loopback, private, link-local, CGNAT, metadata, multicast, mapped v4 → blocked; public → allowed', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.12.68', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', '::ffff:127.0.0.1', '::ffff:192.168.1.1', '::ffff:7f00:1', 'ff02::1', 'nonsense'])
    assert.equal(blockedAddress(ip), true, ip);
  for (const ip of ['104.18.1.1', '13.107.42.14', '2606:4700::6810:1', '::ffff:104.18.1.1']) assert.equal(blockedAddress(ip), false, ip);
});

test('guardedLookup: refuses a name when any of its addresses is not public (checked at connect time)', async () => {
  const fakeDns = (answers: dns.LookupAddress[]) =>
    ((_h: string, _o: unknown, cb: (e: null, a: dns.LookupAddress[]) => void) => cb(null, answers)) as unknown as typeof dns.lookup;
  const look = (answers: dns.LookupAddress[], all: boolean) =>
    new Promise<{ err: NodeJS.ErrnoException | null; addr: unknown }>((r) => guardedLookup(fakeDns(answers))('files.oaiusercontent.com', { all }, (err, addr) => r({ err, addr })));
  const pub = { address: '104.18.1.1', family: 4 };
  assert.equal((await look([pub], false)).addr, '104.18.1.1');
  assert.deepEqual((await look([pub], true)).addr, [pub]);
  assert.equal((await look([pub, { address: '10.0.0.5', family: 4 }], false)).err?.code, 'EBLOCKEDADDRESS', 'one private answer is enough to refuse');
  assert.equal((await look([{ address: '::1', family: 6 }], true)).err?.code, 'EBLOCKEDADDRESS');
  assert.equal((await look([], false)).err?.code, 'EBLOCKEDADDRESS');
});

// ── downloadFile against a local server standing in for the file host (the request function maps the https URL) ──

let server: http.Server;
let port = 0;
const big = Buffer.alloc(300_000, 7);
before(async () => {
  server = http.createServer((req, res) => {
    const u = new URL(req.url ?? '/', 'http://x');
    switch (u.pathname) {
      case '/ok':
        return void res.writeHead(200, { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }).end('PK-bytes');
      case '/redirect':
        return void res.writeHead(302, { location: u.searchParams.get('to') ?? '/ok' }).end();
      case '/loop':
        return void res.writeHead(302, { location: '/loop' }).end();
      case '/big-declared':
        return void res.writeHead(200, { 'content-length': String(big.length) }).end(big);
      case '/big-chunked':
        res.writeHead(200);
        for (let i = 0; i < 30; i++) res.write(big.subarray(0, 10_000));
        return void res.end();
      case '/slow':
        res.writeHead(200);
        res.write('a');
        return; // never ends
      case '/gone':
        return void res.writeHead(403).end();
      default:
        return void res.writeHead(404).end();
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
after(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
});

const seen: string[] = [];
const deps = (): DownloadDeps => ({
  request: (url, o, cb) => {
    seen.push(url.toString());
    return http.request({ host: '127.0.0.1', port, path: url.pathname + url.search, method: o.method, headers: o.headers }, cb);
  },
  lookup: guardedLookup(),
});
const F = 'https://files.oaiusercontent.com';

test('downloadFile: fetches within the limits; follows a redirect only to another allowed https URL', async () => {
  const r = await downloadFile(`${F}/ok`, { hosts: HOSTS, maxBytes: 1000 }, deps());
  assert.equal(r.ok, true);
  if (r.ok) {
    assert.equal(r.bytes.toString(), 'PK-bytes');
    assert.match(r.mimeType ?? '', /spreadsheetml/);
  }
  assert.equal((await downloadFile(`${F}/redirect?to=/ok`, { hosts: HOSTS, maxBytes: 1000 }, deps())).ok, true, 'relative redirect on the same host');
  seen.length = 0;
  for (const to of ['https://evil.com/x', 'http://files.oaiusercontent.com/ok', 'https://169.254.169.254/latest/meta-data', 'https://localhost/x']) {
    const x = await downloadFile(`${F}/redirect?to=${encodeURIComponent(to)}`, { hosts: HOSTS, maxBytes: 1000 }, deps());
    assert.equal(x.ok, false, to);
  }
  assert.ok(seen.every((u) => u.startsWith(F)), 'a refused redirect target is never requested');
  const loop = await downloadFile(`${F}/loop`, { hosts: HOSTS, maxBytes: 1000 }, deps());
  assert.deepEqual(loop, { ok: false, reason: 'too many redirects' });
});

test('downloadFile: size cap (declared and streamed), timeout, expired link', async () => {
  const d = await downloadFile(`${F}/big-declared`, { hosts: HOSTS, maxBytes: 100_000 }, deps());
  assert.equal(d.ok, false);
  if (!d.ok) assert.match(d.reason, /larger than/);
  const c = await downloadFile(`${F}/big-chunked`, { hosts: HOSTS, maxBytes: 100_000 }, deps());
  assert.equal(c.ok, false);
  if (!c.ok) assert.match(c.reason, /larger than/);
  const s = await downloadFile(`${F}/slow`, { hosts: HOSTS, maxBytes: 100_000, timeoutMs: 300 }, deps());
  assert.deepEqual(s, { ok: false, reason: 'the file took too long to download' });
  const g = await downloadFile(`${F}/gone`, { hosts: HOSTS, maxBytes: 100_000 }, deps());
  assert.equal(g.ok, false);
  if (!g.ok) assert.match(g.reason, /403.*expired/);
});

test('downloadFile (real https path): a host that resolves to a private address is refused before connecting', async () => {
  // localtest.me-style names aren't reliable in CI; the guarded lookup is what the real request uses, so feed it one.
  const r = await downloadFile(`${F}/ok`, { hosts: HOSTS, maxBytes: 1000, timeoutMs: 5000 }, {
    request: (url, o, cb) => http.request({ host: 'files.oaiusercontent.com', port, path: url.pathname, method: 'GET', lookup: o.lookup }, cb),
    lookup: guardedLookup(((_h: string, _o: unknown, cb: (e: null, a: dns.LookupAddress[]) => void) => cb(null, [{ address: '127.0.0.1', family: 4 }])) as unknown as typeof dns.lookup),
  });
  assert.deepEqual(r, { ok: false, reason: 'the file host is not a public address' });
});

test('resolveFileArgs: only the tool’s file params; content_base64 added; other args and non-URL values untouched; total cap', async () => {
  const tool = { name: 'import_xlsx', inputSchema: { type: 'object' as const }, _meta: { 'openai/fileParams': ['file', 'more', 7] } };
  assert.deepEqual(fileParamsOf(tool), ['file', 'more']);
  assert.deepEqual(fileParamsOf({ name: 'x', inputSchema: { type: 'object' } }), []);
  const asked: unknown[] = [];
  setFileFetcher(async (url, opts) => {
    asked.push(url);
    const bytes = Buffer.from(String(url).endsWith('big') ? 'x'.repeat(60) : 'xlsx');
    return bytes.length > opts.maxBytes ? { ok: false, reason: 'the file is larger than the limit' } : { ok: true, bytes, mimeType: 'application/octet-stream' };
  });
  try {
    const args = { workspace: 'w', title: 'T', file: { download_url: `${F}/a`, file_id: 'file-1', file_name: 'a.xlsx', content_base64: 'spoof' }, other: { download_url: `${F}/never` } };
    const r = await resolveFileArgs(tool, args, { hosts: HOSTS, maxBytes: 50 });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.deepEqual(r.args.file, { download_url: `${F}/a`, file_id: 'file-1', file_name: 'a.xlsx', mime_type: 'application/octet-stream', content_base64: Buffer.from('xlsx').toString('base64') });
      assert.deepEqual(r.args.other, args.other, 'not a file param: untouched');
      assert.equal(r.args.title, 'T');
      assert.equal(r.bytes, 4);
    }
    assert.deepEqual(asked, [`${F}/a`]);
    // The base64 fallback (no download_url) passes through without a fetch.
    asked.length = 0;
    const fb = await resolveFileArgs(tool, { file_base64: 'UEsD', file: { file_id: 'x', content_base64: 'UEsD' } }, { hosts: HOSTS, maxBytes: 50 });
    assert.equal(fb.ok && fb.files, 0);
    assert.equal(asked.length, 0);
    // Arrays: each one fetched; the cap is for all of them together.
    const arr = await resolveFileArgs(tool, { more: [{ download_url: `${F}/1`, file_id: '1' }, { download_url: `${F}/big`, file_id: '2' }] }, { hosts: HOSTS, maxBytes: 50 });
    assert.equal(arr.ok, false);
    if (!arr.ok) assert.match(arr.message, /^Couldn't get the attached file \(more\): the file is larger than the limit\.$/);
  } finally {
    setFileFetcher(undefined);
  }
});

test('limits: the default is Suite’s 20 MiB for `file`, and a configured cap is clamped to it', async () => {
  const { gatewayConfig } = await import('../server/mcpGateway/config.ts');
  assert.equal(DEFAULT_FILE_MAX_BYTES, 20 * 1024 * 1024);
  const files = (v: string) => gatewayConfig({ ...process.env, MCP_GATEWAY_FILE_MAX_BYTES: v })?.files.maxBytes;
  // gatewayConfig is null when the gateway isn't configured in this process; the constant above is what counts then.
  if (files('') !== undefined) {
    assert.equal(files(''), 20 * 1024 * 1024);
    assert.equal(files('999999999'), 20 * 1024 * 1024);
    assert.equal(files('1000'), 1000);
  }
});

test('downloadFile: the cap is exact (a file of the limit passes, one byte less is refused)', async () => {
  const exact = await downloadFile(`${F}/big-declared`, { hosts: HOSTS, maxBytes: big.length }, deps());
  assert.equal(exact.ok && exact.bytes.length, big.length);
  const over = await downloadFile(`${F}/big-declared`, { hosts: HOSTS, maxBytes: big.length - 1 }, deps());
  assert.equal(over.ok, false);
  if (!over.ok) assert.match(over.reason, /larger than/);
});
