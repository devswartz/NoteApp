//! The app-facing API, shaped for uniffi (docs/rewrite/INK.md, "API"). nv-ink has no uniffi
//! dependency: nv-core wraps each item here one to one (`#[uniffi::export]` / `uniffi::Record` /
//! `uniffi::Object`), so every argument and result is already a type uniffi carries (strings,
//! numbers, `Vec<u8>`, `Vec<f32>`, `Option`, plain records) and every method takes `&self`.
//!
//! The model is a page's ink held next to the native renderer. It never writes the page: each
//! edit returns an [`InkEdit`] that the caller writes to the page's `ink` map in one transaction
//! and then hands back to [`InkPageModel::commit`] (or, for a change that came from elsewhere,
//! [`InkPageModel::apply_remote`]).

use crate::blob::{decode_header, flags, BBox};
use crate::geom;
use crate::select::{self, Handle};
use crate::set::{display_color, InkChange, InkHistory, InkSet, Layer};
use crate::smooth::{OneEuroConfig, StrokeBuilder};
use crate::transform::Affine;
use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::sync::Mutex;

/// A bad argument from the app.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum InkApiError {
    Invalid { message: String },
}

impl core::fmt::Display for InkApiError {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            InkApiError::Invalid { message } => write!(f, "{message}"),
        }
    }
}

impl std::error::Error for InkApiError {}

fn invalid(message: &str) -> InkApiError {
    InkApiError::Invalid {
        message: message.to_string(),
    }
}

/// One entry of the page's `ink` map.
#[derive(Clone, Debug, PartialEq)]
pub struct InkBlob {
    pub id: String,
    pub data: Vec<u8>,
}

/// An edit to write to the page's `ink` map in one transaction: delete `removed` (their old
/// blobs come along for undo), put `added`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct InkEdit {
    pub removed: Vec<InkBlob>,
    pub added: Vec<InkBlob>,
}

impl InkEdit {
    pub fn removed_ids(&self) -> Vec<String> {
        self.removed.iter().map(|b| b.id.clone()).collect()
    }
}

fn blobs(v: &[(String, Vec<u8>)]) -> Vec<InkBlob> {
    v.iter()
        .map(|(id, data)| InkBlob {
            id: id.clone(),
            data: data.clone(),
        })
        .collect()
}

fn pairs_of(v: &[InkBlob]) -> Vec<(String, Vec<u8>)> {
    v.iter().map(|b| (b.id.clone(), b.data.clone())).collect()
}

impl From<InkChange> for InkEdit {
    fn from(c: InkChange) -> InkEdit {
        InkEdit {
            removed: blobs(&c.removed),
            added: blobs(&c.added),
        }
    }
}

impl From<&InkEdit> for InkChange {
    fn from(e: &InkEdit) -> InkChange {
        InkChange {
            removed: pairs_of(&e.removed),
            added: pairs_of(&e.added),
        }
    }
}

/// A box in page px.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct InkRect {
    pub min_x: f32,
    pub min_y: f32,
    pub max_x: f32,
    pub max_y: f32,
}

impl InkRect {
    fn of(b: &BBox) -> Option<InkRect> {
        (!b.is_empty()).then_some(InkRect {
            min_x: b.min_x,
            min_y: b.min_y,
            max_x: b.max_x,
            max_y: b.max_y,
        })
    }

    fn bbox(&self) -> BBox {
        BBox {
            min_x: self.min_x,
            min_y: self.min_y,
            max_x: self.max_x,
            max_y: self.max_y,
        }
    }
}

/// A stroke to draw: its outline as path commands (`geom::op`: 0 move x y, 1 line x y,
/// 2 circle x y r, 3 close; fill nonzero) in the colour to fill it with.
#[derive(Clone, Debug, PartialEq)]
pub struct InkDrawItem {
    pub id: String,
    /// 0: under the text boxes (highlighters), 1: over them.
    pub layer: u8,
    /// `0xRRGGBBAA`, already adjusted for dark mode when asked.
    pub color: u32,
    pub bounds: InkRect,
    pub ops: Vec<f32>,
}

/// A stroke's facts, for lists and inspectors.
#[derive(Clone, Debug, PartialEq)]
pub struct InkStrokeSummary {
    pub id: String,
    pub readable: bool,
    pub tool: u8,
    pub color: u32,
    pub width: f32,
    pub z: String,
    pub point_count: u32,
    pub bounds: Option<InkRect>,
}

fn pairs(flat: &[f32], what: &str) -> Result<Vec<[f32; 2]>, InkApiError> {
    if flat.len() % 2 != 0 || flat.iter().any(|v| !v.is_finite()) {
        return Err(invalid(&format!("{what} must be finite x, y pairs")));
    }
    Ok(flat.chunks_exact(2).map(|c| [c[0], c[1]]).collect())
}

fn radius_ok(r: f32) -> Result<f32, InkApiError> {
    (r.is_finite() && r > 0.0)
        .then_some(r)
        .ok_or_else(|| invalid("the radius must be above 0"))
}

/// A new stroke id: 12 base-36 characters, like the web's `newStrokeId`. Random from the
/// standard library's per-process hash keys (nv-ink has no RNG dependency); nv-core passes its
/// own generator with [`InkPageModel::with_ids`].
pub fn random_stroke_id() -> String {
    const B36: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut h = RandomState::new().build_hasher();
    h.write_u128(
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos()),
    );
    let mut v = h.finish();
    (0..12)
        .map(|_| {
            let c = B36[(v % 36) as usize] as char;
            v /= 36;
            c
        })
        .collect()
}

type IdSource = Box<dyn FnMut() -> String + Send>;

struct State {
    set: InkSet,
    history: InkHistory,
    /// Outline path commands per stroke id, made on first draw.
    outlines: HashMap<String, Vec<f32>>,
    new_id: IdSource,
}

impl State {
    fn apply(&mut self, c: &InkChange) {
        for (id, _) in c.removed.iter().chain(&c.added) {
            self.outlines.remove(id);
        }
        self.set.apply(c);
    }

    fn outline(&mut self, id: &str) -> Vec<f32> {
        if let Some(o) = self.outlines.get(id) {
            return o.clone();
        }
        let Some(s) = self.set.get(id).and_then(|e| e.stroke.as_ref()) else {
            return Vec::new();
        };
        let ops = geom::path_ops(&geom::pieces(&geom::samples(s)));
        self.outlines.insert(id.to_string(), ops.clone());
        ops
    }
}

/// A page's ink for a native surface: what to draw, what a pen or finger hits, and every edit
/// as an [`InkEdit`] to write. Thread safe (one lock); cheap calls, no I/O.
pub struct InkPageModel {
    state: Mutex<State>,
}

/// History depth of [`InkPageModel`]'s own undo (only used where the page has no yrs undo).
pub const HISTORY_LIMIT: usize = 200;

impl InkPageModel {
    /// The model of a page whose `ink` map holds `blobs`.
    pub fn new(blobs: Vec<InkBlob>) -> InkPageModel {
        InkPageModel::with_ids(blobs, Box::new(random_stroke_id))
    }

    /// `new` with the id generator for new strokes (nv-core: `new_stroke_id`; tests: a counter).
    pub fn with_ids(blobs: Vec<InkBlob>, new_id: IdSource) -> InkPageModel {
        InkPageModel {
            state: Mutex::new(State {
                set: InkSet::from_blobs(pairs_of(&blobs)),
                history: InkHistory::new(HISTORY_LIMIT),
                outlines: HashMap::new(),
                new_id,
            }),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State> {
        // A panic while locked can only come from a bug here; the data is still consistent.
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn edit(&self, f: impl FnOnce(&InkSet, &mut dyn FnMut() -> String) -> InkChange) -> InkEdit {
        let mut st = self.lock();
        let State { set, new_id, .. } = &mut *st;
        f(set, new_id).into()
    }

    // ------------------------------------------------------------------ keeping in step

    /// The `ink` map as the model has it.
    pub fn blobs(&self) -> Vec<InkBlob> {
        blobs(&self.lock().set.blobs())
    }

    /// Replace everything (the page was reloaded or restored).
    pub fn reset(&self, blobs: Vec<InkBlob>) {
        let mut st = self.lock();
        st.set = InkSet::from_blobs(pairs_of(&blobs));
        st.outlines.clear();
        st.history = InkHistory::new(HISTORY_LIMIT);
    }

    /// An edit returned by this model was written to the page: apply it and make it an undo step.
    pub fn commit(&self, edit: InkEdit) {
        let c = InkChange::from(&edit);
        let mut st = self.lock();
        st.apply(&c);
        st.history.record(c);
    }

    /// The page changed elsewhere (another device, the yrs undo manager): apply it. Undo steps
    /// of this model that touch the changed strokes are dropped.
    pub fn apply_remote(&self, edit: InkEdit) {
        let c = InkChange::from(&edit);
        let mut st = self.lock();
        let touched: Vec<String> = c
            .removed
            .iter()
            .chain(&c.added)
            .map(|(id, _)| id.clone())
            .collect();
        st.apply(&c);
        st.history.forget(&touched);
    }

    /// One key of the `ink` map as the page now has it (`None`: deleted), for observers that see
    /// key-by-key changes. Like `apply_remote`.
    pub fn set_entry(&self, id: String, data: Option<Vec<u8>>) {
        let mut st = self.lock();
        st.outlines.remove(&id);
        st.set.set_entry(&id, data);
        st.history.forget(std::slice::from_ref(&id));
    }

    // ------------------------------------------------------------------ drawing

    /// Strokes of `layer` (0 under, 1 over) meeting `view` (all when `None`), in drawing order,
    /// with outlines (cached per stroke) and colours (`dark`: dark-mode colours).
    pub fn draw_list(&self, layer: u8, view: Option<InkRect>, dark: bool) -> Vec<InkDrawItem> {
        let layer = if layer == 0 {
            Layer::Under
        } else {
            Layer::Over
        };
        let view = view.map_or(
            BBox {
                min_x: f32::MIN,
                min_y: f32::MIN,
                max_x: f32::MAX,
                max_y: f32::MAX,
            },
            |v| v.bbox(),
        );
        let mut st = self.lock();
        let items: Vec<(String, u32, BBox)> = st
            .set
            .visible(layer, &view)
            .into_iter()
            .filter_map(|e| {
                let s = e.stroke.as_ref()?;
                Some((e.id.clone(), u32::from_be_bytes(s.color), e.bbox))
            })
            .collect();
        items
            .into_iter()
            .filter_map(|(id, color, bbox)| {
                Some(InkDrawItem {
                    ops: st.outline(&id),
                    bounds: InkRect::of(&bbox)?,
                    layer: layer as u8,
                    color: display_color(color, dark),
                    id,
                })
            })
            .collect()
    }

    /// One stroke's outline as triangles (x, y per corner; three corners each), for GPU paths
    /// (Metal, Win2D meshes). Empty when the stroke isn't there or can't be read.
    pub fn triangles(&self, id: String) -> Vec<f32> {
        let st = self.lock();
        st.set
            .get(&id)
            .and_then(|e| e.stroke.as_ref())
            .map_or_else(Vec::new, |s| {
                geom::triangles(&geom::pieces(&geom::samples(s)))
            })
    }

    /// Every stroke in drawing order (unreadable ones last), for inspectors and tests.
    pub fn strokes(&self) -> Vec<InkStrokeSummary> {
        let st = self.lock();
        let out: Vec<InkStrokeSummary> = st
            .set
            .draw_order()
            .into_iter()
            .chain(
                st.set
                    .entries()
                    .filter(|e| e.stroke.as_ref().is_none_or(|s| s.points.is_empty())),
            )
            .map(|e| {
                let h = decode_header(&e.data).ok();
                InkStrokeSummary {
                    id: e.id.clone(),
                    readable: e.readable(),
                    tool: h.as_ref().map_or(0, |h| h.tool),
                    color: h.as_ref().map_or(0, |h| u32::from_be_bytes(h.color)),
                    width: h.as_ref().map_or(0.0, |h| h.width),
                    z: h.as_ref().map(|h| h.z.clone()).unwrap_or_default(),
                    point_count: e.stroke.as_ref().map_or(0, |s| s.points.len() as u32),
                    bounds: InkRect::of(&e.bbox),
                }
            })
            .collect();
        out
    }

    /// The page's ink as one SVG (print, export); `None` when there is none.
    pub fn svg(&self, pad: f32, max_width: Option<f32>) -> Option<String> {
        self.lock().set.svg(pad, max_width)
    }

    // ------------------------------------------------------------------ hit tests

    /// Strokes a disc of `radius` at (x, y) touches, topmost first.
    pub fn hit_point(&self, x: f32, y: f32, radius: f32) -> Result<Vec<String>, InkApiError> {
        radius_ok(radius)?;
        if !(x.is_finite() && y.is_finite()) {
            return Err(invalid("the point must be finite"));
        }
        Ok(self.lock().set.hit_point(x, y, radius))
    }

    /// Strokes the stroke eraser would delete along `track` (flat x, y).
    pub fn hit_path(&self, track: Vec<f32>, radius: f32) -> Result<Vec<String>, InkApiError> {
        let t = pairs(&track, "the track")?;
        Ok(self.lock().set.hit_path(&t, radius_ok(radius)?))
    }

    /// The lasso: strokes with at least `min_fraction` of their points inside `polygon`.
    pub fn hit_lasso(
        &self,
        polygon: Vec<f32>,
        min_fraction: f32,
    ) -> Result<Vec<String>, InkApiError> {
        let p = pairs(&polygon, "the polygon")?;
        if p.len() < 3 {
            return Err(invalid("a lasso needs at least three points"));
        }
        Ok(self.lock().set.hit_lasso(&p, min_fraction))
    }

    /// The selection frame around `ids` (`None` when none can be drawn).
    pub fn selection_bounds(&self, ids: Vec<String>) -> Option<InkRect> {
        InkRect::of(&self.lock().set.bounds(&ids))
    }

    // ------------------------------------------------------------------ edits

    /// A stroke from raw pen samples (flat: x, y, pressure, altitude, azimuth, t ms; six each),
    /// smoothed the web's way, with the next z of its layer. Empty edit when nothing is left.
    #[allow(clippy::too_many_arguments)]
    pub fn add_from_samples(
        &self,
        tool: u8,
        color: u32,
        width: f32,
        pressure: bool,
        tilt: bool,
        samples: Vec<f64>,
        created_ms: u64,
    ) -> Result<InkEdit, InkApiError> {
        if samples.len() % 6 != 0 {
            return Err(invalid(
                "samples must be six numbers each: x, y, pressure, altitude, azimuth, t",
            ));
        }
        if !(width.is_finite() && width > 0.0) {
            return Err(invalid("the width must be above 0"));
        }
        let f = (if pressure { flags::PRESSURE } else { 0 }) | (if tilt { flags::TILT } else { 0 });
        let mut b = StrokeBuilder::new(
            tool,
            color.to_be_bytes(),
            width,
            String::new(),
            f,
            0,
            OneEuroConfig::default(),
        );
        for c in samples.chunks_exact(6) {
            b.push(
                c[0] as f32,
                c[1] as f32,
                c[2] as f32,
                c[3] as f32,
                c[4] as f32,
                c[5],
            );
        }
        let stroke = b.finish();
        Ok(self.edit(|set, new_id| set.add(&stroke, &new_id(), created_ms)))
    }

    /// One eraser gesture along `track` (flat x, y). `partial`: cut strokes, else delete them.
    pub fn erase(
        &self,
        track: Vec<f32>,
        radius: f32,
        partial: bool,
    ) -> Result<InkEdit, InkApiError> {
        let t = pairs(&track, "the track")?;
        let r = radius_ok(radius)?;
        Ok(self.edit(|set, new_id| set.erase(&t, r, partial, new_id)))
    }

    /// Move strokes by (`dx`, `dy`): new ids, same z.
    pub fn translate(&self, ids: Vec<String>, dx: f32, dy: f32) -> Result<InkEdit, InkApiError> {
        if !(dx.is_finite() && dy.is_finite()) {
            return Err(invalid("the move must be finite"));
        }
        Ok(self.edit(|set, new_id| set.translate(&ids, dx, dy, new_id)))
    }

    /// Transform strokes by `matrix` (a b c d e f, see `Affine`); `scale_width` scales their
    /// widths too.
    pub fn transform(
        &self,
        ids: Vec<String>,
        matrix: Vec<f32>,
        scale_width: bool,
    ) -> Result<InkEdit, InkApiError> {
        let m = Affine::from_slice(&matrix)
            .filter(Affine::is_valid)
            .ok_or_else(|| invalid("the matrix must be six finite numbers and invertible"))?;
        Ok(self.edit(|set, new_id| set.transform(&ids, &m, scale_width, new_id)))
    }

    /// Recolour (`0xRRGGBBAA`) and/or rewidth strokes.
    pub fn restyle(&self, ids: Vec<String>, color: Option<u32>, width: Option<f32>) -> InkEdit {
        self.edit(|set, new_id| set.restyle(&ids, color, width, new_id))
    }

    /// Delete strokes (unreadable ones too).
    pub fn delete(&self, ids: Vec<String>) -> InkEdit {
        self.edit(|set, _| set.delete(&ids))
    }

    /// Copies shifted by (`dx`, `dy`), on top.
    pub fn duplicate(&self, ids: Vec<String>, dx: f32, dy: f32) -> InkEdit {
        self.edit(|set, new_id| set.duplicate(&ids, dx, dy, new_id))
    }

    /// Clipboard bytes (`clip::encode_clip`) of `ids` in drawing order; empty when none is readable.
    pub fn copy(&self, ids: Vec<String>) -> Vec<u8> {
        let blobs = self.lock().set.blobs_in_draw_order(&ids);
        if blobs.is_empty() {
            return Vec::new();
        }
        crate::clip::encode_clip(&blobs)
    }

    /// Paste clipboard bytes with the centre of their ink at (`x`, `y`): new ids, on top.
    /// Empty edit when the bytes hold no readable stroke; an error when they aren't ink.
    pub fn paste(&self, clip: Vec<u8>, x: f32, y: f32) -> Result<InkEdit, InkApiError> {
        if !(x.is_finite() && y.is_finite()) {
            return Err(invalid("the point must be finite"));
        }
        let blobs =
            crate::clip::decode_clip(&clip).ok_or_else(|| invalid("the clipboard holds no ink"))?;
        let b = crate::clip::clip_bounds(&clip);
        if b.is_empty() {
            return Ok(InkEdit::default());
        }
        let (dx, dy) = (x - (b.min_x + b.max_x) / 2.0, y - (b.min_y + b.max_y) / 2.0);
        Ok(self.edit(|set, new_id| set.paste(&blobs, dx, dy, new_id)))
    }

    pub fn bring_to_front(&self, ids: Vec<String>) -> InkEdit {
        self.edit(|set, new_id| set.bring_to_front(&ids, new_id))
    }

    pub fn send_to_back(&self, ids: Vec<String>) -> InkEdit {
        self.edit(|set, new_id| set.send_to_back(&ids, new_id))
    }

    // ------------------------------------------------------------------ own undo

    /// Undo the newest committed edit: the model is updated and the edit to write is returned.
    /// Only for pages without a yrs undo manager (nv-core's live pages use `LivePage::undo`).
    pub fn undo(&self) -> Option<InkEdit> {
        let mut st = self.lock();
        let c = st.history.undo()?;
        st.apply(&c);
        Some(c.into())
    }

    /// Redo the newest undone edit (as `undo`).
    pub fn redo(&self) -> Option<InkEdit> {
        let mut st = self.lock();
        let c = st.history.redo()?;
        st.apply(&c);
        Some(c.into())
    }

    pub fn can_undo(&self) -> bool {
        self.lock().history.can_undo()
    }

    pub fn can_redo(&self) -> bool {
        self.lock().history.can_redo()
    }
}

// ---------------------------------------------------------------------- free functions

/// The handle of selection frame `frame` at (x, y) (`Handle::code`: 0-7 resize handles clockwise
/// from top left, 8 rotate, 9 body), or `None` outside. `reach` and the rotate handle's offset
/// are in page px at `zoom` 1.
pub fn ink_handle_at(frame: InkRect, x: f32, y: f32, reach: f32, zoom: f32) -> Option<u8> {
    select::handle_at(&frame.bbox(), x, y, reach, zoom).map(Handle::code)
}

/// Where handle `handle` of `frame` is drawn, as (x, y); empty for the body or a bad code.
pub fn ink_handle_position(frame: InkRect, handle: u8, zoom: f32) -> Vec<f32> {
    Handle::from_code(handle)
        .and_then(|h| select::handle_position(&frame.bbox(), h, zoom))
        .map_or_else(Vec::new, |(x, y)| vec![x, y])
}

/// The matrix (a b c d e f) for dragging `handle` of `frame` from (x0, y0) to (x1, y1): preview
/// it as a view transform, then commit `InkPageModel::transform` with it on lift.
#[allow(clippy::too_many_arguments)]
pub fn ink_drag_matrix(
    frame: InkRect,
    handle: u8,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    keep_aspect: bool,
) -> Vec<f32> {
    let m = Handle::from_code(handle).map_or(Affine::IDENTITY, |h| {
        select::drag_transform(&frame.bbox(), h, x0, y0, x1, y1, keep_aspect)
    });
    vec![m.a, m.b, m.c, m.d, m.e, m.f]
}

/// `frame` after `matrix` (the frame to draw during a drag). `None` for a bad matrix.
pub fn ink_transformed_frame(frame: InkRect, matrix: Vec<f32>) -> Option<InkRect> {
    let m = Affine::from_slice(&matrix)?;
    InkRect::of(&select::transformed_bounds(&frame.bbox(), &m))
}

/// The ink box of clipboard bytes (`InkPageModel::copy`); `None` when they hold no ink.
pub fn ink_clip_bounds(clip: Vec<u8>) -> Option<InkRect> {
    InkRect::of(&crate::clip::clip_bounds(&clip))
}

/// One blob as a draw item (outline and colour), e.g. a piece of a partial erase previewed
/// before it is written. `None` when it can't be read or has no ink.
pub fn ink_blob_draw_item(id: String, data: Vec<u8>, dark: bool) -> Option<InkDrawItem> {
    let s = crate::blob::decode(&data).ok()?;
    let h = decode_header(&data).ok()?;
    Some(InkDrawItem {
        id,
        layer: Layer::of(s.tool) as u8,
        color: display_color(u32::from_be_bytes(s.color), dark),
        bounds: InkRect::of(&h.bbox)?,
        ops: geom::path_ops(&geom::pieces(&geom::samples(&s))),
    })
}

/// The strokes in clipboard bytes as draw items (drawing order, ids "0", "1", ...), for an image
/// of them (the PNG other apps get).
pub fn ink_clip_draw_items(clip: Vec<u8>, dark: bool) -> Vec<InkDrawItem> {
    crate::clip::decode_clip(&clip)
        .unwrap_or_default()
        .into_iter()
        .enumerate()
        .filter_map(|(i, b)| ink_blob_draw_item(i.to_string(), b, dark))
        .collect()
}

/// The colour to draw a stroke colour in (`0xRRGGBBAA`), dark mode adjusted like the web.
pub fn ink_display_color(color: u32, dark: bool) -> u32 {
    display_color(color, dark)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn counter() -> IdSource {
        let mut n = 0;
        Box::new(move || {
            n += 1;
            format!("id{n}")
        })
    }

    fn samples(y: f64) -> Vec<f64> {
        (0..30)
            .flat_map(|i| [10.0 + i as f64 * 4.0, y, 0.5, 1.57, 0.0, i as f64 * 8.0])
            .collect()
    }

    #[test]
    fn edits_round_trip_through_commit_and_undo() {
        let m = InkPageModel::with_ids(vec![], counter());
        let e = m
            .add_from_samples(0, 0x1d4ed8ff, 2.5, true, false, samples(50.0), 99)
            .unwrap();
        assert_eq!(e.added.len(), 1);
        assert!(m.blobs().is_empty(), "nothing changes before commit");
        m.commit(e);
        let e = m
            .add_from_samples(1, 0xffd40080, 18.0, false, false, samples(80.0), 99)
            .unwrap();
        m.commit(e);
        assert_eq!(m.draw_list(0, None, false).len(), 1);
        let over = m.draw_list(1, None, true);
        assert_eq!(over.len(), 1);
        assert_eq!(over[0].color, 0x1d4ed8ff);
        assert!(!over[0].ops.is_empty());
        assert!(!m.triangles("id1".into()).is_empty());
        let off = InkRect {
            min_x: 1000.0,
            min_y: 1000.0,
            max_x: 1100.0,
            max_y: 1100.0,
        };
        assert!(m.draw_list(1, Some(off), false).is_empty());

        let hit = m.hit_point(50.0, 50.0, 3.0).unwrap();
        assert_eq!(hit, ["id1"]);
        let e = m.erase(vec![60.0, 0.0, 60.0, 100.0], 4.0, true).unwrap();
        assert_eq!(e.removed_ids(), ["id1", "id2"]);
        m.commit(e);
        assert_eq!(m.strokes().len(), 4);
        let undo = m.undo().unwrap();
        assert_eq!(undo.added.len(), 2);
        assert_eq!(m.strokes().len(), 2);
        assert!(m.can_redo());
        m.redo().unwrap();
        assert_eq!(m.strokes().len(), 4);

        let all: Vec<String> = m.strokes().into_iter().map(|s| s.id).collect();
        let frame = m.selection_bounds(all.clone()).unwrap();
        let mat = ink_drag_matrix(
            frame,
            Handle::BottomRight.code(),
            frame.max_x,
            frame.max_y,
            frame.max_x + 10.0,
            frame.max_y + 10.0,
            true,
        );
        let e = m.transform(all.clone(), mat.clone(), true).unwrap();
        assert_eq!(e.removed.len(), 4);
        assert!(ink_transformed_frame(frame, mat).is_some());
        assert!(m.transform(all, vec![0.0; 6], true).is_err());
    }

    #[test]
    fn bad_input_is_an_error() {
        let m = InkPageModel::new(vec![]);
        assert!(m.erase(vec![1.0], 4.0, false).is_err());
        assert!(m.erase(vec![1.0, 2.0], 0.0, false).is_err());
        assert!(m.hit_lasso(vec![0.0, 0.0, 1.0, 1.0], 0.5).is_err());
        assert!(m
            .add_from_samples(0, 0, 2.0, true, false, vec![1.0; 5], 0)
            .is_err());
        assert!(m.translate(vec![], f32::NAN, 0.0).is_err());
        assert_eq!(m.undo(), None);
    }

    #[test]
    fn remote_changes_and_unreadable_blobs() {
        let m = InkPageModel::with_ids(
            vec![InkBlob {
                id: "future".into(),
                data: vec![9, 1, 2],
            }],
            counter(),
        );
        let e = m
            .add_from_samples(0, 0xff, 2.0, false, false, samples(10.0), 0)
            .unwrap();
        m.commit(e.clone());
        m.apply_remote(InkEdit {
            removed: e.added.clone(),
            added: vec![],
        });
        assert!(
            !m.can_undo(),
            "a step on a stroke someone else removed is dropped"
        );
        let s = m.strokes();
        assert_eq!((s.len(), s[0].readable), (1, false));
        m.set_entry("x".into(), Some(e.added[0].data.clone()));
        assert_eq!(m.draw_list(1, None, false).len(), 1);
        assert!(m.svg(4.0, None).is_some());
        m.reset(vec![]);
        assert!(m.blobs().is_empty());
    }

    #[test]
    fn copy_and_paste_across_pages() {
        let a = InkPageModel::with_ids(vec![], counter());
        let e = a
            .add_from_samples(0, 0x112233ff, 2.0, false, false, samples(50.0), 1)
            .unwrap();
        a.commit(e.clone());
        let clip = a.copy(e.added.iter().map(|b| b.id.clone()).collect());
        let r = ink_clip_bounds(clip.clone()).unwrap();
        assert_eq!(ink_clip_draw_items(clip.clone(), false).len(), 1);
        let b = InkPageModel::with_ids(vec![], counter());
        let p = b.paste(clip, 500.0, 400.0).unwrap();
        assert_eq!(p.added.len(), 1);
        b.commit(p);
        let f = b.strokes()[0].bounds.unwrap();
        let (cx, cy) = ((f.min_x + f.max_x) / 2.0, (f.min_y + f.max_y) / 2.0);
        assert!(
            (cx - 500.0).abs() < 1.0 && (cy - 400.0).abs() < 1.0,
            "{cx} {cy}"
        );
        assert!(((f.max_x - f.min_x) - (r.max_x - r.min_x)).abs() < 1.0);
        assert!(b.paste(b"nope".to_vec(), 0.0, 0.0).is_err());
        assert!(a.copy(vec!["missing".into()]).is_empty());
    }

    #[test]
    fn handles_and_ids() {
        let f = InkRect {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 100.0,
            max_y: 50.0,
        };
        assert_eq!(
            ink_handle_at(f, 100.0, 50.0, 5.0, 1.0),
            Some(Handle::BottomRight.code())
        );
        assert_eq!(
            ink_handle_position(f, Handle::Right.code(), 1.0),
            vec![100.0, 25.0]
        );
        assert!(ink_handle_position(f, Handle::Body.code(), 1.0).is_empty());
        assert_eq!(
            ink_drag_matrix(f, 77, 0.0, 0.0, 1.0, 1.0, true),
            vec![1.0, 0.0, 0.0, 1.0, 0.0, 0.0]
        );
        let id = random_stroke_id();
        assert_eq!(id.len(), 12);
        assert_ne!(id, random_stroke_id());
        assert_eq!(ink_display_color(0x000000ff, true), 0xe6e6e6ff);
    }
}
