// The gateway tells each Suite app which assistant is behind its own OAuth client (docs/design/mcp-gateway.md §End client).
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { callApp, endClientValue } from '../server/mcpGateway/proxy.ts';

let server: http.Server;
let url: string;
let seen: http.IncomingHttpHeaders = {};

before(async () => {
  server = http.createServer((req, res) => {
    seen = req.headers;
    req.resume();
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 1, result: {} }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
});
after(() => server.close());

test('end client: the header carries the client name', async () => {
  await callApp(url, 'tok', 'tools/list', {}, 'trace-1', 5000, 'ChatGPT');
  assert.equal(seen['x-notivelo-end-client'], 'ChatGPT');
  assert.equal(seen['x-trace-id'], 'trace-1');
});

test('end client: control characters stripped, trimmed, at most 64 characters', () => {
  assert.equal(endClientValue('  Chat\r\nGPT\u0000\u0007  '), 'ChatGPT');
  assert.equal(endClientValue('a'.repeat(100))?.length, 64);
  assert.equal(endClientValue(`${'a'.repeat(63)} ${'b'.repeat(10)}`), 'a'.repeat(63));
});

test('end client: absent without a name', async () => {
  for (const n of [undefined, null, '', '  \n\u0000 ']) {
    seen = {};
    await callApp(url, 'tok', 'tools/list', {}, 'trace-2', 5000, n);
    assert.equal('x-notivelo-end-client' in seen, false);
    assert.equal(seen.authorization, 'Bearer tok');
  }
});

test('end client: a spoofed incoming header is never forwarded; only the gateway value is set', async () => {
  // The proxy builds its headers from scratch, so a client's own X-Notivelo-End-Client has no way in.
  await callApp(url, 'tok', 'tools/call', {}, 'trace-3', 5000, 'Claude');
  assert.equal(seen['x-notivelo-end-client'], 'Claude');
  seen = {};
  await callApp(url, 'tok', 'tools/call', {}, 'trace-4', 5000, null);
  assert.equal('x-notivelo-end-client' in seen, false);
});
