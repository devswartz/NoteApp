// CORE_INTERNAL_URL: server-to-core calls go to a private address with the public Host, while the issuer (what
// tokens carry and discovery must name) stays the public one. docs/design/core-auth-migration.md §9.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.DB_FILE = ':memory:';
const PUBLIC_ISSUER = 'https://id.example.test';
const { backchannelFor, checkIssuer } = await import('../server/identity/core.ts');

test('backchannelFor rewrites only URLs under the issuer, keeping path and query', () => {
  const internal = 'http://10.0.0.5:8080';
  assert.equal(backchannelFor('https://id.example.test/.well-known/openid-configuration', PUBLIC_ISSUER, internal)?.url.href, 'http://10.0.0.5:8080/.well-known/openid-configuration');
  assert.equal(backchannelFor('https://id.example.test/v1/memberships?sub=x', PUBLIC_ISSUER, internal)?.url.href, 'http://10.0.0.5:8080/v1/memberships?sub=x');
  assert.equal(backchannelFor('https://id.example.test/v1', `${PUBLIC_ISSUER}/`, internal)?.publicHost, 'id.example.test');
  assert.equal(backchannelFor('https://id.example.test.evil.com/jwks', PUBLIC_ISSUER, internal), null, 'a look-alike host is not rewritten');
  assert.equal(backchannelFor('https://other.example/jwks', PUBLIC_ISSUER, internal), null);
  assert.equal(backchannelFor('https://id.example.test/jwks', PUBLIC_ISSUER, null), null, 'no internal URL: straight to the issuer');
});

test('discovery and JWKS go over the internal URL with the public Host; the issuer is still checked', async () => {
  const hosts: string[] = [];
  let issuerInDoc = PUBLIC_ISSUER;
  const srv = http.createServer((req, res) => {
    hosts.push(`${req.headers.host} ${req.headers['x-forwarded-proto']} ${req.url}`);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/.well-known/openid-configuration')
      return void res.end(JSON.stringify({ issuer: issuerInDoc, jwks_uri: `${PUBLIC_ISSUER}/jwks`, token_endpoint: `${PUBLIC_ISSUER}/token`, authorization_endpoint: `${PUBLIC_ISSUER}/auth` }));
    if (req.url === '/jwks') return void res.end(JSON.stringify({ keys: [{ kty: 'EC', kid: 'k1' }] }));
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  process.env.CORE_INTERNAL_URL = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    assert.equal(await checkIssuer(PUBLIC_ISSUER), null);
    assert.deepEqual(hosts, ['id.example.test https /.well-known/openid-configuration', 'id.example.test https /jwks']);
    issuerInDoc = 'http://127.0.0.1';
    assert.equal(await checkIssuer(PUBLIC_ISSUER), 'discovery issuer mismatch', 'the internal address never becomes the issuer');
  } finally {
    delete process.env.CORE_INTERNAL_URL;
    srv.close();
  }
});
