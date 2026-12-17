// Gateway-side annotation overrides for the Suite tools (docs/design/mcp-gateway.md §Annotations). Applied over the
// app's own annotations in tools/list (static snapshot and live list alike), so they survive a snapshot refresh and a
// Suite release that still ships the old hints.
//
// The rule (OpenAI app review, 2026-12-16): a tool that overwrites, deletes, trashes, replaces or moves content is
// destructiveHint: true, even when a restore point, the Trash or version history can undo it. Those that can't be
// repeated with the same outcome guaranteed are idempotentHint: false. Keys are the names as listed here
// (<app>_<name>). Only destructiveHint / idempotentHint are set: readOnlyHint (which decides the write checks) is
// always the app's own.
import type { Tool } from '@modelcontextprotocol/sdk/types.js';

type Override = { destructiveHint?: boolean; idempotentHint?: boolean };

const DESTRUCTIVE: Override = { destructiveHint: true, idempotentHint: false };

export const ANNOTATION_OVERRIDES: Readonly<Record<string, Override>> = {
  // Sheets
  sheets_trash_workbook: DESTRUCTIVE, // trashes a workbook; people editing it are disconnected
  sheets_write_range: DESTRUCTIVE, // overwrites cell values and formulas
  sheets_sort_range: DESTRUCTIVE, // moves whole cells between rows; self-referencing formulas then read other rows
  sheets_format_range: DESTRUCTIVE, // overwrites formats; merge/unmerge replaces cell layout
  // Slides
  slides_update_slide: DESTRUCTIVE, // replaces layout, notes, background, transition; null clears
  slides_update_objects: DESTRUCTIVE, // overwrites object frames, styles and text
  slides_set_text: DESTRUCTIVE, // replaces a text box's content; old formatting is lost
  slides_apply_theme: DESTRUCTIVE, // replaces the deck theme; clears per-slide overrides by default
  slides_set_animations: DESTRUCTIVE, // replaces a slide's whole animation timeline
  slides_set_attribution: DESTRUCTIVE, // overwrites or clears attribution and licensing lines
  slides_find_replace: DESTRUCTIVE, // replaces text across the deck (when dry_run is false)
  slides_move_slide: DESTRUCTIVE, // moves a slide
  slides_set_section: DESTRUCTIVE, // renames a section and moves slides into it
  // Files
  files_move: DESTRUCTIVE, // moves items between folders
  files_write_text: DESTRUCTIVE, // mode new_version replaces a file's current content
  files_restore_version: DESTRUCTIVE, // replaces a file's current content with an older version
};

/** The tool's annotations with the gateway's override (if any) applied. `name` is the name as listed here. */
export function withAnnotationOverride(name: string, annotations: Tool['annotations']): Tool['annotations'] {
  const o = ANNOTATION_OVERRIDES[name];
  return o ? { ...(annotations ?? {}), ...o } : annotations;
}
