// Which accounts skip email verification: the very first account (bootstrap) and every account on a server with no
// SMTP. An address in ADMIN_EMAILS never does, not even as the first account: it is an instance admin only once the
// mailbox is proven. Needs an empty database, hence its own file.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { startTestApp, type TestApp } from './helpers/app.ts';

process.env.MAIL_QUIET = '1';
process.env.SMTP_HOST = 'smtp.example.test'; // mail is configured, so verification is required
process.env.ADMIN_EMAILS = 'Boss@example.com';
const sent: string[] = [];
const texts = new Map<string, string>();
const { setMailTransport } = await import('../server/mail.ts');
const transport = nodemailer.createTransport({ jsonTransport: true });
transport.sendMail = (async (m: { to: string; text?: string }) => {
  sent.push(String(m.to));
  texts.set(String(m.to), String(m.text ?? ''));
  return { messageId: 'x' };
}) as unknown as typeof transport.sendMail;
setMailTransport(transport);

let app: TestApp;
before(async () => {
  app = await startTestApp();
});
after(async () => {
  setMailTransport(undefined);
  await app.close();
});

const register = (email: string) => app.call('POST', '/auth/register', undefined, { name: 'Pat', email, password: 'password123' });
const settle = () => new Promise((r) => setTimeout(r, 100));

test('with SMTP: an ADMIN_EMAILS address must confirm its mailbox before it is an admin, even as the first account', async () => {
  const { db } = await import('../server/db.ts');
  assert.equal((db.prepare("SELECT COUNT(*) AS n FROM users WHERE id <> 'deleted-user'").get() as { n: number }).n, 0, 'empty server');
  const boss = await register('boss@example.com'); // ADMIN_EMAILS is case-insensitive
  assert.equal(boss.status, 200);
  assert.equal(boss.data.user.emailVerified, false);
  for (const p of ['/admin/me', '/admin/stats', '/workspaces']) assert.equal((await app.call('GET', p, boss.data.accessToken)).status, 403, p);
  const { isInstanceAdmin } = await import('../server/admin.ts');
  assert.equal(await isInstanceAdmin(boss.data.user), false, 'not an admin by address alone');

  await settle();
  const token = /verify-email\?token=([\w-]+)/.exec(texts.get('boss@example.com') ?? '')?.[1];
  assert.ok(token, 'the confirmation went to the listed mailbox');
  assert.equal((await app.call('POST', '/auth/verify-email', undefined, { token })).status, 200);
  assert.equal((await app.call('GET', '/admin/stats', boss.data.accessToken)).status, 200, 'an admin once confirmed');

  // Back to an empty server for the bootstrap test below.
  const { deleteAccount } = await import('../server/accounts.ts');
  assert.ok(await deleteAccount(boss.data.user.id));
  sent.length = 0;
});

test('with SMTP: the first account is verified (bootstrap), everyone else is not', async () => {
  const first = await register('founder@example.com');
  assert.equal(first.data.user.emailVerified, true);
  assert.equal((await app.call('GET', '/workspaces', first.data.accessToken)).status, 200);

  const plain = await register('plain@example.com');
  assert.equal(plain.data.user.emailVerified, false);
  assert.equal((await app.call('GET', '/workspaces', plain.data.accessToken)).status, 403);

  await settle();
  assert.deepEqual(sent, ['plain@example.com'], 'only the unverified account is mailed');
});

test('without SMTP everyone is verified, even with the same configuration otherwise', async () => {
  delete process.env.SMTP_HOST;
  setMailTransport(undefined);
  try {
    const r = await register('anyone@example.com');
    assert.equal(r.data.user.emailVerified, true);
    assert.equal((await app.call('GET', '/workspaces', r.data.accessToken)).status, 200);
  } finally {
    process.env.SMTP_HOST = 'smtp.example.test';
  }
});
