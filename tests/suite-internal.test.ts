// /x/<app>/internal/* (the suite apps' LAN-only endpoints, e.g. /internal/mcp) must never be reachable through the
// public host: server/internalPaths.ts answers 404 and hands the request to nothing else, however the path is spelled.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import type { Request, Response } from 'express';
import { isSuiteInternalPath, normalisedSegments, refuseSuiteInternal } from '../server/internalPaths.ts';
import { startTestApp } from './helpers/app.ts';

const BLOCKED = [
  '/x/files/internal',
  '/x/files/internal/',
  '/x/files/internal/mcp',
  '/x/sheets/internal/mcp?x=1',
  '/x/docs/internal#frag',
  // case
  '/X/Files/INTERNAL/mcp',
  '/x/slides/Internal/Mcp',
  // percent-encoding, single and double, of letters and of the slashes
  '/x/files/%69nternal/mcp',
  '/x/files/%49NTERNAL/mcp',
  '/x/files%2finternal/mcp',
  '/x/files%2Finternal%2Fmcp',
  '/x%2ffiles%2finternal',
  '/%78/files/internal/mcp',
  '/x/files/%2569nternal/mcp',
  '/x/files%252finternal/mcp',
  '/x/files/%u0069nternal/mcp',
  // doubled slashes and backslashes
  '//x//files//internal//mcp',
  '/x///files/internal',
  '/x/files\\internal\\mcp',
  '/x/files%5cinternal/mcp',
  // dot segments
  '/x/files/./internal/mcp',
  '/x/files/other/../internal/mcp',
  '/x/files/a/b/../../internal',
  '/x/docs/../files/internal/mcp',
  '/x/files/%2e/internal',
  '/x/files/%2e%2e/files/internal',
  '/x/files/sub/%2E%2E/internal/mcp',
  '/foo/../x/files/internal',
  '/../../x/files/internal',
  // segment parameters, trailing dots and spaces, NUL
  '/x/files/internal;jsessionid=1/mcp',
  '/x/files;a=b/internal/mcp',
  '/x/files/internal./mcp',
  '/x/files/internal%20/mcp',
  '/x/files/inter%00nal/mcp',
  // absolute-form request targets
  'http://app.notiveloapp.com/x/files/internal/mcp',
  'HTTPS://evil.example/x/files/%2e/internal',
];

const ALLOWED = [
  '/',
  '/x',
  '/x/',
  '/x/files',
  '/x/files/',
  '/x/files/api/list',
  '/x/files/internalx/mcp',
  '/x/files/internals',
  '/x/files/api/internal',
  '/x/files/api/internal/mcp',
  '/x/internal',
  '/x/internal/mcp',
  '/api/internal',
  '/w/abc/files/internal',
  '/internal/mcp',
  '/x/files/api?next=/x/files/internal',
  '/x/files/internal/../api/list',
  '/x/files/%zz/internal',
];

test('every spelling of /x/<app>/internal is refused', () => {
  for (const p of BLOCKED) assert.equal(isSuiteInternalPath(p), true, p);
});

test('paths that are not /x/<app>/internal still pass', () => {
  for (const p of ALLOWED) assert.equal(isSuiteInternalPath(p), false, p);
});

test('normalisedSegments: decoded, collapsed, resolved, lower case, never above the root', () => {
  assert.deepEqual(normalisedSegments('//X/%46iles/./a/../Internal;p=1/%2e%2e/MCP?q'), ['x', 'files', 'mcp']);
  assert.deepEqual(normalisedSegments('/../../..'), []);
  assert.deepEqual(normalisedSegments('/a/%25%32%35/b'), ['a', '%', 'b']);
});

test('the middleware answers 404 itself and never calls next for an internal path', () => {
  const sent: { status?: number; body?: string; headers: Record<string, string> } = { headers: {} };
  const res = {
    status(c: number) {
      sent.status = c;
      return res;
    },
    type() {
      return res;
    },
    setHeader(n: string, v: string) {
      sent.headers[n] = v;
    },
    end(b?: string) {
      sent.body = b;
    },
  };
  let forwarded = 0;
  refuseSuiteInternal({ originalUrl: '/x/files/%2e/INTERNAL/mcp' } as Request, res as unknown as Response, () => forwarded++);
  assert.equal(forwarded, 0);
  assert.equal(sent.status, 404);
  assert.equal(sent.headers['Cache-Control'], 'no-store');
  refuseSuiteInternal({ originalUrl: '/x/files/api/list' } as Request, res as unknown as Response, () => forwarded++);
  assert.equal(forwarded, 1);
});

let app: Awaited<ReturnType<typeof startTestApp>>;
before(async () => {
  app = await startTestApp();
});
after(() => app.close());

/** Send a raw HTTP/1.1 request line (no client-side path cleaning) and return status line and headers+body. */
function rawGet(target: string): Promise<string> {
  const { hostname, port } = new URL(app.origin);
  return new Promise((resolve, reject) => {
    const sock = net.connect(Number(port), hostname, () => {
      sock.write(`GET ${target} HTTP/1.1\r\nHost: app.notiveloapp.com\r\nConnection: close\r\n\r\n`);
    });
    let out = '';
    sock.setEncoding('latin1');
    sock.on('data', (d) => (out += d));
    sock.on('end', () => resolve(out));
    sock.on('error', reject);
  });
}

test('over HTTP: the server answers internal paths with its own 404 (not a route, not the SPA)', async () => {
  for (const p of ['/x/files/internal/mcp', '/x/files/%2e%2e/files/INTERNAL/mcp', '//x//sheets//internal', '/x/files%2finternal/mcp', '/x/files/internal;x/mcp']) {
    const r = await rawGet(p);
    assert.match(r, /^HTTP\/1\.1 404 /, p);
    assert.match(r, /\r\ncache-control: no-store\r\n/i, p);
    assert.match(r, /\r\n\r\nNot found$/, p);
  }
  // A non-internal /x/ path is not this guard's: it falls through to the server's ordinary 404.
  const other = await rawGet('/x/files/api/list');
  assert.match(other, /^HTTP\/1\.1 404 /);
  assert.doesNotMatch(other, /\r\n\r\nNot found$/);
});
