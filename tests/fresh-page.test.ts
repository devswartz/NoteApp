// src/lib/freshPage.ts without a browser: a stand-in window, document, navigator and sessionStorage. Each test loads
// its own copy of the module, since what it keeps (leaving, pending, owed) belongs to one page.
import { test } from 'node:test';
import assert from 'node:assert/strict';

type FreshPage = typeof import('../src/lib/freshPage.ts');
interface Fake {
  win: EventTarget & { location: { reload(): void; assign(u: string): void } };
  reloads: number;
  assigned: string[];
  classes: Set<string>;
  store: Map<string, string>;
  online: boolean;
  storageBlocked: boolean;
  now: number;
}

let copy = 0;
async function page(over: Partial<Pick<Fake, 'online' | 'storageBlocked'>> = {}): Promise<{ f: Fake; m: FreshPage }> {
  const f: Fake = { win: null as never, reloads: 0, assigned: [], classes: new Set(), store: new Map(), online: true, storageBlocked: false, now: 1_000_000, ...over };
  f.win = Object.assign(new EventTarget(), { location: { reload: () => void f.reloads++, assign: (u: string) => void f.assigned.push(u) } });
  const g = globalThis as Record<string, unknown>;
  const put = (name: string, value: unknown) => Object.defineProperty(g, name, { value, configurable: true, writable: true });
  put('window', f.win);
  put('document', {
    documentElement: { classList: { add: (c: string) => void f.classes.add(c) } },
    createEvent: () => {
      throw new Error('not here'); // Node has no BeforeUnloadEvent: the plain-event path is the one under test
    },
  });
  Object.defineProperty(g, 'navigator', { configurable: true, get: () => ({ onLine: f.online }) });
  const blocked = () => {
    throw new Error('blocked');
  };
  put('sessionStorage', {
    getItem: (k: string) => (f.storageBlocked ? blocked() : (f.store.get(k) ?? null)),
    setItem: (k: string, v: string) => (f.storageBlocked ? blocked() : void f.store.set(k, v)),
    removeItem: (k: string) => (f.storageBlocked ? blocked() : void f.store.delete(k)),
  });
  delete g.__TAURI_INTERNALS__;
  delete g.Capacitor;
  const m = (await import(`../src/lib/freshPage.ts?copy=${++copy}`)) as FreshPage;
  return { f, m };
}
const tick = () => new Promise((r) => setTimeout(r, 5));
const realNow = Date.now;
const at = (ms: number) => void (Date.now = () => ms);
test.afterEach(() => void (Date.now = realNow));

/** Dispatches the browser's question as leaveWouldAsk does, to see whether a listener of the page still hears it. */
function heard(f: Fake): boolean {
  let n = 0;
  const l = () => void n++;
  f.win.addEventListener('beforeunload', l);
  f.win.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  f.win.removeEventListener('beforeunload', l);
  return n === 1;
}

test('leaveWouldAsk: nobody listening, or a listener with nothing unsaved', async () => {
  const { f, m } = await page();
  assert.equal(m.leaveWouldAsk(), false);
  f.win.addEventListener('beforeunload', () => {});
  assert.equal(m.leaveWouldAsk(), false);
});

test('leaveWouldAsk: every way a listener can make the browser ask', async () => {
  type Ev = Omit<Event, 'returnValue'> & { returnValue: unknown };
  const ways: Record<string, (e: Ev) => unknown> = {
    'preventDefault and an empty returnValue (Documents 0.1.19)': (e) => {
      e.preventDefault();
      e.returnValue = '';
    },
    'preventDefault only (Slides 0.1.8)': (e) => e.preventDefault(),
    'an empty returnValue only': (e) => void (e.returnValue = ''),
    'a text as returnValue, also returned (the Sheets editor’s close service)': (e) => (e.returnValue = 'You have unsaved changes'),
    'returnValue false': (e) => void (e.returnValue = false),
  };
  for (const [name, way] of Object.entries(ways)) {
    const { f, m } = await page();
    f.win.addEventListener('beforeunload', way as unknown as (e: Event) => void);
    assert.equal(m.leaveWouldAsk(), true, name);
  }
  // Not a way to ask: a truthy returnValue that is no text.
  const { f, m } = await page();
  f.win.addEventListener('beforeunload', (e) => void ((e as unknown as Ev).returnValue = true));
  assert.equal(m.leaveWouldAsk(), false);
});

test('leavePage: the page goes, hidden, and its listeners are not asked any more', async () => {
  const { f, m } = await page();
  assert.equal(heard(f), true);
  void m.leavePage();
  assert.equal(f.reloads, 1);
  assert.equal(f.classes.has('leaving'), true);
  assert.equal(heard(f), false);
  assert.equal(m.leaveWouldAsk(), false);
});

test('leavePage: goes where it is told', async () => {
  const { f, m } = await page();
  void m.leavePage(() => f.win.location.assign('/elsewhere'));
  assert.deepEqual([f.reloads, f.assigned], [0, ['/elsewhere']]);
});

test('startOver: one reload, after the caller has finished, however often it is called', async () => {
  const { f, m } = await page();
  assert.equal(m.startOver(), true);
  assert.equal(m.startOver(), true);
  assert.deepEqual([f.reloads, m.startOverPending(), m.startOverWaitsForNetwork(), f.classes.has('leaving')], [0, true, false, true]);
  await tick();
  assert.equal(f.reloads, 1);
});

test('startOver offline: waits for the network, and says so', async () => {
  const { f, m } = await page({ online: false });
  m.startOver();
  await tick();
  assert.deepEqual([f.reloads, m.startOverPending(), m.startOverWaitsForNetwork(), f.classes.has('leaving')], [0, true, true, false]);
  f.online = true;
  f.win.dispatchEvent(new Event('online'));
  assert.equal(f.reloads, 1);
  assert.equal(m.startOverWaitsForNetwork(), false);
});

test('startOver: not in the desktop and mobile shells', async () => {
  const { f, m } = await page();
  (globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  try {
    assert.equal(m.startOver(), false);
    assert.equal(m.startOver({ unasked: true }), false);
    await tick();
    assert.deepEqual([f.reloads, m.startOverPending(), m.reloadOwed()], [0, false, false]);
  } finally {
    delete (globalThis as Record<string, unknown>).__TAURI_INTERNALS__;
  }
});

test('an unasked reload happens once a minute at most; after that it is owed to the next sign-in', async () => {
  at(5_000_000);
  const first = await page();
  assert.equal(first.m.startOver({ unasked: true }), true);
  await tick();
  assert.equal(first.f.reloads, 1);
  const kept = first.f.store;

  // The fresh page, a moment later, loses its session again: it stays.
  at(5_000_000 + 2_000);
  const second = await page();
  for (const [k, v] of kept) second.f.store.set(k, v);
  assert.equal(second.m.startOver({ unasked: true }), false);
  await tick();
  assert.deepEqual([second.f.reloads, second.m.startOverPending(), second.m.reloadOwed(), second.f.classes.has('leaving')], [0, false, true, false]);
  // A sign-out somebody asked for still reloads.
  assert.equal(second.m.startOver(), true);
  await tick();
  assert.equal(second.f.reloads, 1);

  // Later than that minute: reloads again.
  at(5_000_000 + first.m.AUTO_RELOAD_EVERY_MS + 1);
  const third = await page();
  for (const [k, v] of kept) third.f.store.set(k, v);
  assert.equal(third.m.startOver({ unasked: true }), true);
  await tick();
  assert.equal(third.f.reloads, 1);
});

test('an unasked reload that can’t be remembered (storage blocked) does not happen', async () => {
  const { f, m } = await page({ storageBlocked: true });
  assert.equal(m.startOver({ unasked: true }), false);
  await tick();
  assert.deepEqual([f.reloads, m.reloadOwed()], [0, true]);
  // Asked for: reloads without the storage.
  assert.equal(m.startOver(), true);
  await tick();
  assert.equal(f.reloads, 1);
});

test('a clock that went back does not open the door to a second unasked reload', async () => {
  at(9_000_000);
  const { f, m } = await page();
  f.store.set('noteapp.reloadedAt', String(9_000_000 + 30_000));
  assert.equal(m.startOver({ unasked: true }), false);
  assert.equal(m.reloadOwed(), true);
});

test('pageshow from the back/forward cache: a page that had left is loaded afresh, any other is left alone', async () => {
  const shown = (persisted: boolean) => Object.assign(new Event('pageshow'), { persisted });
  const { f, m } = await page();
  f.win.dispatchEvent(shown(true));
  assert.equal(f.reloads, 0);
  void m.leavePage(() => f.win.location.assign('/end-session'));
  f.win.dispatchEvent(shown(false));
  assert.equal(f.reloads, 0);
  f.win.dispatchEvent(shown(true));
  assert.equal(f.reloads, 1);
});

test('sayAfterReload / takeNotice: said now on a page that stays, on the fresh page when this one goes', async () => {
  const stays = await page();
  const said: string[] = [];
  stays.m.sayAfterReload('hello', (s) => void said.push(s));
  assert.deepEqual([said, stays.m.takeNotice()], [['hello'], null]);

  const goes = await page();
  goes.m.startOver();
  goes.m.sayAfterReload('deleted', (s) => void said.push(s));
  assert.equal(said.length, 1);
  assert.equal(goes.m.takeNotice(), 'deleted');
  assert.equal(goes.m.takeNotice(), null); // once

  const blocked = await page({ storageBlocked: true });
  blocked.m.startOver();
  blocked.m.sayAfterReload('deleted', (s) => void said.push(s));
  assert.deepEqual(said, ['hello', 'deleted']); // nowhere to keep it: said now
  assert.equal(blocked.m.takeNotice(), null);
});

test('leavePage: what must close first (beforeLeaving) is waited for, then the page goes', async () => {
  const { f, m } = await page();
  let closed = false;
  m.beforeLeaving(() => new Promise((r) => setTimeout(() => r((closed = true)), 20)));
  // Its own way out: a page of an earlier test may still be reloading `window`, which is this test's by now.
  let gone = 0;
  void m.leavePage(() => void gone++);
  assert.deepEqual([gone, m.isLeaving(), f.classes.has('leaving'), heard(f)], [0, true, true, false]);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual([gone, closed], [1, true]);
});

test('leavePage: nothing to close, or closing that throws or rejects, does not hold the page', async () => {
  const none = await page();
  none.m.beforeLeaving(() => null);
  void none.m.leavePage();
  assert.equal(none.f.reloads, 1, 'synchronously');

  const throws = await page();
  throws.m.beforeLeaving(() => {
    throw new Error('boom');
  });
  void throws.m.leavePage();
  assert.equal(throws.f.reloads, 1, 'synchronously');

  const rejects = await page();
  rejects.m.beforeLeaving(() => Promise.reject(new Error('no')));
  void rejects.m.leavePage();
  await tick();
  assert.equal(rejects.f.reloads, 1);
});

test('leavePage: closing that never finishes holds the page for CLOSE_DOWN_MAX_MS, and it goes once', async () => {
  const { m } = await page();
  let settle: () => void = () => {};
  m.beforeLeaving(() => new Promise<void>((r) => (settle = r)));
  let gone = 0;
  void m.leavePage(() => void gone++);
  await new Promise((r) => setTimeout(r, m.CLOSE_DOWN_MAX_MS - 300));
  assert.equal(gone, 0);
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(gone, 1);
  settle();
  await tick();
  assert.equal(gone, 1, 'not a second time when the closing finishes after all');
});

test('handOver: the page is loaded again after the wait, also when the hand-over throws', async () => {
  const fine = await page();
  let applied = 0;
  fine.m.handOver(() => void applied++, 20);
  assert.deepEqual([applied, fine.f.reloads], [1, 0], 'the new version gets its time first');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(fine.f.reloads, 1);

  const throws = await page();
  assert.doesNotThrow(() =>
    throws.m.handOver(() => {
      throw new Error('boom');
    }, 20),
  );
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(throws.f.reloads, 1, 'no hidden page that never goes');
});
