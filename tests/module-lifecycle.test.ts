// src/modules/lifecycle.ts (the host side of the module sign-out contract) with stand-in modules: every way a package
// entry can answer, or fail to. No browser: a stand-in window and document, as in tests/fresh-page.test.ts. Each test
// loads its own copy of lifecycle.ts (what it keeps belongs to one page); they share one freshPage.ts, so the tests
// that make the page leave come last.
import { test } from 'node:test';
import assert from 'node:assert/strict';

type Lifecycle = typeof import('../src/modules/lifecycle.ts');
type FreshPage = typeof import('../src/lib/freshPage.ts');

const win = Object.assign(new EventTarget(), { location: { reload: () => void reloads++, assign: () => {} } });
let reloads = 0;
{
  const g = globalThis as Record<string, unknown>;
  const put = (name: string, value: unknown) => Object.defineProperty(g, name, { value, configurable: true, writable: true });
  put('window', win);
  put('document', {
    documentElement: { classList: { add: () => {} } },
    createEvent: () => {
      throw new Error('not here');
    },
  });
  Object.defineProperty(g, 'navigator', { configurable: true, get: () => ({ onLine: true }) });
  const store = new Map<string, string>();
  put('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) });
}

let copy = 0;
const host = async () => (await import(`../src/modules/lifecycle.ts?copy=${++copy}`)) as Lifecycle;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const never = () => new Promise<void>(() => {});
/** How long `p` took to settle, in ms. */
async function took(p: Promise<unknown>): Promise<number> {
  const t0 = performance.now();
  await p;
  return performance.now() - t0;
}
/** A module of the page that asks the browser's question while `on.dirty`: what packages without the export do. */
function oldStyleModule() {
  const on = { dirty: true };
  const l = (e: Event) => void (on.dirty && e.preventDefault());
  win.addEventListener('beforeunload', l);
  return { on, off: () => win.removeEventListener('beforeunload', l) };
}

test('unstoredWork: true, false, and every answer that is none', async () => {
  const m = await host();
  const entries: Record<string, unknown> = {
    yes: { hasUnstoredWork: () => true },
    no: { hasUnstoredWork: () => false },
    missing: { default: () => null },
    throws: {
      hasUnstoredWork: () => {
        throw new Error('boom');
      },
    },
    text: { hasUnstoredWork: () => 'true' },
    one: { hasUnstoredWork: () => 1 },
    nothing: { hasUnstoredWork: () => undefined },
    promise: { hasUnstoredWork: () => Promise.resolve(true) },
    notAFunction: { hasUnstoredWork: true },
    getterThrows: Object.defineProperty({}, 'hasUnstoredWork', {
      get: () => {
        throw new Error('boom');
      },
    }),
  };
  for (const [id, entry] of Object.entries(entries)) assert.equal(m.moduleLoaded(id)(entry), entry, 'the entry is passed on');
  assert.deepEqual(m.unstoredWork(), { yes: ['yes'], unknown: ['missing', 'throws', 'text', 'one', 'nothing', 'promise', 'notAFunction', 'getterThrows'] });
  assert.deepEqual(m.workToLose(), ['yes']);
  assert.equal(m.anyModuleLoaded(), true);
});

test('unstoredWork: nothing loaded, and an import that gave no namespace', async () => {
  const m = await host();
  assert.equal(m.anyModuleLoaded(), false);
  assert.equal(m.moduleLoaded('odd')(undefined), undefined);
  assert.equal(m.anyModuleLoaded(), false);
  assert.deepEqual(m.unstoredWork(), { yes: [], unknown: [] });
  assert.equal(m.workToLose(), null);
});

test('workToLose: a module without the export is still heard through its beforeunload listener', async () => {
  const m = await host();
  m.moduleLoaded('sheets')({ default: () => null });
  const old = oldStyleModule();
  try {
    assert.deepEqual(m.workToLose(), [], 'asks, without naming a module');
    old.on.dirty = false;
    assert.equal(m.workToLose(), null);
  } finally {
    old.off();
  }
});

test('workToLose: a module that throws or answers nonsense does not hide the others, nor the beforeunload check', async () => {
  const m = await host();
  m.moduleLoaded('docs')({
    hasUnstoredWork: () => {
      throw new Error('boom');
    },
  });
  m.moduleLoaded('slides')({ hasUnstoredWork: () => 'yes' });
  assert.equal(m.workToLose(), null);
  const old = oldStyleModule();
  try {
    assert.deepEqual(m.workToLose(), []);
  } finally {
    old.off();
  }
  m.moduleLoaded('files')({ hasUnstoredWork: () => true });
  assert.deepEqual(m.workToLose(), ['files']);
});

test('workToLose: a module that says false does not silence another module’s beforeunload question', async () => {
  const m = await host();
  m.moduleLoaded('docs')({ hasUnstoredWork: () => false });
  const old = oldStyleModule();
  try {
    assert.deepEqual(m.workToLose(), []);
  } finally {
    old.off();
  }
});

test('endModules: unmount first, then dispose of every loaded module, mounted or not', async () => {
  const m = await host();
  const log: string[] = [];
  let closedSeen = 0;
  m.moduleLoaded('docs')({ dispose: async () => void log.push('dispose docs') });
  m.moduleLoaded('files')({ dispose: async () => void log.push('dispose files') }); // loaded, not mounted
  m.moduleLoaded('sheets')({ default: () => null }); // no export
  const gone = m.moduleMounted();
  // ModuleHost: renders nothing once the modules are closed; its effect's cleanup reports the unmount.
  m.onModulesClosed(() => {
    closedSeen++;
    setTimeout(() => {
      log.push('unmounted');
      gone();
    }, 20);
  });
  assert.equal(m.modulesClosed(), false);
  const done = m.endModules();
  assert.equal(m.modulesClosed(), true);
  assert.deepEqual(log, [], 'nothing is disposed while a module is still on the page');
  await done;
  assert.deepEqual(log, ['unmounted', 'dispose docs', 'dispose files']);
  assert.equal(closedSeen, 1);
});

test('endModules: once per page, however often it is called', async () => {
  const m = await host();
  let n = 0;
  m.moduleLoaded('docs')({ dispose: async () => void n++ });
  const a = m.endModules();
  assert.equal(m.endModules(), a);
  await a;
  await m.endModules();
  assert.equal(n, 1);
});

test('endModules: a mounted module that does not leave is disposed anyway', async () => {
  const m = await host();
  let disposed = false;
  m.moduleLoaded('docs')({ dispose: async () => void (disposed = true) });
  m.moduleMounted(); // never reports its unmount
  const ms = await took(m.endModules());
  assert.equal(disposed, true);
  assert.ok(ms >= m.UNMOUNT_WAIT_MS - 20 && ms < m.UNMOUNT_WAIT_MS + 500, `${ms} ms`);
});

test('endModules: dispose that throws, rejects, returns nonsense or is no function: the others are still disposed', async () => {
  const m = await host();
  const log: string[] = [];
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => void unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    m.moduleLoaded('throws')({
      dispose: () => {
        throw new Error('boom');
      },
    });
    m.moduleLoaded('rejects')({ dispose: () => Promise.reject(new Error('no')) });
    m.moduleLoaded('rejectsLater')({ dispose: () => sleep(10).then(() => Promise.reject(new Error('later'))) });
    m.moduleLoaded('sync')({ dispose: () => void log.push('sync') });
    m.moduleLoaded('number')({ dispose: () => 7 });
    m.moduleLoaded('notAFunction')({ dispose: 'yes' });
    m.moduleLoaded('getterThrows')(
      Object.defineProperty({}, 'dispose', {
        get: () => {
          throw new Error('boom');
        },
      }),
    );
    m.moduleLoaded('good')({ dispose: async () => void log.push('good') });
    const ms = await took(m.endModules());
    assert.deepEqual(log, ['sync', 'good']);
    assert.ok(ms < 500, `no waiting for a module that failed: ${ms} ms`);
    await sleep(30);
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('endModules: dispose that hangs: the host goes on after DISPOSE_WAIT_MS, and the others were disposed at once', async () => {
  const m = await host();
  const log: string[] = [];
  m.moduleLoaded('hangs')({ dispose: never });
  m.moduleLoaded('good')({ dispose: async () => void log.push('good') });
  const done = m.endModules();
  await sleep(20);
  assert.deepEqual(log, ['good'], 'not kept waiting by the one before it');
  const ms = 20 + (await took(done));
  assert.ok(ms >= m.DISPOSE_WAIT_MS - 50 && ms < m.DISPOSE_WAIT_MS + 1_000, `${ms} ms`);
});

test('a package that finishes loading after the modules were ended is disposed at once', async () => {
  const m = await host();
  await m.endModules();
  let disposed = 0;
  m.moduleLoaded('files')({ dispose: async () => void disposed++ });
  assert.equal(disposed, 1);
  m.moduleLoaded('bad')({
    dispose: () => {
      throw new Error('boom');
    },
  });
});

// From here on the page leaves: freshPage.ts is one copy for the whole file.
test('a module that says "unstored" for good (Slides: a kept deck that was trashed or unshared): asked each time, ended once, never waited for', async () => {
  const m = await host();
  let disposed = 0;
  // Slides 0.1.10 answers false after dispose(); this one keeps saying true, which the host must survive as well.
  m.moduleLoaded('slides')({ hasUnstoredWork: () => true, dispose: async () => void disposed++ });
  assert.deepEqual(m.workToLose(), ['slides']);
  assert.deepEqual(m.workToLose(), ['slides'], 'the same answer on the next try: the user is asked again, nothing else happens');
  assert.equal(disposed, 0, 'asking disposes nothing');
  assert.equal(m.modulesClosed(), false);
  // The user said "Sign out": the modules are ended whatever they still say; nothing asks hasUnstoredWork again.
  assert.ok((await took(m.endModules())) < m.DISPOSE_WAIT_MS);
  assert.equal(disposed, 1);
  assert.equal(m.modulesClosed(), true);
  await m.endModules();
  assert.equal(disposed, 1);
});

test('leavePage: nothing loaded: the page goes at once, and the modules are closed for good', async () => {
  const m = await host();
  const fresh = (await import('../src/lib/freshPage.ts')) as FreshPage;
  reloads = 0;
  void fresh.leavePage();
  assert.equal(reloads, 1, 'synchronously, as before');
  assert.equal(m.modulesClosed(), true);
});

test('leavePage: the modules are ended first, then the page goes', async () => {
  const m = await host();
  const fresh = (await import('../src/lib/freshPage.ts')) as FreshPage;
  const log = [] as string[];
  const say = (what: string) => void log.push(what);
  m.moduleLoaded('files')({ dispose: () => sleep(30).then(() => void log.push('disposed')) });
  void fresh.leavePage(() => say('gone'));
  assert.deepEqual(log, []);
  assert.equal(m.modulesClosed(), true);
  await sleep(80);
  assert.deepEqual(log, ['disposed', 'gone']);
  // A second leave on the same page has nothing left to wait for.
  void fresh.leavePage(() => say('gone again'));
  assert.deepEqual(log, ['disposed', 'gone', 'gone again']);
});

test('leavePage: a module whose dispose hangs holds the page for DISPOSE_WAIT_MS, not longer', async () => {
  const m = await host();
  const fresh = (await import('../src/lib/freshPage.ts')) as FreshPage;
  m.moduleLoaded('docs')({ dispose: never });
  let gone = 0;
  const t0 = performance.now();
  void fresh.leavePage(() => void (gone = performance.now() - t0));
  await sleep(m.DISPOSE_WAIT_MS + 400);
  assert.ok(gone >= m.DISPOSE_WAIT_MS - 50 && gone < m.DISPOSE_WAIT_MS + 400, `${gone} ms`);
});
