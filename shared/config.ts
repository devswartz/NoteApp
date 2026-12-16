// Product identity: change the name here (and nowhere else).
// Storage keys, DB file names and IndexedDB names deliberately keep the
// "noteapp" prefix so a rename doesn't wipe anyone's local data.
export const APP_NAME = 'Notivelo';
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
