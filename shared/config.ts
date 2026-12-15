// Product identity: change the name here (and nowhere else).
// Storage keys, DB file names and IndexedDB names deliberately keep the
// "noteapp" prefix so a rename doesn't wipe anyone's local data.
// One config value: APP_NAME in the environment (the server at run time; `vite build` at build time, which hands it
// to the web bundle as VITE_APP_NAME). It names the product in emails, the MCP server, page titles and headers.
const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
/** The default product name (build scripts read this line: apps/desktop/scripts/tauri.mjs, apps/mobile/scripts/identity.mjs). */
export const DEFAULT_APP_NAME = 'Notivelo';
export const APP_NAME: string = env?.APP_NAME?.trim() || import.meta.env?.VITE_APP_NAME || DEFAULT_APP_NAME;
/** APP_NAME as an identifier (the MCP server name, User-Agent): lower case, letters, digits and dashes. */
export const APP_SLUG: string = APP_NAME.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app';
/** `code` of the 403 the API returns to a signed-in user whose email isn't confirmed yet. */
export const EMAIL_UNVERIFIED = 'email_unverified';
/** What a task on a locked page is called while its page is locked (server/locks.ts). */
export const LOCKED_TASK_TITLE = 'Locked task';
/** The title of a reminder for a task on a locked page. */
export const LOCKED_REMINDER_TITLE = 'Reminder from a locked note';
/** Palette for avatars, notebooks and sections. */
export const COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#14b8a6'];
export const APP_DESCRIPTION = 'Collaborative notes with built-in task management';
/** The marketing site (site/) and its download page. */
export const SITE_URL = 'https://notiveloapp.com';
export const DOWNLOAD_PAGE_URL = `${SITE_URL}/download`;
/**
 * The newest installers under stable names on our download host (R2 bucket notivelo-downloads, docs/DOWNLOADS.md;
 * scripts/publish-downloads.sh puts each release there before it becomes Latest).
 */
export const DOWNLOADS_URL = 'https://downloads.notiveloapp.com/latest';
/** Notivelo on the App Store (iPhone and iPad). */
export const APP_STORE_URL = 'https://apps.apple.com/app/id6831184261';
