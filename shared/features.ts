// The feature registry (ADR 077): every feature and metered resource Notivelo has, under the key the entitlements
// gate checks. Keys are `{app}.{feature}` (a switch) or `{app}.{resource}.{unit}` (a limit). Everything is granted on
// the free plan today; plans are the core's business, this list is what they can grant.
//
// The gate (server/identity/entitlements.ts, PR #241 core-auth) maps a route's feature to one of these keys; it should
// take FEATURE_KEYS below instead of its own example map. Add a feature here first, then gate it.

export const APP = 'notivelo';

export type FeatureKind = 'feature' | 'limit';

export interface FeatureDef {
  key: string;
  kind: FeatureKind;
  /** What it covers, for the admin and plan screens. */
  description: string;
  /** The free plan's value: true for a feature; the limit for a resource (UNLIMITED = no limit). */
  free: boolean | number;
}

/** A limit with no ceiling. A number, so the gate's "number > 0 is allowed" rule holds and JSON keeps it. */
export const UNLIMITED = Number.MAX_SAFE_INTEGER;

const f = (name: string, description: string): FeatureDef => ({ key: `${APP}.${name}`, kind: 'feature', description, free: true });
const limit = (resource: string, unit: string, description: string, free = UNLIMITED): FeatureDef => ({
  key: `${APP}.${resource}.${unit}`,
  kind: 'limit',
  description,
  free,
});

export const FEATURES: readonly FeatureDef[] = [
  f('notes', 'Notebooks, sections and pages (the canvas editor)'),
  f('tasks', 'Tasks, subtasks, checklists, due dates and recurrence'),
  f('reminders', 'Task reminders: push, email and calendar feed'),
  f('collab', 'Live collaboration, comments and mentions'),
  f('sharing', 'Workspace members, Teams, notebook sharing and access requests'),
  f('public_links', 'Public read-only links to pages'),
  f('locked_pages', 'Locked pages (password, Face ID)'),
  f('ink', 'Handwriting and drawing'),
  f('printouts', 'PDF printouts on pages'),
  f('templates', 'Page and notebook templates'),
  f('import', 'Import from Markdown, PDF and OneNote'),
  f('export', 'Export pages, workspaces and all your data'),
  f('versions', 'Page version history'),
  f('flow', 'Notivelo Flow architecture graphs'),
  f('mcp', 'The AI connector (MCP) for ChatGPT, Claude and other assistants'),
  f('api', 'The public API (/v1)'),
  f('webhooks', 'Webhooks'),
  limit('workspaces', 'count', 'Workspaces you own'),
  limit('members', 'count', 'Members per workspace'),
  limit('storage', 'bytes', 'Attachment storage per workspace'),
  limit('upload', 'bytes', 'Largest single upload', 25 * 1024 * 1024),
  limit('versions', 'days', 'How long page versions are kept'),
  limit('trash', 'days', 'How long deleted items stay in the Trash', 60),
];

const KEY_RE = new RegExp(`^${APP}\\.[a-z][a-z0-9_]*(\\.[a-z][a-z0-9_]*)?$`);
export const isFeatureKey = (key: string) => KEY_RE.test(key);

/** Short name → key (`flow` → `notivelo.flow`, `storage.bytes` → `notivelo.storage.bytes`), the shape the gate takes. */
export const FEATURE_KEYS: Readonly<Record<string, string>> = Object.fromEntries(FEATURES.map((d) => [d.key.slice(APP.length + 1), d.key]));

/** The free plan's entitlement values, as the core would send them (`{ key: value }`). */
export function freePlanValues(): Record<string, boolean | number> {
  return Object.fromEntries(FEATURES.map((d) => [d.key, d.free]));
}
