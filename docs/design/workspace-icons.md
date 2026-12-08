# Workspace icons and the notebook glyph

Devon: “workspaces and notebooks look so similar that they can be confused.” Both used to be a coloured square with
an initial. Now each has its own shape, everywhere:

| | Workspace | Notebook |
|---|---|---|
| Shape | a **line icon** (or an emoji) on a soft rounded tile | a **solid book**: cover in the notebook's colour, darker binder spine on the left, three rings across the spine edge |
| Colour | the workspace's icon colour: soft tint behind, coloured stroke. No colour = neutral (grey stroke, hover-grey tile) | the notebook's colour (unchanged data) |
| Letter | never | the notebook's initial on the cover (white, bold), at 16 px and up |
| Rule | a workspace header must never use a notebook-like glyph | a notebook never uses a workspace icon |

Screenshots: `screens/workspace-icons.png` (desktop dropdown: Personal / Work / Church),
`screens/workspace-icons-settings-mobile.png` (the picker on a phone), `screens/workspace-icons-notes-mobile.png`
(phone Notes screen, workspace groups and notebook rows).

## Data (migration 033, with request access and `users.workspace_order`)

`workspaces.icon TEXT NULL`, `workspaces.icon_color TEXT NULL`. Additive; existing rows read NULL.

- `icon`: one of the preset ids below, or `emoji:<one emoji>` (a single grapheme; ZWJ sequences, flags and skin tones
  allowed). NULL = `folder`.
- `icon_color`: `#rrggbb` (stored lower-case) or NULL = no colour (neutral).

Validation lives in `shared/workspaceIcons.ts` (`isWorkspaceIcon`, `isIconColor`); native apps should accept any
stored value and fall back to `folder` for an id they don't know (future presets).

## API

- `GET /workspaces`, `GET /tree` (`workspaces[]`): each workspace has `icon` and `iconColor` (null when unset;
  absent on older servers: treat as null).
- `POST /workspaces { name, icon?, iconColor? }`: anyone creating a workspace.
- `PATCH /workspaces/:id { name?, icon?, iconColor? }`: owners and admins only (403 otherwise). Send only what
  changes; `null` resets (folder / no colour). An empty body is 400 (name required when nothing else is sent).
  Members are told through the existing `workspaces` socket event.

## Presets

Lucide icons (the app's icon set), stroke 2.1, glyph ≈ 62 % of the tile.

| id | Lucide | Label |
|---|---|---|
| `folder` | `folder` | Folder (default) |
| `home` | `house` | Personal |
| `briefcase` | `briefcase` | Work |
| `church` | `church` | Church |
| `school` | `school` | School |
| `team` | `users` | Team |
| `heart` | `heart` | Heart |
| `star` | `star` | Star |
| `emoji:…` | – | “Emoji…”: any one emoji, drawn at ≈ 66 % of the tile |

Colours offered: `#6366f1 #0ea5e9 #10b981 #f59e0b #ef4444 #ec4899 #8b5cf6 #14b8a6 #64748b`, plus “No colour”.

## Drawing

Workspace tile (`src/components/WorkspaceIcon.tsx`, `.ws-icon`): corner radius 28 % of the edge.
- No colour: background `--bg-hover`, 1 px inset border `--border`, glyph `--text-2`.
- Colour C: background C at 16 % over `--bg`, 1 px inset border C at 30 %, glyph C.

Notebook glyph (`NotebookGlyph`, 20 × 20 viewBox, scaled):
- cover `M5 1.5h10.5a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H5z` in the notebook colour;
- spine `M5 1.5h3.2v17H5a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z` in the colour, overlaid with black at 28 %;
- rings: three 4.6 × 1.7 rounded bars at x 1.4, y 4.2 / 9.15 / 14.1, filled `--text-2` (reads in light and dark);
- initial: centred at (12.9, 13.9), 9.5 units, weight 700, white.
Greyed (another person's notebook, admins' view): the whole glyph at 45 % opacity.

## Where

Sizes are the tile edge in px (web). Natives should use the same places at their platform's sizes.

- Notebook dropdown: workspace headers 20 (icon), notebook rows 18 (glyph), picker button 22 (glyph).
- Phone Notes screen: workspace group titles 22, notebook rows 22, notebook screen header 28.
- Settings → Workspaces: list rows 30, workspace header 44; General tab has the **Icon** picker (disabled for members
  and viewers, with “Only owners and admins can change it”). Notebooks tab rows use the glyph.
- New workspace dialog (Settings, the rail's switcher, the no-workspace screen): name + the same picker.
- Tasks: workspace chips 16 (the check replaces the icon when a chip is on), row labels 13, “Add to workspace” 15/18,
  bulk bar and ribbon “Move to workspace” menus 18.
- Search results: 13 before the workspace name. Activity and Trash headers: 16.
- Move dialog: notebook rows use the glyph.

Not changed: the New notebook dialog's workspace `<select>` (native options can't hold icons).
