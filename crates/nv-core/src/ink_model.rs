//! The ink core (`nv_ink::api`) through uniffi: the page's ink model, its edits, and the select
//! tool's handle maths. Additive: the calls in `ink.rs` are unchanged. See
//! docs/rewrite/INK.md and docs/rewrite/status/notes/ink-uniffi.md.
//!
//! The model never writes the page. Every edit it returns is written with
//! `LivePage::commit_ink_edit` (one transaction, one undo step). The model is kept in step with
//! the page by an observer on the `ink` map, so remote changes, `undo()` / `redo()` and the older
//! `add_ink_stroke` / `erase_ink` / ... calls all show up in it.

use std::sync::Arc;

use nv_ink::api;
use nv_model::ink as model;
use nv_model::yrs::types::EntryChange;
use nv_model::yrs::{Any, Map, Observable, Out};

use crate::ink::{ink_origin, new_stroke_id, InkError};
use crate::LivePage;

pub use nv_ink::api::{InkBlob, InkDrawItem, InkEdit, InkRect, InkStrokeSummary};

#[uniffi::remote(Record)]
pub struct InkBlob {
    pub id: String,
    pub data: Vec<u8>,
}

#[uniffi::remote(Record)]
pub struct InkEdit {
    pub removed: Vec<InkBlob>,
    pub added: Vec<InkBlob>,
}

#[uniffi::remote(Record)]
pub struct InkRect {
    pub min_x: f32,
    pub min_y: f32,
    pub max_x: f32,
    pub max_y: f32,
}

#[uniffi::remote(Record)]
pub struct InkDrawItem {
    pub id: String,
    pub layer: u8,
    pub color: u32,
    pub bounds: InkRect,
    pub ops: Vec<f32>,
}

#[uniffi::remote(Record)]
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

impl From<api::InkApiError> for InkError {
    fn from(e: api::InkApiError) -> InkError {
        match e {
            api::InkApiError::Invalid { message } => InkError::Invalid { message },
        }
    }
}

/// A page's ink as the native renderer holds it: what to draw, what a pen or finger hits, and
/// every edit as an `InkEdit` to write with `LivePage::commit_ink_edit`.
#[derive(uniffi::Object)]
pub struct InkPageModel {
    inner: api::InkPageModel,
}

impl InkPageModel {
    pub(crate) fn from_blobs(blobs: Vec<InkBlob>) -> InkPageModel {
        InkPageModel {
            inner: api::InkPageModel::with_ids(blobs, Box::new(new_stroke_id)),
        }
    }
}

#[uniffi::export]
impl InkPageModel {
    /// The `ink` map as the model has it.
    pub fn blobs(&self) -> Vec<InkBlob> {
        self.inner.blobs()
    }
    /// Replace everything (the page was reloaded or restored).
    pub fn reset(&self, blobs: Vec<InkBlob>) {
        self.inner.reset(blobs)
    }
    /// An edit from this model was written to the page: apply it and make it an undo step.
    pub fn commit(&self, edit: InkEdit) {
        self.inner.commit(edit)
    }
    /// The page changed elsewhere: apply it.
    pub fn apply_remote(&self, edit: InkEdit) {
        self.inner.apply_remote(edit)
    }
    /// One key of the `ink` map as the page now has it (`None`: deleted).
    pub fn set_entry(&self, id: String, data: Option<Vec<u8>>) {
        self.inner.set_entry(id, data)
    }

    /// Strokes of `layer` (0 under the text boxes, 1 over) meeting `view` (all when `None`).
    pub fn draw_list(&self, layer: u8, view: Option<InkRect>, dark: bool) -> Vec<InkDrawItem> {
        self.inner.draw_list(layer, view, dark)
    }
    /// One stroke's outline as triangles (x, y per corner).
    pub fn triangles(&self, id: String) -> Vec<f32> {
        self.inner.triangles(id)
    }
    pub fn strokes(&self) -> Vec<InkStrokeSummary> {
        self.inner.strokes()
    }
    /// The page's ink as one SVG; `None` when there is none.
    pub fn svg(&self, pad: f32, max_width: Option<f32>) -> Option<String> {
        self.inner.svg(pad, max_width)
    }

    /// Strokes a disc of `radius` at (x, y) touches, topmost first.
    pub fn hit_point(&self, x: f32, y: f32, radius: f32) -> Result<Vec<String>, InkError> {
        Ok(self.inner.hit_point(x, y, radius)?)
    }
    /// Strokes a disc of `radius` dragged along `track` (flat x, y) touches.
    pub fn hit_path(&self, track: Vec<f32>, radius: f32) -> Result<Vec<String>, InkError> {
        Ok(self.inner.hit_path(track, radius)?)
    }
    /// Strokes with at least `min_fraction` of their points inside `polygon` (flat x, y).
    pub fn hit_lasso(&self, polygon: Vec<f32>, min_fraction: f32) -> Result<Vec<String>, InkError> {
        Ok(self.inner.hit_lasso(polygon, min_fraction)?)
    }
    pub fn selection_bounds(&self, ids: Vec<String>) -> Option<InkRect> {
        self.inner.selection_bounds(ids)
    }

    /// A stroke from raw samples (x, y, pressure, altitude, azimuth, t ms; six each).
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
    ) -> Result<InkEdit, InkError> {
        Ok(self
            .inner
            .add_from_samples(tool, color, width, pressure, tilt, samples, created_ms)?)
    }
    pub fn erase(&self, track: Vec<f32>, radius: f32, partial: bool) -> Result<InkEdit, InkError> {
        Ok(self.inner.erase(track, radius, partial)?)
    }
    pub fn translate(&self, ids: Vec<String>, dx: f32, dy: f32) -> Result<InkEdit, InkError> {
        Ok(self.inner.translate(ids, dx, dy)?)
    }
    /// `matrix`: a b c d e f.
    pub fn transform(
        &self,
        ids: Vec<String>,
        matrix: Vec<f32>,
        scale_width: bool,
    ) -> Result<InkEdit, InkError> {
        Ok(self.inner.transform(ids, matrix, scale_width)?)
    }
    pub fn restyle(&self, ids: Vec<String>, color: Option<u32>, width: Option<f32>) -> InkEdit {
        self.inner.restyle(ids, color, width)
    }
    pub fn delete(&self, ids: Vec<String>) -> InkEdit {
        self.inner.delete(ids)
    }
    /// Clipboard bytes of `ids` (drawing order) for a private pasteboard type; empty when none
    /// is readable. Paste them on any page with `paste`.
    pub fn copy(&self, ids: Vec<String>) -> Vec<u8> {
        self.inner.copy(ids)
    }
    /// Paste clipboard bytes from `copy` with the centre of their ink at (`x`, `y`): new ids,
    /// on top of their layers. Write it with `commit_ink_edit`.
    pub fn paste(&self, clip: Vec<u8>, x: f32, y: f32) -> Result<InkEdit, InkError> {
        Ok(self.inner.paste(clip, x, y)?)
    }
    pub fn duplicate(&self, ids: Vec<String>, dx: f32, dy: f32) -> InkEdit {
        self.inner.duplicate(ids, dx, dy)
    }
    pub fn bring_to_front(&self, ids: Vec<String>) -> InkEdit {
        self.inner.bring_to_front(ids)
    }
    pub fn send_to_back(&self, ids: Vec<String>) -> InkEdit {
        self.inner.send_to_back(ids)
    }

    /// The model's own undo, for surfaces without a live page; live pages use `LivePage::undo`.
    pub fn undo(&self) -> Option<InkEdit> {
        self.inner.undo()
    }
    pub fn redo(&self) -> Option<InkEdit> {
        self.inner.redo()
    }
    pub fn can_undo(&self) -> bool {
        self.inner.can_undo()
    }
    pub fn can_redo(&self) -> bool {
        self.inner.can_redo()
    }
}

/// The handle under (x, y) of a selection frame (0-7 resize clockwise from top left, 8 rotate,
/// 9 body), `None` outside.
#[uniffi::export]
pub fn ink_handle_at(frame: InkRect, x: f32, y: f32, reach: f32, zoom: f32) -> Option<u8> {
    api::ink_handle_at(frame, x, y, reach, zoom)
}

/// Where to draw a handle: x, y.
#[uniffi::export]
pub fn ink_handle_position(frame: InkRect, handle: u8, zoom: f32) -> Vec<f32> {
    api::ink_handle_position(frame, handle, zoom)
}

/// The matrix (a b c d e f) of dragging `handle` from (x0, y0) to (x1, y1).
#[uniffi::export]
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
    api::ink_drag_matrix(frame, handle, x0, y0, x1, y1, keep_aspect)
}

/// `frame` after `matrix`; `None` for a bad matrix.
#[uniffi::export]
pub fn ink_transformed_frame(frame: InkRect, matrix: Vec<f32>) -> Option<InkRect> {
    api::ink_transformed_frame(frame, matrix)
}

/// The colour to draw a stroke colour in, dark mode adjusted.
/// The ink box of clipboard bytes (`InkPageModel::copy`); `None` when they hold no ink.
#[uniffi::export]
pub fn ink_clip_bounds(clip: Vec<u8>) -> Option<InkRect> {
    api::ink_clip_bounds(clip)
}

/// The strokes in clipboard bytes as draw items (outline ops and colours, drawing order), to
/// render the image other apps get.
#[uniffi::export]
pub fn ink_clip_draw_items(clip: Vec<u8>, dark: bool) -> Vec<InkDrawItem> {
    api::ink_clip_draw_items(clip, dark)
}

/// One blob as a draw item (outline ops and colour); `None` when it can't be read. For drawing
/// strokes that aren't written yet (a partial erase's pieces while the eraser moves).
#[uniffi::export]
pub fn ink_blob_draw_item(id: String, data: Vec<u8>, dark: bool) -> Option<InkDrawItem> {
    api::ink_blob_draw_item(id, data, dark)
}

#[uniffi::export]
pub fn ink_display_color(color: u32, dark: bool) -> u32 {
    api::ink_display_color(color, dark)
}

/// The model of a live page and the observer that keeps it in step with the `ink` map.
pub(crate) struct ModelHold {
    model: Arc<InkPageModel>,
}

fn buffer_of(v: &Out) -> Option<Vec<u8>> {
    match v {
        Out::Any(Any::Buffer(b)) => Some(b.to_vec()),
        _ => None,
    }
}

impl LivePage {
    fn make_ink_model(&self) -> ModelHold {
        let blobs = model::ink_blobs(self.doc())
            .into_iter()
            .map(|(id, data)| InkBlob { id, data })
            .collect();
        let model = Arc::new(InkPageModel::from_blobs(blobs));
        let target = model.clone();
        let ink = self.doc().get_or_insert_map(nv_model::page::INK_KEY);
        let map = ink.clone();
        ink.observe("nv-core:ink-model", move |txn, event| {
            for (key, change) in event.keys(txn) {
                let data = match change {
                    EntryChange::Removed(_) => None,
                    EntryChange::Inserted(_) | EntryChange::Updated(_, _) => {
                        map.get(txn, key).as_ref().and_then(buffer_of)
                    }
                };
                // Entries that are not blobs are not strokes: treat as gone.
                target.set_entry(key.to_string(), data);
            }
        });
        ModelHold { model }
    }
}

#[uniffi::export]
impl LivePage {
    /// The page's ink model (the same object every call). It follows the page: remote edits,
    /// `undo()` / `redo()` and the older ink calls update it.
    pub fn ink_model(&self) -> Arc<InkPageModel> {
        let mut guard = self.ink_model.lock().unwrap();
        guard
            .get_or_insert_with(|| self.make_ink_model())
            .model
            .clone()
    }

    /// Write an edit made by the model (`InkPageModel::add_from_samples`, `erase`, `transform`,
    /// ...) in one transaction, one undo step, sent like other local edits; then tell the model.
    /// Returns the ids removed. Fails with `Invalid` (nothing written) when a removed stroke is
    /// no longer on the page with the same bytes, so a stale model can't delete a stroke that
    /// someone just changed.
    pub fn commit_ink_edit(&self, edit: InkEdit) -> Result<Vec<String>, InkError> {
        let model = self.ink_model();
        let gone = self.ink_edit(|doc| {
            for b in &edit.removed {
                if model::ink_blob(doc, &b.id).as_deref() != Some(b.data.as_slice()) {
                    return Err(InkError::Invalid {
                        message: format!("stroke {} changed on the page", b.id),
                    });
                }
            }
            let removed = edit.removed_ids();
            let added: Vec<(String, Vec<u8>)> = edit
                .added
                .iter()
                .map(|b| (b.id.clone(), b.data.clone()))
                .collect();
            Ok(model::commit_ink_with(
                doc,
                Some(ink_origin()),
                &removed,
                &added,
            ))
        })?;
        model.commit(edit);
        Ok(gone)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn samples() -> Vec<f64> {
        (0..12)
            .flat_map(|i| [10.0 + i as f64 * 5.0, 20.0, 0.5, 0.0, 0.0, i as f64 * 10.0])
            .collect()
    }

    #[test]
    fn free_functions() {
        let f = InkRect {
            min_x: 0.0,
            min_y: 0.0,
            max_x: 100.0,
            max_y: 50.0,
        };
        assert_eq!(ink_handle_at(f, 50.0, 25.0, 8.0, 1.0), Some(9));
        assert_eq!(ink_handle_position(f, 0, 1.0).len(), 2);
        let m = ink_drag_matrix(f, 9, 0.0, 0.0, 5.0, 7.0, false);
        assert_eq!(m, vec![1.0, 0.0, 0.0, 1.0, 5.0, 7.0]);
        let t = ink_transformed_frame(f, m).unwrap();
        assert_eq!((t.min_x, t.min_y), (5.0, 7.0));
        assert_eq!(ink_display_color(0x000000ff, false), 0x000000ff);
    }

    #[test]
    fn errors_map() {
        let m = InkPageModel::from_blobs(vec![]);
        assert!(matches!(
            m.hit_point(0.0, 0.0, 0.0),
            Err(InkError::Invalid { .. })
        ));
        assert!(m.undo().is_none());
    }

    #[test]
    fn model_edits_round_trip() {
        let m = InkPageModel::from_blobs(vec![]);
        let e = m
            .add_from_samples(0, 0x112233ff, 3.0, false, false, samples(), 1)
            .unwrap();
        assert_eq!(e.added.len(), 1);
        m.commit(e.clone());
        assert_eq!(m.strokes().len(), 1);
        let id = e.added[0].id.clone();
        assert_eq!(m.hit_point(30.0, 20.0, 4.0).unwrap(), vec![id.clone()]);
        assert_eq!(m.draw_list(1, None, false).len(), 1);
        let mv = m.translate(vec![id], 5.0, 0.0).unwrap();
        assert_eq!((mv.removed.len(), mv.added.len()), (1, 1));
        m.commit(mv);
        assert!(m.can_undo());
        let undone = m.undo().unwrap();
        assert_eq!(undone.removed.len(), 1);
    }

    #[test]
    fn clipboard_and_held_shapes() {
        let m = InkPageModel::from_blobs(vec![]);
        let e = m
            .add_from_samples(0, 0x112233ff, 3.0, false, false, samples(), 1)
            .unwrap();
        m.commit(e.clone());
        let clip = m.copy(vec![e.added[0].id.clone()]);
        assert!(ink_clip_bounds(clip.clone()).is_some());
        assert_eq!(ink_clip_draw_items(clip.clone(), true).len(), 1);
        let item = ink_blob_draw_item("x".into(), e.added[0].data.clone(), false).unwrap();
        assert_eq!((item.color, item.layer), (0x112233ff, 1));
        assert!(ink_blob_draw_item("x".into(), vec![1, 2], false).is_none());
        let other = InkPageModel::from_blobs(vec![]);
        let p = other.paste(clip, 300.0, 300.0).unwrap();
        assert_eq!(p.added.len(), 1);
        assert_ne!(p.added[0].id, e.added[0].id);

        let b = crate::ink::InkStrokeBuilder::with_smoothing(0, 0xff, 2.0, true, false, 2);
        b.push_many(
            (0..60)
                .flat_map(|i| [i as f64 * 3.0, 40.0, 0.5, 1.5, 0.0, i as f64 * 5.0])
                .collect(),
        )
        .unwrap();
        assert_eq!(b.snap_shape(), Some(0));
        assert_eq!(b.held_shape(), Some(0));
        b.push(0.0, 200.0, 0.5, 1.5, 0.0, 1000.0);
        assert!(!b.preview(vec![]).is_empty());
    }
}
