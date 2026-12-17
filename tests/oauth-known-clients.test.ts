// Known AI clients shown as verified on the consent page (server/oauth/knownClients.ts), unit and through the API.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { startTestApp, type TestApp } from './helpers/app.ts';
import { DEFAULT_KNOWN_CLIENTS, parseKnownClients, verifiedClientName, verifiedForRequest } from '../server/oauth/knownClients.ts';

const GPT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const GEMINI = 'https://vertexaisearch.cloud.google.com/oauth-redirect';
const M365 = 'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect';
const v = (...u: string[]) => verifiedClientName(u);

test('happy paths use our own names', () => {
  assert.equal(v(GPT), 'ChatGPT (OpenAI)');
  assert.equal(v('https://chat.openai.com/connector_platform_oauth_redirect'), 'ChatGPT (OpenAI)');
  assert.equal(v(GPT, 'https://chat.openai.com/connector_platform_oauth_redirect'), 'ChatGPT (OpenAI)');
  assert.equal(v(CLAUDE), 'Claude (Anthropic)');
  assert.equal(v('https://claude.com/api/mcp/auth_callback', CLAUDE), 'Claude (Anthropic)');
});

test('Gemini Enterprise and Microsoft 365 Copilot happy paths', () => {
  assert.equal(v(GEMINI), 'Gemini Enterprise (Google)');
  assert.equal(v(M365), 'Microsoft 365 Copilot (Microsoft)');
  assert.equal(v(GEMINI, GEMINI), 'Gemini Enterprise (Google)');
});

test('Gemini and Microsoft lookalikes, http, other paths and unlisted callbacks are unverified', () => {
  for (const bad of [
    'https://vertexaisearch.cloud.google.com.evil.com/oauth-redirect',
    'https://evilvertexaisearch.cloud.google.com/oauth-redirect',
    'https://cloud.google.com/oauth-redirect',
    'http://vertexaisearch.cloud.google.com/oauth-redirect',
    'https://vertexaisearch.cloud.google.com/oauth-redirect/x',
    'https://vertexaisearch.cloud.google.com/other',
    'https://oauth-redirect.googleusercontent.com/r/abc', // consumer Gemini app: documented only as a wildcard
    'https://teams.microsoft.com.evil.com/api/platform/v1.0/oAuthRedirect',
    'https://evilteams.microsoft.com/api/platform/v1.0/oAuthRedirect',
    'http://teams.microsoft.com/api/platform/v1.0/oAuthRedirect',
    'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect/x',
    'https://teams.microsoft.com/oAuthRedirect',
    'https://global.consent.azure-apim.net/redirect', // Copilot Studio: per-connector path, not listed
    'https://global.consent.azure-apim.net/redirect/abc-123',
  ])
    assert.equal(v(bad), null, bad);
  assert.equal(v(GEMINI, M365), null, 'mixed vendors');
  assert.equal(verifiedForRequest([GEMINI], M365), null);
});

test('lookalike hosts, http, ports, paths and tricks are unverified', () => {
  for (const bad of [
    'https://chatgpt.com.evil.com/connector_platform_oauth_redirect',
    'https://evilchatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com.evil.com/api/mcp/auth_callback',
    'https://evil.com/connector_platform_oauth_redirect?h=chatgpt.com',
    'https://evil.com/chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com@evil.com/connector_platform_oauth_redirect',
    'http://chatgpt.com/connector_platform_oauth_redirect',
    'https://chatgpt.com:8443/connector_platform_oauth_redirect',
    'https://chatgpt.com/connector_platform_oauth_redirect/extra',
    'https://chatgpt.com/connector_platform_oauth_redirect?x=1',
    'https://chatgpt.com/other',
    'https://claude.ai/connector_platform_oauth_redirect', // right host, another vendor's path
    'http://localhost:3000/callback',
    'not a url',
  ])
    assert.equal(v(bad), null, bad);
  assert.equal(v(), null, 'no URIs');
});

test('a mixed set is unverified, even across two known vendors', () => {
  assert.equal(v(GPT, 'https://evil.example/cb'), null);
  assert.equal(v('https://evil.example/cb', GPT), null);
  assert.equal(v(GPT, CLAUDE), null);
});

test('authorize time: the redirect_uri used must also match', () => {
  assert.equal(verifiedForRequest([GPT], GPT), 'ChatGPT (OpenAI)');
  assert.equal(verifiedForRequest([GPT], 'https://evil.example/cb'), null);
  assert.equal(verifiedForRequest([GPT], CLAUDE), null);
});

test('config: JSON replaces the defaults, [] switches off, junk falls back', () => {
  assert.equal(parseKnownClients(undefined), DEFAULT_KNOWN_CLIENTS);
  assert.equal(parseKnownClients('{oops'), DEFAULT_KNOWN_CLIENTS);
  assert.equal(parseKnownClients('[{"name":"X","hosts":["x.example"],"paths":["nope"]}]'), DEFAULT_KNOWN_CLIENTS);
  const custom = parseKnownClients('[{"name":"Acme AI","hosts":["Acme.Example"],"paths":["/cb"]}]');
  assert.equal(verifiedClientName(['https://acme.example/cb'], custom), 'Acme AI');
  assert.equal(verifiedClientName([GPT], custom), null);
  assert.equal(verifiedClientName([GPT], parseKnownClients('[]')), null);
});

let app: TestApp;
before(async () => {
  app = await startTestApp();
});
after(() => app.close());

async function consentInfo(userToken: string, name: string, redirects: string[], used: string) {
  const reg = await fetch(`${app.origin}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: name, redirect_uris: redirects }),
  });
  const { client_id } = (await reg.json()) as { client_id: string };
  const challenge = crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('base64url');
  const q = new URLSearchParams({
    response_type: 'code', client_id, redirect_uri: used, code_challenge: challenge, code_challenge_method: 'S256',
    scope: 'notes:read', state: 's', resource: 'http://localhost:5173/mcp',
  });
  const a = await fetch(`${app.origin}/oauth/authorize?${q}`, { redirect: 'manual' });
  const id = new URL(a.headers.get('location') ?? '', app.origin).searchParams.get('request');
  assert.ok(id, 'consent request created');
  return (await app.call('GET', `/oauth/requests/${id}`, userToken)).data;
}

test('consent info: verified name is ours; a spoofed client_name or mixed URIs are not verified', async () => {
  const u = await app.signUp('Kc' + crypto.randomBytes(3).toString('hex'));
  const ok = await consentInfo(u.token, 'Totally Legit Bank', [GPT], GPT);
  assert.equal(ok.client.verifiedName, 'ChatGPT (OpenAI)');
  assert.equal(ok.client.name, 'Totally Legit Bank', 'the supplied name stays as data only');
  const spoof = await consentInfo(u.token, 'ChatGPT (OpenAI)', ['https://chatgpt.com.evil.com/connector_platform_oauth_redirect'], 'https://chatgpt.com.evil.com/connector_platform_oauth_redirect');
  assert.equal(spoof.client.verifiedName, null);
  const mixed = await consentInfo(u.token, 'ChatGPT', [GPT, 'https://evil.example/cb'], GPT);
  assert.equal(mixed.client.verifiedName, null);
  const plain = await consentInfo(u.token, 'Other', ['https://client.example/cb'], 'https://client.example/cb');
  assert.equal(plain.client.verifiedName, null);
});
