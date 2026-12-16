// Keeps Notivelo's own theme on <html> while a suite module is mounted, and puts it back when the module leaves.
//
// <html data-theme> (light / dark / hybrid) and <html data-accent> belong to the host (src/store/ui.ts). A module must
// not change them, but a module's bundled design system can: @suite-app/sheets-web 0.1.1 wraps itself in
// @suite/design-system's ThemeProvider, whose first layout effect runs before its own root ref is set and so writes
// to document.documentElement: theme "system" REMOVES data-theme (Notivelo then falls back to its light tokens), and
// it sets or removes data-contrast. It never undoes that on unmount, so Notivelo stayed light after leaving Sheets.
// Univer (inside Sheets) also toggles an `univer-dark` class on <html>.
//
// The guard: put the host's attributes back at once (module layout effects run before the host's), watch <html> and
// put them back whenever anything else changes them, and on unmount restore them once more and drop the classes the
// module added. The module still sees the host's theme through `:root[data-theme=…] .suite-module` (that is how the
// suite packages' CSS reads it). Pure DOM code, no store imports, so tests/module-theme.test.ts runs it in node.

/** The <html> attributes the host owns; null = the attribute must be absent. */
export type HostAttrs = Readonly<Record<string, string | null>>;

/** The attributes this guard protects on <html>. data-contrast: the host never sets it, so a module may not either. */
export const GUARDED_ATTRS = ['data-theme', 'data-accent', 'data-contrast'] as const;

/** Just the DOM the guard uses (an HTMLElement fits; tests pass a fake). */
export interface GuardRoot {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  readonly classList: { contains(c: string): boolean; remove(...c: string[]): void; readonly length: number; item(i: number): string | null };
}

interface ObserverLike {
  observe(target: unknown, options: { attributes: true; attributeFilter: string[] }): void;
  disconnect(): void;
}
export type ObserverCtor = new (cb: () => void) => ObserverLike;

/** Set every guarded attribute on `root` to what the host wants. Writes only what differs (no observer loop). */
export function applyHostAttrs(root: GuardRoot, want: HostAttrs): void {
  for (const name of Object.keys(want)) {
    const v = want[name];
    if (root.getAttribute(name) === v) continue;
    if (v === null) root.removeAttribute(name);
    else root.setAttribute(name, v);
  }
}

const classesOf = (root: GuardRoot) => {
  const out = new Set<string>();
  for (let i = 0; i < root.classList.length; i++) out.add(root.classList.item(i)!);
  return out;
};

/**
 * Guard the host's theme on `root` while a module is mounted. `want` is read each time (the person can change the
 * theme while the module is open; the host's own write then already matches). Returns the cleanup, which also drops
 * Univer's `univer-*` classes from <html> (the host has none); the host's own classes are kept.
 */
export function guardHostTheme(root: GuardRoot, want: () => HostAttrs, Observer: ObserverCtor | undefined): () => void {
  applyHostAttrs(root, want());
  const observer = Observer ? new Observer(() => applyHostAttrs(root, want())) : null;
  observer?.observe(root, { attributes: true, attributeFilter: [...GUARDED_ATTRS] });
  return () => {
    observer?.disconnect();
    applyHostAttrs(root, want());
    const added = [...classesOf(root)].filter((c) => c.startsWith('univer-'));
    if (added.length) root.classList.remove(...added);
  };
}
