// Workspace icons (docs/design/workspace-icons.md, migration 033): each workspace has an icon and an optional colour
// so it never looks like a notebook. Stored on workspaces.icon / workspaces.icon_color.
//
//   icon        one of WORKSPACE_ICONS, or "emoji:<emoji>" for any emoji; NULL (existing workspaces) = "folder"
//   icon_color  "#rrggbb" or NULL (neutral: no colour)
//
// Shared by the server (validation) and the web app (src/components/WorkspaceIcon.tsx). Native apps match the ids.

export const WORKSPACE_ICONS = ['folder', 'home', 'briefcase', 'church', 'school', 'team', 'heart', 'star'] as const;
export type WorkspaceIconId = (typeof WORKSPACE_ICONS)[number];

export const WORKSPACE_ICON_LABELS: Record<WorkspaceIconId, string> = {
  folder: 'Folder',
  home: 'Personal',
  briefcase: 'Work',
  church: 'Church',
  school: 'School',
  team: 'Team',
  heart: 'Heart',
  star: 'Star',
};

/** The icon a workspace without one shows (every workspace created before migration 033). */
export const DEFAULT_WORKSPACE_ICON: WorkspaceIconId = 'folder';

/** Colour choices in the picker (the notebook palette); any "#rrggbb" is accepted by the server. */
export const WORKSPACE_ICON_COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#14b8a6', '#64748b'];

export const EMOJI_PREFIX = 'emoji:';
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

export const isPresetIcon = (v: unknown): v is WorkspaceIconId => typeof v === 'string' && (WORKSPACE_ICONS as readonly string[]).includes(v);

/** The emoji of an "emoji:…" icon, or null. */
export function iconEmoji(icon: string | null | undefined): string | null {
  return icon?.startsWith(EMOJI_PREFIX) ? icon.slice(EMOJI_PREFIX.length) || null : null;
}

/** Is `s` one emoji (a single grapheme with pictographic content, flags and ZWJ sequences included)? */
export function isSingleEmoji(s: string): boolean {
  if (!s || s.length > 32 || /\s/.test(s)) return false;
  if (!/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s)) return false;
  // Every code point must belong to an emoji sequence: no letters, digits or punctuation around it.
  if (!/^(?:\p{Extended_Pictographic}|\p{Emoji_Component}|\p{Emoji_Modifier}|‍|️|⃣|[\u{E0020}-\u{E007F}])+$/u.test(s)) return false;
  const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<unknown> } }).Segmenter;
  return Seg ? [...new Seg(undefined, { granularity: 'grapheme' }).segment(s)].length === 1 : true;
}

/** A valid stored icon value (preset id or "emoji:<one emoji>"). */
export function isWorkspaceIcon(v: unknown): v is string {
  if (isPresetIcon(v)) return true;
  const e = typeof v === 'string' ? iconEmoji(v) : null;
  return !!e && isSingleEmoji(e);
}

export const isIconColor = (v: unknown): v is string => typeof v === 'string' && HEX_RE.test(v);
