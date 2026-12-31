// The browser side of a sign-out the server has not heard of yet (src/lib/signOutPending.ts): what is written down,
// when it is removed, and what is never sent. The server side is tests/sign-out-bound.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSignOutPending, FRESH_LOGIN_KEY, SIGN_OUT_PENDING_KEY, WEB_SESSION_KEY, type LogoutAnswer, type SessionName } from '../src/lib/signOutPending.ts';

type Answer = LogoutAnswer | null | Error;

/** Device storage; `blocked` keeps nothing (private mode, storage switched off). */
function storage(blocked = false) {
  const data = new Map<string, string>();
  return {
    data,
    get: (k: string) => data.get(k) ?? null,
    set: (k: string, v: string) => void (blocked || data.set(k, v)),
    remove: (k: string) => void data.delete(k),
  };
}

/** One tab: its own module instance on storage that may be shared. `answers` are what the server says, in turn. */
function tab(kv = storage(), answers: Answer[] = [], names: (SessionName | null)[] = []) {
  const sent: (string | null)[] = [];
  let n = 0;
  let queue = Promise.resolve();
  const s = createSignOutPending({
    kv,
    send: async (ref) => {
      sent.push(ref);
      const a = answers.shift() ?? null;
      if (a instanceof Error) throw a;
      return a;
    },
    name: async () => names.shift() ?? null,
    lock: (fn) => {
      const run = queue.then(fn);
      queue = run.then(
        () => {},
        () => {},
      );
      return run;
    },
    newId: () => `id-${++n}`,
  });
  return { s, kv, sent, answers };
}
const ended = (endSessionUrl: string | null = 'https://core.example/session/end?x=1'): LogoutAnswer => ({ status: 200, ok: true, session: 'ended', endSessionUrl });
/** Sign out of the session the tabs know as `ref` (null: none of them knows a name). */
const signOut = (s: ReturnType<typeof createSignOutPending>, ref: string | null) => {
  if (ref) s.rememberSession(ref, true);
  return s.begin();
};
const stored = (kv: ReturnType<typeof storage>) => JSON.parse(kv.get(SIGN_OUT_PENDING_KEY) ?? 'null');

test('a sign-out the server answered leaves nothing behind', async () => {
  const t = tab(storage(), [ended()]);
  t.s.rememberSession('ref-a', true);
  assert.equal(t.s.session(), 'ref-a');
  const r = await t.s.begin();
  assert.deepEqual(r, { outcome: 'ended', done: true, endSessionUrl: 'https://core.example/session/end?x=1' });
  assert.deepEqual(t.sent, ['ref-a']);
  assert.equal(t.s.pending(), null);
  assert.equal(t.kv.get(WEB_SESSION_KEY), null);
  assert.equal(t.s.freshLoginOwed(), false);
  assert.deepEqual(await t.s.settle(), { outcome: 'nothing', done: true, endSessionUrl: null });
});

test('what is written down: an id and the session name, nothing else, and before the request goes out', async () => {
  const kv = storage();
  let seenAtSend: unknown;
  const s = createSignOutPending({
    kv,
    send: async () => {
      seenAtSend = stored(kv);
      return null;
    },
    name: async () => null,
    lock: (fn) => fn(),
    newId: () => 'id-1',
  });
  s.rememberSession('ref-a', true);
  await signOut(s, 'ref-a');
  assert.deepEqual(seenAtSend, { v: 1, id: 'id-1', ref: 'ref-a' });
  assert.deepEqual([...kv.data.keys()], [SIGN_OUT_PENDING_KEY]);
});

for (const [name, answer] of [
  ['no network', null],
  ['a request that threw', new Error('aborted')],
  ['500', { status: 500 }],
  ['502', { status: 502 }],
  ['429', { status: 429 }],
  ['401', { status: 401 }],
  ['a refusal that is not about the CSRF token', { status: 403, code: 'csrf_origin' }],
  ['a redirect', { status: 302 }],
] as [string, Answer][]) {
  test(`no certain answer (${name}): the sign-out stays written down`, async () => {
    const t = tab(storage(), [answer]);
    const r = await signOut(t.s, 'ref-a');
    assert.deepEqual(r, { outcome: 'unfinished', done: false, endSessionUrl: null });
    assert.deepEqual(stored(t.kv), { v: 1, id: 'id-1', ref: 'ref-a' });
    assert.equal(t.s.freshLoginOwed(), true);
    assert.deepEqual(t.sent, ['ref-a'], 'sent once: no retry inside one attempt');
  });
}

test('it survives a reload and a closed tab, and is finished by the next page', async () => {
  const kv = storage();
  await signOut(tab(kv, [null]).s, 'ref-a');
  // A new page on the same storage: still pending, still offline, still pending.
  const next = tab(kv, [null, { status: 503 }, ended(null)]);
  assert.deepEqual(next.s.pending(), { v: 1, id: 'id-1', ref: 'ref-a' });
  assert.equal((await next.s.settle()).outcome, 'unfinished');
  assert.equal((await next.s.settle()).outcome, 'unfinished');
  assert.ok(next.s.pending());
  // The network is back.
  assert.deepEqual(await next.s.settle(), { outcome: 'ended', done: true, endSessionUrl: null });
  assert.deepEqual(next.sent, ['ref-a', 'ref-a', 'ref-a'], 'always for the session it was meant for');
  assert.equal(next.s.pending(), null);
  // Finished late and without the core's sign-out: the next sign-in asks the core for a fresh login.
  assert.equal(kv.get(FRESH_LOGIN_KEY), '1');
  assert.equal(next.s.freshLoginOwed(), true);
  next.s.rememberSession('ref-b', true);
  assert.equal(next.s.freshLoginOwed(), false);
});

test('finished late with the core sign-out: nothing more is owed', async () => {
  const kv = storage();
  await signOut(tab(kv, [null]).s, 'ref-a');
  const next = tab(kv, [{ status: 200, ok: true, session: 'none', endSessionUrl: 'https://core.example/end' }]);
  assert.deepEqual(await next.s.settle(), { outcome: 'none', done: true, endSessionUrl: 'https://core.example/end' });
  assert.equal(next.s.freshLoginOwed(), false);
});

const other: LogoutAnswer = { status: 200, ok: true, session: 'other', endSessionUrl: null };

test('pressed with the server in reach: the session the browser holds now is the one named, whatever this tab believed', async () => {
  const kv = storage();
  // This tab last heard ref-a; another tab has signed in again since, but storage was never told (or keeps nothing).
  const t = tab(kv, [ended()], [{ signedIn: true, ref: 'ref-b' }]);
  t.s.rememberSession('ref-a', true);
  assert.equal((await t.s.begin()).outcome, 'ended');
  assert.deepEqual(t.sent, ['ref-b'], 'the name the server gave at the press');
  assert.equal(t.s.pending(), null);
});

test('pressed with the server in reach, the answer to the sign-out lost: the entry carries the sure name', async () => {
  const kv = storage();
  const t = tab(kv, [null], [{ signedIn: true, ref: 'ref-b' }]);
  t.s.rememberSession('ref-a', true);
  assert.equal((await t.s.begin()).outcome, 'unfinished');
  assert.deepEqual(stored(kv), { v: 1, id: 'id-1', ref: 'ref-b', sure: true });
  // It did reach the server: the retry hears that nothing is live, and the core's sign-out can still follow.
  const next = tab(kv, [{ status: 200, ok: true, session: 'none', endSessionUrl: 'https://core.example/end' }]);
  assert.deepEqual(await next.s.settle(), { outcome: 'none', done: true, endSessionUrl: 'https://core.example/end' });
  assert.deepEqual(next.sent, ['ref-b']);
});

test("pressed without the server: the newest name any tab stored is used, not this tab's own", async () => {
  const kv = storage();
  const one = tab(kv, [null]);
  one.s.rememberSession('ref-a', true);
  // Another tab signs in again: the shared name moves on.
  tab(kv).s.rememberSession('ref-b', true);
  assert.equal(one.s.session(), 'ref-b');
  assert.equal((await one.s.begin()).outcome, 'unfinished');
  assert.deepEqual(stored(kv), { v: 1, id: 'id-1', ref: 'ref-b' });
  assert.deepEqual(one.sent, ['ref-b']);
});

test('a session check that fails or names nothing leaves the stored name in the entry', async () => {
  for (const name of [null, { signedIn: true, ref: null }, { signedIn: false, ref: null }] as (SessionName | null)[]) {
    const t = tab(storage(), [null], [name]);
    await signOut(t.s, 'ref-a');
    assert.deepEqual(stored(t.kv), { v: 1, id: 'id-1', ref: 'ref-a' });
  }
});

test('a sure name and the browser holds another session: that is a sign-in after the press, it stays', async () => {
  const kv = storage();
  // The sign-out is in flight when another tab signs in: the server finds the newer session under the cookie.
  const t = tab(kv, [other], [{ signedIn: true, ref: 'ref-a' }]);
  assert.deepEqual(await signOut(t.s, 'ref-a'), { outcome: 'other', done: true, endSessionUrl: null });
  assert.equal(t.s.pending(), null);
  assert.equal(kv.get(FRESH_LOGIN_KEY), null);
  assert.deepEqual(t.sent, ['ref-a'], 'not sent again for the newer session');

  // The same on a later retry.
  const late = tab(storage(), [null, other], [{ signedIn: true, ref: 'ref-a' }]);
  await signOut(late.s, 'ref-a');
  assert.deepEqual(await late.s.settle(), { outcome: 'other', done: true, endSessionUrl: null });
  assert.deepEqual(late.sent, ['ref-a', 'ref-a']);
});

test('a sign-in started while it was pending and the browser holds another session: the new session stays', async () => {
  const kv = storage();
  await signOut(tab(kv, [null]).s, 'ref-a');
  const next = tab(kv, [other]);
  next.s.markSignIn();
  assert.deepEqual(await next.s.settle(), { outcome: 'other', done: true, endSessionUrl: null });
  assert.equal(next.s.pending(), null);
  assert.deepEqual(next.sent, ['ref-a']);
});

test('a name that was not sure and the browser holds another session: not finished, not ended unasked, not used', async () => {
  const kv = storage();
  await signOut(tab(kv, [null]).s, 'ref-a');
  const next = tab(kv, [other, ended(null)]);
  // It may be the session that was meant (the stored name was old), or a newer one: nobody can tell.
  assert.deepEqual(await next.s.settle(), { outcome: 'unknown', done: false, endSessionUrl: null });
  assert.deepEqual(stored(kv), { v: 1, id: 'id-1', ref: null });
  for (let i = 0; i < 3; i++) assert.equal((await next.s.settle()).outcome, 'unknown');
  assert.deepEqual(next.sent, ['ref-a'], 'no automatic retry ends a session it cannot name');
  assert.equal(next.s.freshLoginOwed(), true);
  // The person presses Sign in: whatever the browser holds is ended first.
  assert.equal((await next.s.settle({ asked: true })).outcome, 'ended');
  assert.deepEqual(next.sent, ['ref-a', null]);
  assert.equal(next.s.pending(), null);
});

test('the same when the person presses Sign in: the session the browser holds is ended before the new one starts', async () => {
  const kv = storage();
  await signOut(tab(kv, [null]).s, 'ref-a');
  const next = tab(kv, [other, ended(null)]);
  assert.equal((await next.s.settle({ asked: true })).outcome, 'ended');
  assert.deepEqual(next.sent, ['ref-a', null]);
  assert.equal(next.s.pending(), null);
});

test('a refusal for the CSRF token is sent once more, for the same session; a second one waits', async () => {
  const t = tab(storage(), [{ status: 403, code: 'csrf_token' }, ended()]);
  assert.equal((await signOut(t.s, 'ref-a')).outcome, 'ended');
  assert.deepEqual(t.sent, ['ref-a', 'ref-a']);

  const u = tab(storage(), [{ status: 403, code: 'csrf_token' }, { status: 403, code: 'csrf_token' }, ended()]);
  assert.equal((await signOut(u.s, 'ref-a')).outcome, 'unfinished');
  assert.equal(u.sent.length, 2);
  assert.ok(u.s.pending());
});

test('a server without web sessions (404): nothing to end, nothing kept', async () => {
  const t = tab(storage(), [{ status: 404, error: true }]);
  assert.deepEqual(await signOut(t.s, null), { outcome: 'none', done: true, endSessionUrl: null });
  assert.equal(t.s.pending(), null);
  assert.equal(t.s.freshLoginOwed(), false);
});

test('a session nobody can name: sent at the sign-out itself, never again by itself, only when the person signs in', async () => {
  const kv = storage();
  const first = tab(kv, [null]);
  assert.equal((await signOut(first.s, null)).outcome, 'unfinished');
  assert.deepEqual(first.sent, [null]);

  const next = tab(kv, [ended(null)]);
  for (let i = 0; i < 3; i++) assert.deepEqual(await next.s.settle(), { outcome: 'unknown', done: false, endSessionUrl: null });
  assert.deepEqual(next.sent, [], 'nothing goes out unasked: it could end a session it was not meant for');
  assert.ok(next.s.pending());
  assert.equal((await next.s.settle({ asked: true })).outcome, 'ended');
  assert.deepEqual(next.sent, [null]);
  assert.equal(next.s.pending(), null);
});

test('something unreadable under the key counts as a sign-out for a session nobody can name', async () => {
  for (const raw of ['{', '"x"', '{"ref":"ref-a"}', '[]', '1']) {
    const kv = storage();
    kv.set(SIGN_OUT_PENDING_KEY, raw);
    const t = tab(kv, [ended()]);
    assert.deepEqual(t.s.pending(), { v: 1, id: 'unreadable', ref: null }, raw);
    assert.equal((await t.s.settle()).outcome, 'unknown');
    assert.deepEqual(t.sent, []);
    assert.equal((await t.s.settle({ asked: true })).done, true);
    assert.equal(kv.get(SIGN_OUT_PENDING_KEY), null);
  }
});

test('storage that keeps nothing: the page stays signed out and still finishes the sign-out', async () => {
  const t = tab(storage(true), [null, { status: 500 }, ended()]);
  t.s.rememberSession('ref-a', true);
  assert.equal(t.s.session(), 'ref-a', 'known for this page');
  assert.equal((await t.s.begin()).outcome, 'unfinished');
  assert.deepEqual(t.s.pending(), { v: 1, id: 'id-1', ref: 'ref-a' });
  assert.equal(t.s.freshLoginOwed(), true);
  assert.equal((await t.s.settle()).outcome, 'unfinished');
  assert.equal((await t.s.settle()).outcome, 'ended');
  assert.equal(t.s.pending(), null);
  assert.deepEqual(await t.s.settle(), { outcome: 'nothing', done: true, endSessionUrl: null });
  // Signing in is never held up by it: with nothing pending there is nothing to wait for.
  t.s.drop();
  t.s.markSignIn();
  assert.equal(t.s.pending(), null);
});

test('two tabs: one attempt at a time, and the tab that waited finds it done', async () => {
  const kv = storage();
  await signOut(tab(kv, [null]).s, 'ref-a');
  let release!: (a: LogoutAnswer) => void;
  const held = new Promise<LogoutAnswer>((r) => (release = r));
  let chain = Promise.resolve();
  const lock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn);
    chain = run.then(
      () => {},
      () => {},
    );
    return run;
  };
  const sent: string[] = [];
  const make = (name: string) =>
    createSignOutPending({
      kv,
      send: async () => {
        sent.push(name);
        return held;
      },
      name: async () => null,
      lock,
      newId: () => 'unused',
    });
  const a = make('a').settle();
  const b = make('b').settle();
  release(ended());
  assert.equal((await a).outcome, 'ended');
  assert.deepEqual(await b, { outcome: 'nothing', done: true, endSessionUrl: null });
  assert.deepEqual(sent, ['a'], 'the session is asked to end once');
});

test('an answer for an older entry never removes a newer one', async () => {
  const kv = storage();
  let release!: (a: LogoutAnswer) => void;
  const slow = new Promise<LogoutAnswer>((r) => (release = r));
  const old = createSignOutPending({ kv, send: () => slow, name: async () => null, lock: (fn) => fn(), newId: () => 'old' });
  const first = signOut(old, 'ref-a');
  // Meanwhile: signed in again and signed out again in another tab, offline.
  const newer = createSignOutPending({ kv, send: async () => null, name: async () => null, lock: (fn) => fn(), newId: () => 'new' });
  await signOut(newer, 'ref-b');
  release(ended());
  assert.equal((await first).outcome, 'ended');
  assert.deepEqual(stored(kv), { v: 1, id: 'new', ref: 'ref-b' });
  assert.ok(newer.pending());
});

test('signing in while the server keeps answering with errors: the entry is marked, or dropped when the session has no name', async () => {
  const kv = storage();
  const t = tab(kv, [{ status: 500 }, { status: 500 }]);
  await signOut(t.s, 'ref-a');
  assert.equal((await t.s.settle({ asked: true })).outcome, 'unfinished');
  t.s.markSignIn();
  assert.deepEqual(stored(kv), { v: 1, id: 'id-1', ref: 'ref-a', signIn: true });
  assert.deepEqual(tab(kv).s.pending(), { v: 1, id: 'id-1', ref: 'ref-a', signIn: true }, 'kept over the trip to the sign-in page');
  // Still pending, still for the old session: the mark changes nothing about what is sent.
  const back = tab(kv, [ended(null)]);
  assert.equal((await back.s.settle()).outcome, 'ended');
  assert.deepEqual(back.sent, ['ref-a']);

  const u = tab(storage(), [null, { status: 500 }]);
  await signOut(u.s, null);
  u.s.markSignIn();
  assert.deepEqual(stored(u.kv), { v: 1, id: 'id-1', ref: null }, 'a nameless entry is not marked: there is nothing to compare with');
  assert.equal((await u.s.settle({ asked: true })).outcome, 'unfinished');
  u.s.drop();
  assert.equal(u.s.pending(), null);
  assert.equal(u.kv.get(FRESH_LOGIN_KEY), '1');
  assert.equal(u.s.freshLoginOwed(), true);
});

test('nothing personal or secret is stored', async () => {
  const kv = storage();
  const t = tab(kv, [null]);
  t.s.rememberSession('0123456789abcdef0123456789abcdef', true);
  await t.s.begin();
  t.s.markSignIn();
  for (const [key, value] of kv.data) {
    assert.ok([SIGN_OUT_PENDING_KEY, FRESH_LOGIN_KEY, WEB_SESSION_KEY].includes(key));
    assert.match(value, /^(1|\{"v":1,"id":"id-1","ref":"[0-9a-f]{32}","signIn":true\})$/);
  }
});

for (const [name, answer] of [
  ['a page from a captive portal (200, not JSON)', { status: 200 }],
  ['an empty 204', { status: 204 }],
  ["a 404 that is not the server's own", { status: 404 }],
  ['JSON without ok', { status: 200, session: 'ended', endSessionUrl: null }],
  ['ok that is not true', { status: 200, ok: false, session: 'ended', endSessionUrl: null }],
  ['a result this client does not know', { status: 200, ok: true, session: 'later', endSessionUrl: null }],
  ['ok alone', { status: 200, ok: true }],
] as [string, LogoutAnswer][]) {
  test(`an answer that is not the server's own (${name}) leaves the sign-out unfinished`, async () => {
    const t = tab(storage(), [answer, ended()]);
    assert.deepEqual(await signOut(t.s, 'ref-a'), { outcome: 'unfinished', done: false, endSessionUrl: null });
    assert.deepEqual(stored(t.kv), { v: 1, id: 'id-1', ref: 'ref-a' });
    assert.equal((await t.s.settle()).outcome, 'ended', 'and it ends when the server itself answers');
  });
}

test('a server from before sessions had names (deploy, rollback): its answer finishes the sign-out, no loop', async () => {
  // It names no session at the check, ignores `for`, ends the session the cookie holds and answers without `session`.
  const t = tab(storage(), [{ status: 200, ok: true, endSessionUrl: 'https://core.example/end' }], [{ signedIn: true, ref: null }]);
  assert.deepEqual(await signOut(t.s, 'ref-a'), { outcome: 'ended', done: true, endSessionUrl: 'https://core.example/end' });
  assert.equal(t.s.pending(), null);
  const u = tab(storage(), [null, { status: 200, ok: true, endSessionUrl: null }]);
  await signOut(u.s, null);
  assert.equal((await u.s.settle({ asked: true })).done, true);
  assert.equal(u.s.pending(), null);
});

test('an entry in a format this client does not know: a sign-out for a session nobody can name', async () => {
  for (const raw of [
    '{"v":2,"id":"x","ref":"ref-a"}',
    '{"v":2,"id":"x","ref":"ref-a","sure":true,"signIn":true}',
    '{"v":"1","id":"x","ref":"ref-a"}',
    '{"id":"x","ref":"ref-a"}',
    '{"v":0,"id":"x","session":"ref-a"}',
  ]) {
    const kv = storage();
    kv.set(SIGN_OUT_PENDING_KEY, raw);
    const t = tab(kv, [ended(null)]);
    assert.deepEqual(t.s.pending(), { v: 1, id: 'unreadable', ref: null }, raw);
    assert.equal(t.s.freshLoginOwed(), true, 'the app stays signed out');
    assert.equal((await t.s.settle()).outcome, 'unknown');
    assert.deepEqual(t.sent, [], 'its fields are not trusted: nothing is sent for them');
    t.s.markSignIn();
    assert.equal(kv.get(SIGN_OUT_PENDING_KEY), raw, 'not rewritten by a sign-in mark');
    assert.equal((await t.s.settle({ asked: true })).done, true);
    assert.deepEqual(t.sent, [null]);
    assert.equal(kv.get(SIGN_OUT_PENDING_KEY), null);
  }
});

test('sure is kept only with a name', async () => {
  const kv = storage();
  kv.set(SIGN_OUT_PENDING_KEY, '{"v":1,"id":"x","ref":null,"sure":true}');
  assert.deepEqual(tab(kv).s.pending(), { v: 1, id: 'x', ref: null });
});
