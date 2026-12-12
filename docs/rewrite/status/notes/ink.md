# Ink core (rewrite/ink-core, 2026-12-03)

Branch `rewrite/ink-core`, cut from `rewrite/native`; only `crates/nv-ink` and docs changed (plus
one `Cargo.lock` line for nv-ink's `serde_json` dev-dependency). Not merged. Design:
[../../INK.md](../../INK.md).

## Done in nv-ink

- `zkey` (web `zAfter`/`topZ` + `z_before`/`bottom_z`), `transform` (`Affine`, transform /
  translate / restyle), `select` (frame handles, drag → matrix), `set` (`InkSet`, `InkChange`
  with old blobs = undo record, `InkHistory`, `display_color`, page SVG), `api`
  (`InkPageModel` + free functions, uniffi-carriable types only).
- Tests: unit and property tests per module; `tests/corpus.rs`: corpus blobs kept as they are,
  every web-written `ink-ops` blob decodes and re-encodes byte for byte, the web's add / erase /
  move / lasso steps replayed with `InkSet` give the web's blobs, and undo/redo walk the same
  states. `cargo fmt --check`, `clippy --all-targets --all-features -D warnings`, `cargo test`.
- Existing behaviour unchanged: blob format, smoothing, geometry, WASM API, nv-core's ink calls.

## For core: uniffi calls to add (nv-core owns them; nothing here touches nv-core)

Wrap `nv_ink::api` one to one. Records (`#[derive(uniffi::Record)]` mirrors with `From` both
ways, or `#[uniffi::remote(Record)]`):

| Record | Fields |
|---|---|
| `InkBlob` | `id: String, data: Vec<u8>` |
| `InkEdit` | `removed: Vec<InkBlob>, added: Vec<InkBlob>` |
| `InkRect` | `min_x, min_y, max_x, max_y: f32` |
| `InkDrawItem` | `id: String, layer: u8, color: u32, bounds: InkRect, ops: Vec<f32>` |
| `InkStrokeSummary` | `id, readable, tool, color, width, z, point_count, bounds: Option<InkRect>` |

`InkApiError::Invalid { message }` maps to the existing `InkError::Invalid { message }`.

Object `InkPageModel` (`#[derive(uniffi::Object)]` around `nv_ink::api::InkPageModel`, built
with `with_ids(blobs, Box::new(new_stroke_id))`):

| Call | Notes |
|---|---|
| `LivePage::ink_model() -> Arc<InkPageModel>` | built from `model::ink_blobs(doc)`; nv-core keeps it in step: after its own ink writes call `commit`, on remote ink changes and after `undo`/`redo` call `reset(ink_blobs)` (or `set_entry` per changed key from the `ink` map observer) |
| `blobs() -> Vec<InkBlob>`, `reset(blobs)`, `commit(edit)`, `apply_remote(edit)`, `set_entry(id, data: Option<Vec<u8>>)` | keeping in step |
| `draw_list(layer: u8, view: Option<InkRect>, dark: bool) -> Vec<InkDrawItem>` | outlines cached per id |
| `triangles(id) -> Vec<f32>`, `strokes() -> Vec<InkStrokeSummary>`, `svg(pad, max_width: Option<f32>) -> Option<String>` | |
| `hit_point(x, y, radius)`, `hit_path(track, radius)`, `hit_lasso(polygon, min_fraction)` `-> Result<Vec<String>, InkError>` | topmost first for `hit_point` |
| `selection_bounds(ids) -> Option<InkRect>` | |
| `add_from_samples(tool, color, width, pressure, tilt, samples: Vec<f64>, created_ms: u64)`, `erase(track, radius, partial)`, `translate(ids, dx, dy)`, `transform(ids, matrix: Vec<f32>, scale_width)` `-> Result<InkEdit, InkError>` | edits are returned, not written |
| `restyle(ids, color: Option<u32>, width: Option<f32>)`, `delete(ids)`, `duplicate(ids, dx, dy)`, `bring_to_front(ids)`, `send_to_back(ids)` `-> InkEdit` | |
| `undo()`, `redo() -> Option<InkEdit>`, `can_undo()`, `can_redo()` | only for surfaces without a live page; live pages keep `LivePage::undo` |

New `LivePage` call (the one write path for every edit above):

- `commit_ink_edit(edit: InkEdit) -> Result<Vec<String>, InkError>`: `model::commit_ink_with(doc,
  Some(ink_origin()), removed ids, added)` in one transaction (so it is one yrs undo step and goes
  out like other local edits), then `ink_model().commit(edit)`; returns the ids removed. Skip
  (error) an edit whose removed ids are no longer on the page with the same blob, so a stale
  model can't delete a stroke someone just changed.

Free functions (`#[uniffi::export]`): `ink_handle_at(frame, x, y, reach, zoom) -> Option<u8>`,
`ink_handle_position(frame, handle, zoom) -> Vec<f32>`, `ink_drag_matrix(frame, handle, x0, y0,
x1, y1, keep_aspect) -> Vec<f32>`, `ink_transformed_frame(frame, matrix) -> Option<InkRect>`,
`ink_display_color(color, dark) -> u32`. Handle codes: 0-7 resize clockwise from top left, 8
rotate, 9 body.

Kept as they are: `InkStrokeBuilder` (live stroke, `preview`), `ink_outline_ops/svg/triangles`,
and the existing `LivePage` ink calls (`add_ink_stroke`, `erase_ink`, `move_ink_strokes`, …);
they can later become thin calls over the model.

## For apple / android / windows (after core lands the calls)

- Draw from `draw_list` (under layer below boxes, over layer above), re-request only on change.
- Select tool: lasso → `hit_lasso` → frame from `selection_bounds` → handles via
  `ink_handle_at` / `ink_handle_position` → preview `ink_drag_matrix` as a view transform →
  `transform` + `commit_ink_edit` on lift. Menu: colour (`restyle`), duplicate, delete,
  bring to front / send to back.
- Android: replace "write, then re-read the page" with the model.
- Windows: ink is not started (row 132 needs Devon's call on the pen-device question).

## Unverified / open

- Nothing ran on a device; this is core and tests only.
- `z_before` and the new edits (transform, restyle, duplicate, front/back) have no web
  counterpart yet, so no corpus case: the web would need the same calls before mixed-client
  pages show them identically (they store ordinary blobs, so any client draws them).
- PARITY row 132 is not changed here (the doc isn't in this branch's scope).
