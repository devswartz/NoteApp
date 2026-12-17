// Guards for moving a pre-cutover local web sign-in onto the web session (src/api.ts migrateToWebSession).
// Pure, so tests/auth-migration.test.ts can run it without a browser.

/** Tries so far, kept in localStorage: how many since `first` (a day's window) and when the last one started. */
export type MigrateTries = { n: number; first: number; last: number };

const DAY_MS = 86_400_000;
/** App start: at most every 10 minutes, and 3 tries a day; after that the local sign-in just keeps working. */
const BOOT_GAP_MS = 600_000;
const BOOT_MAX_PER_DAY = 3;
/** A module's 401 (the user is looking at a module that can't work otherwise): at most once a minute. */
const MODULE_GAP_MS = 60_000;

/** Whether a migration may start now, and the tries to store if it does. */
export function mayTryMigration(trigger: 'boot' | 'module', tries: MigrateTries | null, nowMs: number): { ok: boolean; next: MigrateTries } {
  const valid = tries && Number.isFinite(tries.n) && Number.isFinite(tries.first) && Number.isFinite(tries.last) && nowMs - tries.first < DAY_MS && tries.first <= nowMs;
  const t = valid ? tries : { n: 0, first: nowMs, last: 0 };
  const gap = nowMs - t.last;
  const ok = trigger === 'module' ? gap >= MODULE_GAP_MS : gap >= BOOT_GAP_MS && t.n < BOOT_MAX_PER_DAY;
  return { ok, next: ok ? { n: t.n + 1, first: t.first, last: nowMs } : t };
}
