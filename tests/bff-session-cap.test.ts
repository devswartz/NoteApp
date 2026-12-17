// Per-user cap on web (BFF) sessions: a new sign-in past BFF_SESSIONS_MAX_PER_USER evicts the least recently used
// live sessions; other users, revoked and expired rows are untouched; the housekeeping sweep drops expired rows.
import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestApp, type TestApp } from './helpers/app.ts';
import type { CoreClaims } from '../server/identity/core.ts';

let app: TestApp;
let db: typeof import('../server/db.ts').db;
let sessions: typeof import('../server/identity/sessions.ts');

before(async () => {
  app = await startTestApp();
  db = (await import('../server/db.ts')).db;
  sessions = await import('../server/identity/sessions.ts');
});
after(() => app.close());

let n = 0;
const login = (userId: string) =>
  sessions.createBffSession({ userId, sub: `sub-${userId}`, sid: `sid-${++n}`, tokens: { access_token: 'opaque', token_type: 'Bearer' }, idClaims: {} as CoreClaims, userAgent: 'test' });
const ids = (userId: string) => (db.prepare('SELECT id FROM bff_sessions WHERE user_id = ?').all(userId) as { id: string }[]).map((r) => r.id).sort();
const setSeen = (id: string, iso: string) => db.prepare('UPDATE bff_sessions SET last_seen_at = ? WHERE id = ?').run(iso, id);

test('the default cap is 20', () => {
  delete process.env.BFF_SESSIONS_MAX_PER_USER;
  assert.equal(sessions.bffSessionsMaxPerUser(), 20);
  process.env.BFF_SESSIONS_MAX_PER_USER = 'nonsense';
  assert.equal(sessions.bffSessionsMaxPerUser(), 20);
});

test('over the cap, the least recently used live sessions go; the newest N survive', async () => {
  process.env.BFF_SESSIONS_MAX_PER_USER = '3';
  const a = (await app.signUp('Cap A')).user.id;
  const b = (await app.signUp('Cap B')).user.id;
  await login(b);
  for (let i = 0; i < 3; i++) await login(a);
  const [s1, s2, s3] = ids(a);
  // Make last use differ from creation order: s2 oldest, then s3, then s1.
  setSeen(s2, '2020-01-01T00:00:00.000Z');
  setSeen(s3, '2020-01-02T00:00:00.000Z');
  setSeen(s1, '2020-01-03T00:00:00.000Z');
  await login(a); // 4th → evict s2
  assert.deepEqual(ids(a).filter((x) => [s1, s2, s3].includes(x)), [s1, s3].sort());
  assert.equal(ids(a).length, 3);
  await login(a); // 5th → evict s3
  assert.ok(!ids(a).includes(s3));
  assert.ok(ids(a).includes(s1));
  assert.equal(ids(a).length, 3);
  assert.equal(ids(b).length, 1, 'another user is untouched');
});

test('revoked and expired sessions do not count towards the cap', async () => {
  process.env.BFF_SESSIONS_MAX_PER_USER = '2';
  const u = (await app.signUp('Cap C')).user.id;
  await login(u);
  await login(u);
  const [x, y] = ids(u);
  db.prepare('UPDATE bff_sessions SET revoked_at = ? WHERE id = ?').run(new Date().toISOString(), x);
  db.prepare('UPDATE bff_sessions SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', y);
  await login(u);
  await login(u);
  const all = ids(u);
  assert.ok(all.includes(x) && all.includes(y), 'dead rows are left to the sweeper, not evicted');
  assert.equal(all.length, 4);
});

test('the housekeeping sweep deletes expired sessions', async () => {
  const u = (await app.signUp('Cap D')).user.id;
  await login(u);
  const [id] = ids(u);
  db.prepare('UPDATE bff_sessions SET expires_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', id);
  await sessions.pruneIdentity();
  assert.deepEqual(ids(u), []);
});
