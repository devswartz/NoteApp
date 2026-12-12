// Windows: apps-for-websites file and WNS push (server/wellKnown.ts, server/reminders/wns.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp } from './helpers/app.ts';
import type { Notice } from '../server/reminders/channels.ts';
import type { WnsConfig } from '../server/reminders/wns.ts';

// Server modules open the database on import, so they load after startTestApp() sets DB_FILE.
type Mods = {
  w: typeof import('../server/wellKnown.ts');
  wns: typeof import('../server/reminders/wns.ts');
  dev: typeof import('../server/reminders/devices.ts');
  del: typeof import('../server/reminders/deliver.ts');
};
let m: Mods;

let app: TestApp;
before(async () => {
  app = await startTestApp();
  m = {
    w: await import('../server/wellKnown.ts'),
    wns: await import('../server/reminders/wns.ts'),
    dev: await import('../server/reminders/devices.ts'),
    del: await import('../server/reminders/deliver.ts'),
  };
});
after(() => app.close());

test('publisher id: matches the identity Microsoft publishes for its own apps', () => {
  // Microsoft first-party apps: this Publisher string <-> publisher id 8wekyb3d8bbwe (Microsoft.WindowsCalculator_8wekyb3d8bbwe).
  const ms = 'CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, S=Washington, C=US';
  assert.equal(m.w.windowsPublisherId(ms), '8wekyb3d8bbwe');
  assert.equal(m.w.windowsPfn('Microsoft.WindowsCalculator', ms), 'Microsoft.WindowsCalculator_8wekyb3d8bbwe');
  assert.match(m.w.WINDOWS_PFN, /^DevonSwartzentruber\.Notivelo_[0-9a-hjkmnp-tv-z]{13}$/);
});

test('Windows PFN: equals the package family name Partner Center shows for the reserved app', () => {
  // Partner Center > Notivelo (Store ID 9P4N50QX0D51) > Product identity, 2026-12-06.
  assert.equal(m.w.WINDOWS_PACKAGE_NAME, 'DevonSwartzentruber.Notivelo');
  assert.equal(m.w.WINDOWS_PUBLISHER, 'CN=47C1457D-FBF6-4F10-92B4-7A37AB47374C');
  assert.equal(m.w.WINDOWS_PFN, 'DevonSwartzentruber.Notivelo_1vp57cdxtr902');
  assert.deepEqual(m.w.windowsAppWebLink(), [
    { packageFamilyName: 'DevonSwartzentruber.Notivelo_1vp57cdxtr902', paths: ['/w/*'], excludePaths: [] },
  ]);
});

test('/.well-known/windows-app-web-link: JSON, public, /w/* only', async () => {
  const res = await fetch(`${app.origin}/.well-known/windows-app-web-link`, { redirect: 'manual' });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /^application\/json/);
  assert.deepEqual(await res.json(), [{ packageFamilyName: m.w.WINDOWS_PFN, paths: ['/w/*'], excludePaths: [] }]);
  assert.deepEqual(m.w.windowsAppWebLink('X_abc'), [{ packageFamilyName: 'X_abc', paths: ['/w/*'], excludePaths: [] }]);
});

test('WNS channel URIs: only https *.notify.windows.com', () => {
  assert.ok(m.dev.isWnsChannelUri('https://dm3p.notify.windows.com/?token=AwYAAAB%2fQ'));
  assert.ok(m.dev.isWnsChannelUri('https://wns2-by3p.notify.windows.com/?token=abc'));
  for (const bad of [
    'http://dm3p.notify.windows.com/?token=a',
    'https://notify.windows.com.evil.test/?token=a',
    'https://evil.test/notify.windows.com',
    'https://dm3p.notify.windows.com:8443/?token=a',
    'https://user:pw@dm3p.notify.windows.com/?token=a',
    'https://127.0.0.1/?token=a',
    'https://notify.windows.com/?token=a',
    'https://xnotify.windows.com/?token=a',
    'not a url',
    '',
    42,
  ])
    assert.equal(m.dev.isWnsChannelUri(bad), false, String(bad));
});

test('POST /notifications/devices: windows registers, upserts, moves accounts, rejects bad hosts', async () => {
  const a = await app.signUp('WinA');
  const b = await app.signUp('WinB');
  const uri = 'https://dm3p.notify.windows.com/?token=AwYAAAB%2fQAhYEiAESPobjHzQcwGCTjHu';
  assert.equal((await app.call('POST', '/notifications/devices', a.token, { platform: 'windows', token: uri })).status, 200);
  assert.equal((await app.call('POST', '/notifications/devices', a.token, { platform: 'windows', token: uri })).status, 200, 'idempotent');
  assert.deepEqual(await m.dev.deviceTokens(a.user.id, 'windows'), [uri]);
  assert.equal((await app.call('POST', '/notifications/devices', a.token, { platform: 'windows', token: 'https://evil.test/?token=a' })).status, 400);
  assert.equal((await app.call('POST', '/notifications/devices', a.token, { platform: 'windows', token: 'a'.repeat(64) })).status, 400);
  assert.equal((await app.call('POST', '/notifications/devices', a.token, { platform: 'plan9', token: uri })).status, 400);
  assert.equal((await app.call('POST', '/notifications/devices', b.token, { platform: 'windows', token: uri })).status, 200);
  assert.deepEqual(await m.dev.deviceTokens(a.user.id, 'windows'), []);
  assert.deepEqual(await m.dev.deviceTokens(b.user.id, 'windows'), [uri]);
  assert.equal((await app.call('DELETE', '/notifications/devices', b.token, { token: uri })).status, 200);
  assert.deepEqual(await m.dev.deviceTokens(b.user.id, 'windows'), []);
});

const cfg: WnsConfig = { tenantId: '11111111-2222-3333-4444-555555555555', clientId: 'client-id', clientSecret: 's3cret' };

test('WNS toast: snooze actions carry the snooze token, text is escaped', () => {
  const x = m.wns.wnsToast({ key: 'k', userId: 'u', title: 'Pay <rent> & "tax"', body: 'Due', path: '/w/1/tasks/today?task=t1', taskId: 't1', snoozeToken: 'tok_1-x' });
  assert.match(x, /^<toast launch="action=open&amp;url=%2Fw%2F1%2Ftasks%2Ftoday%3Ftask%3Dt1&amp;taskId=t1"/);
  assert.match(x, /<text>Pay &lt;rent&gt; &amp; &quot;tax&quot;<\/text>/);
  for (const [label, option] of [
    ['Snooze 10 minutes', '10m'],
    ['Snooze 1 hour', '1h'],
    ['Tomorrow morning', 'tomorrow'],
  ])
    assert.ok(x.includes(`content="${label}" arguments="action=snooze&amp;option=${option}&amp;snoozeToken=tok_1-x" activationType="background"`), label);
  assert.ok(!m.wns.wnsToast({ key: 'k', userId: 'u', title: 't', body: 'b', path: '/' }).includes('<actions>'), 'no token, no actions');
});

test('WNS channel: token request, toast post, refresh on 401, drop on 404/410, errors otherwise', async () => {
  const u = await app.signUp('WinSend');
  const good = 'https://dm3p.notify.windows.com/?token=good0000000000000000';
  const gone = 'https://dm3p.notify.windows.com/?token=gone0000000000000000';
  const lost = 'https://dm3p.notify.windows.com/?token=lost0000000000000000';
  for (const t of [good, gone, lost]) assert.equal((await app.call('POST', '/notifications/devices', u.token, { platform: 'windows', token: t })).status, 200);

  let tokens = 0;
  let rejectOnce = true;
  const posts: { url: string; headers: Record<string, string>; body: string }[] = [];
  const mock = async (url: string, init: { method: string; headers: Record<string, string>; body: string }) => {
    if (url.startsWith('https://login.microsoftonline.com/')) {
      assert.equal(url, `https://login.microsoftonline.com/${cfg.tenantId}/oauth2/v2.0/token`);
      const p = new URLSearchParams(init.body);
      assert.equal(p.get('grant_type'), 'client_credentials');
      assert.equal(p.get('scope'), 'https://wns.windows.com/.default');
      assert.equal(p.get('client_id'), cfg.clientId);
      assert.equal(p.get('client_secret'), cfg.clientSecret);
      tokens++;
      return { status: 200, text: async () => JSON.stringify({ token_type: 'Bearer', expires_in: '86399', access_token: `AT${tokens}` }) };
    }
    posts.push({ url, headers: init.headers, body: init.body });
    if (init.headers.authorization === 'Bearer AT1' && rejectOnce && url === good) {
      rejectOnce = false;
      return { status: 401, text: async () => '' };
    }
    if (url === gone) return { status: 410, text: async () => '' };
    if (url === lost) return { status: 404, text: async () => '' };
    return { status: 200, text: async () => '' };
  };
  const wns = m.wns.wnsChannel(mock, () => cfg);
  const notice = (key: string): Notice => ({ key, userId: u.user.id, title: 'Pay rent', body: 'Due today', path: '/w/1/tasks/today', taskId: 't1', snoozeToken: 'snz' });

  await m.del.deliver(notice('wns-1'), [wns]);
  assert.deepEqual(await m.dev.deviceTokens(u.user.id, 'windows'), [good], 'expired channels (404, 410) dropped');
  assert.equal(tokens, 2, 'one token, one refresh after the 401');
  const first = posts[0];
  assert.equal(first.headers['x-wns-type'], 'wns/toast');
  assert.equal(first.headers['content-type'], 'text/xml');
  assert.match(first.body, /snoozeToken=snz/);
  assert.ok(posts.some((p) => p.url === good && p.headers.authorization === 'Bearer AT2'), 'retried with the fresh token');

  // A stored URI that is not a WNS host is never POSTed to.
  const calls = posts.length;
  await assert.rejects(() => wns.send('https://evil.test/x', notice('wns-2')));
  assert.equal(posts.length, calls);

  // A 500 is a plain error, and the device is kept.
  const failing = m.wns.wnsChannel(async (url) => (url.includes('login.') ? { status: 200, text: async () => '{"access_token":"x","expires_in":3600}' } : { status: 500, text: async () => 'boom' }), () => cfg);
  await assert.rejects(() => failing.send(good, notice('wns-3')), /WNS 500/);
  assert.deepEqual(await m.dev.deviceTokens(u.user.id, 'windows'), [good]);
});

test('WNS channel is off without credentials and does not touch the network', () => {
  let called = false;
  const off = m.wns.wnsChannel(async () => {
    called = true;
    return { status: 200, text: async () => '' };
  }, () => null);
  assert.equal(off.available(), false);
  assert.equal(off.available(), false);
  assert.equal(called, false);
  assert.equal(m.wns.wnsConfig({}), null);
  assert.equal(m.wns.wnsConfig({ WNS_TENANT_ID: 't', WNS_CLIENT_ID: 'c' }), null);
  assert.deepEqual(m.wns.wnsConfig({ WNS_TENANT_ID: 't', WNS_CLIENT_ID: 'c', WNS_CLIENT_SECRET: 's' }), { tenantId: 't', clientId: 'c', clientSecret: 's' });
});

test('WNS toast: XML-illegal characters are stripped, long text is cut on code points', () => {
  const base = { key: 'k', userId: 'u', path: '/' };
  const x = m.wns.wnsToast({ ...base, title: 'a\u0007b\u0000c\u000Bd￾e\uD800f\uDC00g', body: 'ok\u001Fok' });
  assert.match(x, /<text>abcdefg<\/text><text>okok<\/text>/);
  assert.doesNotMatch(x, /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/);
  assert.match(m.wns.wnsToast({ ...base, title: 'tab\there\nnewline', body: 'b' }), /<text>tab\there\nnewline<\/text>/, 'tab and newline are legal');
  assert.match(m.wns.wnsToast({ ...base, title: 'pair 😀 kept', body: 'b' }), /pair 😀 kept/, 'a valid surrogate pair stays');

  // 300 emoji (600 UTF-16 units) is cut to 200 code points, never in the middle of a pair.
  const t = m.wns.wnsToast({ ...base, title: '😀'.repeat(300), body: '😀'.repeat(600) });
  const [, title, body] = /<text>(.*?)<\/text><text>(.*?)<\/text>/.exec(t)!;
  assert.equal(Array.from(title).length, m.wns.WNS_TITLE_MAX);
  assert.equal(Array.from(body).length, m.wns.WNS_BODY_MAX);
  assert.ok(title.endsWith('…') && body.endsWith('…'));
  assert.doesNotMatch(title + body, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, 'no lone surrogates');
  assert.ok(Buffer.byteLength(t) < 5000, 'under the WNS payload cap');
});

test('WNS channel: every request has a timeout, the toast POST never follows redirects', async () => {
  const seen: { url: string; signal?: AbortSignal; redirect?: string }[] = [];
  const ch = m.wns.wnsChannel(async (url, init) => {
    seen.push({ url, signal: init.signal, redirect: init.redirect });
    if (url.startsWith('https://login.')) return { status: 200, text: async () => '{"access_token":"x","expires_in":3600}' };
    return { status: 302, text: async () => '' };
  }, () => cfg);
  const u = await app.signUp('WinRedirect');
  const uri = 'https://dm3p.notify.windows.com/?token=redir0000000000000000';
  assert.equal((await app.call('POST', '/notifications/devices', u.token, { platform: 'windows', token: uri })).status, 200);
  await assert.rejects(() => ch.send(uri, { key: 'k', userId: u.user.id, title: 't', body: 'b', path: '/' }), /WNS 302/);
  assert.equal(seen.length, 2);
  for (const s of seen) assert.ok(s.signal instanceof AbortSignal && !s.signal.aborted, s.url);
  assert.equal(seen[1].redirect, 'manual');
  assert.deepEqual(await m.dev.deviceTokens(u.user.id, 'windows'), [uri], 'a redirect is not "gone"');
});
