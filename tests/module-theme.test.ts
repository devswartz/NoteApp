// A suite module must not change Notivelo's theme (src/modules/hostTheme.ts): @suite-app/sheets-web 0.1.1's
// ThemeProvider removed <html data-theme> on mount and nothing put it back, so Notivelo went light and stayed light.
// Plus where a module takes the screen (src/modules/registry.ts moduleOfPath; AppShell hides ribbon and panels).
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHostAttrs, guardHostTheme, type GuardRoot, type HostAttrs, type ObserverCtor } from '../src/modules/hostTheme.ts';
import { moduleOfPath } from '../src/modules/registry.ts';

/** A stand-in for <html>: attributes, classes, and the observers watching it (called like MutationObserver, later). */
function fakeRoot(attrs: Record<string, string>, classes: string[] = []) {
  const a = new Map(Object.entries(attrs));
  const cls = [...classes];
  const observers = new Set<() => void>();
  const pending: (() => void)[] = [];
  const changed = () => observers.forEach((cb) => pending.push(cb));
  const root: GuardRoot = {
    getAttribute: (n) => a.get(n) ?? null,
    setAttribute: (n, v) => {
      a.set(n, v);
      changed();
    },
    removeAttribute: (n) => {
      if (a.delete(n)) changed();
    },
    classList: {
      contains: (c) => cls.includes(c),
      remove: (...cs) => cs.forEach((c) => cls.includes(c) && cls.splice(cls.indexOf(c), 1)),
      get length() {
        return cls.length;
      },
      item: (i) => cls[i] ?? null,
    },
  };
  const Observer: ObserverCtor = class {
    constructor(private cb: () => void) {}
    observe() {
      observers.add(this.cb);
    }
    disconnect() {
      observers.delete(this.cb);
    }
  };
  /** Run the observer callbacks queued so far (MutationObserver delivers them in a microtask). */
  const flush = () => {
    for (let i = 0; i < 20 && pending.length; i++) pending.splice(0).forEach((cb) => cb());
  };
  return { root, Observer, flush, attrs: a, classes: cls, observers };
}

/** What sheets-web's ThemeProvider does to <html> on its first render (design-system theme.ts: "system" removes data-theme). */
const moduleWritesSystemTheme = (root: GuardRoot) => {
  root.removeAttribute('data-theme');
  root.setAttribute('data-contrast', 'more');
};

test('a module removing <html data-theme> on mount: put back at once, while mounted, and after it leaves', () => {
  const html = fakeRoot({ 'data-theme': 'dark', 'data-accent': 'teal' });
  let want: HostAttrs = { 'data-theme': 'dark', 'data-accent': 'teal', 'data-contrast': null };
  // The module's layout effect runs first (child before parent): the host's guard starts with it already changed.
  moduleWritesSystemTheme(html.root);
  const stop = guardHostTheme(html.root, () => want, html.Observer);
  assert.equal(html.attrs.get('data-theme'), 'dark');
  assert.equal(html.attrs.has('data-contrast'), false);

  // Later writes (the module re-rendering, Univer, …) are undone too.
  html.root.setAttribute('data-theme', 'light');
  html.root.removeAttribute('data-accent');
  html.flush();
  assert.equal(html.attrs.get('data-theme'), 'dark');
  assert.equal(html.attrs.get('data-accent'), 'teal');

  // The person switches Notivelo to light while the module is open: the host's own write stays.
  want = { 'data-theme': 'light', 'data-accent': 'teal', 'data-contrast': null };
  html.root.setAttribute('data-theme', 'light');
  html.flush();
  assert.equal(html.attrs.get('data-theme'), 'light');

  // Leaving the module: watching stops, the host's theme is there, and Univer's class is gone (host classes stay).
  html.classes.push('theme-switching', 'univer-dark');
  html.root.removeAttribute('data-theme');
  stop();
  assert.equal(html.observers.size, 0);
  assert.equal(html.attrs.get('data-theme'), 'light');
  assert.deepEqual(html.classes, ['theme-switching']);
});

test('the default accent and no contrast mean the attribute is absent; nothing is written when all match', () => {
  const html = fakeRoot({ 'data-theme': 'hybrid', 'data-contrast': 'more', 'data-accent': 'red' });
  applyHostAttrs(html.root, { 'data-theme': 'hybrid', 'data-accent': null, 'data-contrast': null });
  assert.deepEqual([...html.attrs], [['data-theme', 'hybrid']]);
  const stop = guardHostTheme(html.root, () => ({ 'data-theme': 'hybrid', 'data-accent': null, 'data-contrast': null }), html.Observer);
  html.flush();
  assert.deepEqual([...html.attrs], [['data-theme', 'hybrid']]);
  stop();
});

test('without MutationObserver the guard still restores on mount and unmount', () => {
  const html = fakeRoot({ 'data-theme': 'dark' });
  const want = () => ({ 'data-theme': 'dark' });
  moduleWritesSystemTheme(html.root);
  const stop = guardHostTheme(html.root, want, undefined);
  assert.equal(html.attrs.get('data-theme'), 'dark');
  html.root.removeAttribute('data-theme');
  stop();
  assert.equal(html.attrs.get('data-theme'), 'dark');
});

test('moduleOfPath: the suite module a route belongs to, or null', () => {
  assert.equal(moduleOfPath('/w/abc/files'), 'files');
  assert.equal(moduleOfPath('/w/abc/files/folder/1'), 'files');
  assert.equal(moduleOfPath('/w/abc/sheets/doc/9'), 'sheets');
  assert.equal(moduleOfPath('/w/abc/docs'), 'docs');
  assert.equal(moduleOfPath('/w/abc/slides?x=1', ['slides']), 'slides');
  for (const p of ['/w/abc/notes', '/w/abc/p/files', '/w/abc/tasks/today', '/w/abc/settings', '/files', '/w/abc', '/w/abc/filesx']) assert.equal(moduleOfPath(p), null, p);
});
