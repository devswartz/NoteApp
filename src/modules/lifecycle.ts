// The host side of the module sign-out contract (`ModuleLifecycle` in `@suite/contracts` 0.3.0). A module package entry
// MAY export, beside `default` and `manifest`:
//   hasUnstoredWork(): boolean    true while anything the user did is not confirmed by the server
//   dispose(): Promise<void>      close connections, abort requests, drop the user's data; never saves, never asks
// Both work whenever the package is loaded, mounted or not (Files keeps uploading after it is left; Docs keeps a
// closed document syncing).
//
// Order when a session ends or the page goes: hasUnstoredWork of every LOADED module -> ask -> unmount -> dispose ->
// sign out / reload. Old and new packages are mixed, so nothing here trusts a module: an export may be missing, throw,
// hang, reject or return something else, and none of that blocks the sign-out or loses the question.
//   - no usable answer from hasUnstoredWork = "unknown": the `beforeunload` check still covers that module (workToLose)
//   - dispose gets DISPOSE_WAIT_MS, then the host goes on
// Docs' dispose leaves the module unusable until the page is loaded again, so ending the modules is final for this
// page: every caller reloads it, or keeps it signed out until a sign-in reloads it (src/lib/freshPage.ts).
// Plain functions, no React: the node tests run them (tests/module-lifecycle.test.ts).
import type { ModuleLifecycle } from '@suite/contracts';
import { beforeLeaving, leaveWouldAsk } from '../lib/freshPage.ts';

/** How long the host waits for the modules' dispose() together before it goes on (the contract says about 2 s). */
export const DISPOSE_WAIT_MS = 2_000;
/** How long it waits for the mounted modules to leave the page before disposing anyway. */
export const UNMOUNT_WAIT_MS = 300;

/** A loaded package entry: what the host reads off it. Nothing is promised, so everything is `unknown`. */
type Entry = { readonly [K in keyof ModuleLifecycle]?: unknown };

const loaded = new Map<string, Entry>();
const mounted = new Set<object>();
const closedListeners = new Set<() => void>();
const unmountWaiters = new Set<() => void>();
let closed = false;
let ending: Promise<void> | null = null;
let ended = false;

/** The package of module `id` has loaded: `entry` is its namespace. For the registry's `import()`: `.then(moduleLoaded(id))`. */
export function moduleLoaded<T>(id: string): (entry: T) => T {
  return (entry) => {
    if (entry && (typeof entry === 'object' || typeof entry === 'function')) {
      loaded.set(id, entry as Entry);
      // It arrived after the modules were ended (a slow download): it never mounts on this page, and holds nothing.
      if (closed) void disposeOne(entry as Entry);
    }
    return entry;
  };
}

/** Has any module package loaded on this page? (Never in the desktop and mobile shells: they mount none.) */
export const anyModuleLoaded = () => loaded.size > 0;

/**
 * What each loaded module says about work the server has not confirmed: `yes` said true, `unknown` gave no usable
 * answer (no export, threw, or returned something that is not a boolean).
 */
export function unstoredWork(): { yes: string[]; unknown: string[] } {
  const yes: string[] = [];
  const unknown: string[] = [];
  for (const [id, entry] of loaded) {
    let said: unknown;
    try {
      const fn = entry.hasUnstoredWork;
      said = typeof fn === 'function' ? (fn as () => unknown)() : undefined;
    } catch {
      said = undefined;
    }
    if (said === true) yes.push(id);
    else if (said !== false) unknown.push(id);
  }
  return { yes, unknown };
}

/**
 * Would ending this page now lose something? The ids of the modules that say so; an empty list when only the
 * `beforeunload` check says so (a module without the export, or anything else on the page); null when nothing would
 * be lost. The `beforeunload` check runs whenever no module said yes, so a module that cannot answer is still heard.
 */
export function workToLose(): string[] | null {
  const { yes } = unstoredWork();
  if (yes.length) return yes;
  return leaveWouldAsk() ? [] : null;
}

/** For ModuleHost: true once the modules are ended on this page; they render nothing from then on. */
export const modulesClosed = () => closed;
export function onModulesClosed(fn: () => void): () => void {
  closedListeners.add(fn);
  return () => void closedListeners.delete(fn);
}

/** A module is on the page (ModuleHost's effect); call the result when it is gone. */
export function moduleMounted(): () => void {
  const token = {};
  mounted.add(token);
  return () => {
    mounted.delete(token);
    if (!mounted.size) for (const done of [...unmountWaiters]) done();
  };
}

function close(): void {
  if (closed) return;
  closed = true;
  for (const fn of [...closedListeners]) {
    try {
      fn();
    } catch {
      /* a listener's trouble is not ours */
    }
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function unmounted(): Promise<void> {
  if (!mounted.size) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      unmountWaiters.delete(done);
      resolve();
    };
    unmountWaiters.add(done);
    setTimeout(done, UNMOUNT_WAIT_MS);
  });
}

/** One module's dispose(), whatever it does: the result never rejects (it may never settle: the caller has a timer). */
function disposeOne(entry: Entry): Promise<unknown> {
  try {
    const fn = entry.dispose;
    if (typeof fn !== 'function') return Promise.resolve();
    return Promise.resolve((fn as () => unknown)()).catch(() => {});
  } catch {
    return Promise.resolve();
  }
}

async function end(): Promise<void> {
  close();
  await unmounted();
  // Every dispose() is called in the same tick, so each one's synchronous part (closing sockets, aborting requests)
  // has happened before the host waits for any of them.
  const all = [...loaded.values()].map(disposeOne);
  await Promise.race([Promise.all(all), sleep(DISPOSE_WAIT_MS)]);
  ended = true;
}

/**
 * End the modules on this page: they unmount, then every loaded one is disposed. Never rejects, settles within
 * UNMOUNT_WAIT_MS + DISPOSE_WAIT_MS, and is done once per page: later calls get the same promise.
 * The caller has asked the user already where asking made sense (workToLose).
 */
export function endModules(): Promise<void> {
  return (ending ??= end().catch(() => {}));
}

// A page that goes (leavePage: sign-out, a lost session, another tab's sign-out or account change, the new-version
// reload) ends its modules first, whichever way it got there. Nothing loaded, or already ended: nothing to wait for.
beforeLeaving(() => {
  if (ended) return null;
  if (!loaded.size && !mounted.size) {
    close();
    return null;
  }
  return endModules();
});
