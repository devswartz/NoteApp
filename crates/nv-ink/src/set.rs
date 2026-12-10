//! A page's ink in memory: the `ink` map's entries (stroke id -> blob), decoded once, with every
//! edit the apps make expressed as an [`InkChange`] (PLAN_INK, "Storage" and "Undo").
//!
//! The set never writes a page itself. An edit **returns** the change (ids removed, with their old
//! blobs, and blobs added); the caller writes it to the page's `ink` map in one transaction
//! (`nv_model::ink::commit_ink_with(doc, origin, removed ids, added)` in nv-core) and then
//! [`InkSet::apply`]s it. Because a change carries the old blobs it is its own undo record:
//! [`InkChange::inverse`] is the change that undoes it, and [`InkHistory`] keeps a stack of them
//! for surfaces that have no yrs undo manager (nv-core's live pages keep using theirs).
//!
//! Rules (the web's, `src/ink/strokes.ts` and `InkSurface.tsx`, and nv-core's `ink.rs`):
//! - Strokes are immutable: every edit of a stroke deletes it and adds the result under a **new
//!   id** (`new_id`), keeping its z key unless the edit is about z.
//! - Strokes this build can't decode (a newer app's) are kept, listed, never drawn, hit or
//!   rewritten; only an explicit delete removes them.
//! - Two layers: highlighters under the text boxes, everything else over them; each layer draws
//!   in z order, then id.

use crate::blob::{decode, decode_header, encode, tool, BBox, Stroke, MAX_POINTS};
use crate::transform::{restyle_stroke, transform_stroke, translate_stroke, Affine};
use crate::zkey::{bottom_z, cmp_draw, top_z, z_after, z_before};
use crate::{erase, geom, hit};
use std::collections::BTreeMap;

/// The layer a stroke draws in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Layer {
    /// Highlighters: under the text boxes.
    Under = 0,
    /// Pens and everything else: over the text boxes.
    Over = 1,
}

impl Layer {
    pub fn of(tool_id: u8) -> Layer {
        if tool_id == tool::HIGHLIGHTER {
            Layer::Under
        } else {
            Layer::Over
        }
    }
}

/// One entry of the `ink` map.
#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub id: String,
    pub data: Vec<u8>,
    /// The decoded stroke; `None` when this build can't read the blob.
    pub stroke: Option<Stroke>,
    /// The header's ink box (empty when unreadable or without points).
    pub bbox: BBox,
}

impl Entry {
    pub fn new(id: String, data: Vec<u8>) -> Entry {
        let stroke = decode(&data).ok();
        let bbox = match (&stroke, decode_header(&data)) {
            (Some(_), Ok(h)) => crate::ink_bounds(&h),
            _ => BBox::EMPTY,
        };
        Entry {
            id,
            data,
            stroke,
            bbox,
        }
    }

    pub fn readable(&self) -> bool {
        self.stroke.is_some()
    }

    /// The z key ("" when unreadable: such strokes are never drawn).
    pub fn z(&self) -> &str {
        self.stroke.as_ref().map_or("", |s| s.z.as_str())
    }

    pub fn layer(&self) -> Option<Layer> {
        self.stroke.as_ref().map(|s| Layer::of(s.tool))
    }

    fn drawable(&self) -> Option<&Stroke> {
        self.stroke.as_ref().filter(|s| !s.points.is_empty())
    }
}

/// One edit of a page's ink: what to delete (with the blobs it had, for undo) and what to add.
/// Write it to the page in **one** transaction.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct InkChange {
    pub removed: Vec<(String, Vec<u8>)>,
    pub added: Vec<(String, Vec<u8>)>,
}

impl InkChange {
    pub fn is_empty(&self) -> bool {
        self.removed.is_empty() && self.added.is_empty()
    }

    pub fn removed_ids(&self) -> Vec<String> {
        self.removed.iter().map(|(id, _)| id.clone()).collect()
    }

    pub fn added_ids(&self) -> Vec<String> {
        self.added.iter().map(|(id, _)| id.clone()).collect()
    }

    /// The change that undoes this one: what was added goes, what was removed comes back.
    pub fn inverse(&self) -> InkChange {
        InkChange {
            removed: self.added.clone(),
            added: self.removed.clone(),
        }
    }

    /// This change, then `next`, as one change (for one undo step over several writes, such as
    /// the erases of one gesture). Strokes added here and removed by `next` cancel out.
    pub fn then(mut self, next: InkChange) -> InkChange {
        for (id, blob) in next.removed {
            if let Some(i) = self.added.iter().position(|(a, _)| *a == id) {
                self.added.remove(i);
            } else {
                self.removed.push((id, blob));
            }
        }
        for (id, blob) in next.added {
            self.added.retain(|(a, _)| *a != id);
            self.added.push((id, blob));
        }
        self
    }
}

/// The page's strokes, keyed by id.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct InkSet {
    entries: BTreeMap<String, Entry>,
}

fn track_box(track: &[[f32; 2]], by: f32) -> BBox {
    let mut b = BBox::EMPTY;
    track.iter().for_each(|p| b.add(p[0], p[1]));
    b.inflate(by)
}

impl InkSet {
    pub fn new() -> InkSet {
        InkSet::default()
    }

    /// From the `ink` map's entries (id, blob). Empty blobs are left out, as the web's `pageInk`
    /// does; anything else is kept, readable or not.
    pub fn from_blobs<I: IntoIterator<Item = (String, Vec<u8>)>>(blobs: I) -> InkSet {
        let mut set = InkSet::new();
        for (id, data) in blobs {
            set.put(id, data);
        }
        set
    }

    fn put(&mut self, id: String, data: Vec<u8>) {
        if data.is_empty() {
            self.entries.remove(&id);
        } else {
            self.entries.insert(id.clone(), Entry::new(id, data));
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn get(&self, id: &str) -> Option<&Entry> {
        self.entries.get(id)
    }

    /// Every entry (id order).
    pub fn entries(&self) -> impl Iterator<Item = &Entry> {
        self.entries.values()
    }

    /// Every entry as (id, blob): what the page's `ink` map should hold.
    pub fn blobs(&self) -> Vec<(String, Vec<u8>)> {
        self.entries
            .values()
            .map(|e| (e.id.clone(), e.data.clone()))
            .collect()
    }

    /// Bring the set up to date with the page (a remote change, or after writing `change`).
    pub fn apply(&mut self, change: &InkChange) {
        for (id, _) in &change.removed {
            self.entries.remove(id);
        }
        for (id, data) in &change.added {
            self.put(id.clone(), data.clone());
        }
    }

    /// Write one entry as the page now has it (`None`: the key is gone). For observers that see
    /// the map key by key.
    pub fn set_entry(&mut self, id: &str, data: Option<Vec<u8>>) {
        match data {
            Some(d) => self.put(id.to_string(), d),
            None => {
                self.entries.remove(id);
            }
        }
    }

    /// Readable strokes with points, in drawing order: the under layer (highlighters) first,
    /// then the over layer; each by z key, then id.
    pub fn draw_order(&self) -> Vec<&Entry> {
        let mut v: Vec<&Entry> = self
            .entries
            .values()
            .filter(|e| e.drawable().is_some())
            .collect();
        v.sort_by(|a, b| {
            a.layer()
                .cmp(&b.layer())
                .then_with(|| cmp_draw(a.z(), &a.id, b.z(), &b.id))
        });
        v
    }

    /// `draw_order` limited to one layer and to strokes whose ink box meets `view` (page px).
    pub fn visible(&self, layer: Layer, view: &BBox) -> Vec<&Entry> {
        self.draw_order()
            .into_iter()
            .filter(|e| e.layer() == Some(layer) && e.bbox.intersects(view))
            .collect()
    }

    /// The box around the given strokes' ink (empty when none is readable).
    pub fn bounds(&self, ids: &[String]) -> BBox {
        let mut b = BBox::EMPTY;
        for e in ids.iter().filter_map(|id| self.entries.get(id)) {
            if !e.bbox.is_empty() {
                b.add(e.bbox.min_x, e.bbox.min_y);
                b.add(e.bbox.max_x, e.bbox.max_y);
            }
        }
        b
    }

    fn layer_keys(&self, layer: Layer) -> impl Iterator<Item = &str> {
        self.entries
            .values()
            .filter(move |e| e.layer() == Some(layer))
            .map(|e| e.z())
    }

    /// The z key for a new stroke of `tool_id`: after the highest on its layer (the web's rule).
    pub fn next_z(&self, tool_id: u8) -> String {
        z_after(top_z(self.layer_keys(Layer::of(tool_id))))
    }

    fn readable<'a>(&'a self, ids: &'a [String]) -> impl Iterator<Item = (&'a Entry, &'a Stroke)> {
        let mut seen: Vec<&str> = Vec::new();
        ids.iter().filter_map(move |id| {
            if seen.contains(&id.as_str()) {
                return None;
            }
            seen.push(id.as_str());
            let e = self.entries.get(id)?;
            Some((e, e.stroke.as_ref()?))
        })
    }

    // ------------------------------------------------------------------ hit tests (read only)

    /// Strokes a disc of radius `r` at (x, y) touches, top first (a tap selects the first).
    pub fn hit_point(&self, x: f32, y: f32, r: f32) -> Vec<String> {
        let reach = track_box(&[[x, y]], r);
        let mut v: Vec<String> = self
            .draw_order()
            .into_iter()
            .filter(|e| e.bbox.intersects(&reach))
            .filter(|e| {
                e.drawable()
                    .is_some_and(|s| hit::hit_point(&geom::samples(s), x, y, r))
            })
            .map(|e| e.id.clone())
            .collect();
        v.reverse();
        v
    }

    /// Strokes the stroke eraser would delete: a disc of radius `r` dragged along `track`.
    pub fn hit_path(&self, track: &[[f32; 2]], r: f32) -> Vec<String> {
        let reach = track_box(track, r);
        self.draw_order()
            .into_iter()
            .filter(|e| e.bbox.intersects(&reach))
            .filter(|e| {
                e.drawable()
                    .is_some_and(|s| hit::hit_path(&geom::samples(s), track, r))
            })
            .map(|e| e.id.clone())
            .collect()
    }

    /// The lasso: strokes with at least `min_fraction` of their points (and at least one) inside
    /// the polygon (even-odd rule). The web's engine uses 0.5.
    pub fn hit_lasso(&self, poly: &[[f32; 2]], min_fraction: f32) -> Vec<String> {
        let reach = track_box(poly, 0.0);
        self.draw_order()
            .into_iter()
            .filter(|e| e.bbox.intersects(&reach))
            .filter(|e| {
                e.drawable()
                    .is_some_and(|s| hit::hit_lasso(&s.points, poly, min_fraction))
            })
            .map(|e| e.id.clone())
            .collect()
    }

    // ------------------------------------------------------------------ edits (return changes)

    fn removal(&self, e: &Entry) -> (String, Vec<u8>) {
        (e.id.clone(), e.data.clone())
    }

    /// Add a finished stroke under `id`: z after the highest on its layer, `created` set, points
    /// cut at the format's limit. Empty strokes add nothing.
    pub fn add(&self, stroke: &Stroke, id: &str, created: u64) -> InkChange {
        if stroke.points.is_empty() {
            return InkChange::default();
        }
        let mut s = stroke.clone();
        s.points.truncate(MAX_POINTS);
        s.z = self.next_z(s.tool);
        s.created = created;
        InkChange {
            removed: self
                .entries
                .get(id)
                .map(|e| vec![self.removal(e)])
                .unwrap_or_default(),
            added: vec![(id.to_string(), encode(&s))],
        }
    }

    /// One eraser gesture: a disc of radius `r` along `track`. With `partial` each touched stroke
    /// is cut and its pieces added with new ids; otherwise touched strokes go whole.
    pub fn erase(
        &self,
        track: &[[f32; 2]],
        r: f32,
        partial: bool,
        new_id: &mut dyn FnMut() -> String,
    ) -> InkChange {
        let reach = track_box(track, r);
        let mut change = InkChange::default();
        for e in self.entries.values() {
            let Some(s) = &e.stroke else { continue };
            if !e.bbox.intersects(&reach) {
                continue;
            }
            if partial {
                if let Some(pieces) = erase::erase_split(s, track, r) {
                    change.removed.push(self.removal(e));
                    change
                        .added
                        .extend(pieces.iter().map(|p| (new_id(), encode(p))));
                }
            } else if hit::hit_path(&geom::samples(s), track, r) {
                change.removed.push(self.removal(e));
            }
        }
        change
    }

    fn rewrite(
        &self,
        ids: &[String],
        new_id: &mut dyn FnMut() -> String,
        mut f: impl FnMut(&Stroke) -> Option<Stroke>,
    ) -> InkChange {
        let mut change = InkChange::default();
        for (e, s) in self.readable(ids) {
            if let Some(n) = f(s) {
                change.removed.push(self.removal(e));
                change.added.push((new_id(), encode(&n)));
            }
        }
        change
    }

    /// Move strokes by (`dx`, `dy`) (the web's move: same z, new ids). Missing and unreadable
    /// strokes are skipped. Old and new ids pair up by position in the change.
    pub fn translate(
        &self,
        ids: &[String],
        dx: f32,
        dy: f32,
        new_id: &mut dyn FnMut() -> String,
    ) -> InkChange {
        self.rewrite(ids, new_id, |s| Some(translate_stroke(s, dx, dy)))
    }

    /// Resize, rotate or flip strokes by `m` (see `transform_stroke`); strokes `m` would push
    /// off the page's coordinate range are left as they are.
    pub fn transform(
        &self,
        ids: &[String],
        m: &Affine,
        scale_width: bool,
        new_id: &mut dyn FnMut() -> String,
    ) -> InkChange {
        self.rewrite(ids, new_id, |s| transform_stroke(s, m, scale_width))
    }

    /// Recolour (`0xRRGGBBAA`) and/or rewidth strokes. Strokes already like that are skipped.
    pub fn restyle(
        &self,
        ids: &[String],
        color: Option<u32>,
        width: Option<f32>,
        new_id: &mut dyn FnMut() -> String,
    ) -> InkChange {
        self.rewrite(ids, new_id, |s| {
            let n = restyle_stroke(s, color, width);
            (encode(&n) != encode(s)).then_some(n)
        })
    }

    /// Delete strokes by id (unreadable ones too: that is the user's choice).
    pub fn delete(&self, ids: &[String]) -> InkChange {
        let mut change = InkChange::default();
        for id in ids {
            if change.removed.iter().any(|(r, _)| r == id) {
                continue;
            }
            if let Some(e) = self.entries.get(id) {
                change.removed.push(self.removal(e));
            }
        }
        change
    }

    /// Copies of strokes shifted by (`dx`, `dy`), on top of their layers in their old order
    /// (paste, duplicate). Nothing is removed.
    pub fn duplicate(
        &self,
        ids: &[String],
        dx: f32,
        dy: f32,
        new_id: &mut dyn FnMut() -> String,
    ) -> InkChange {
        let mut tops = [
            top_z(self.layer_keys(Layer::Under)).map(str::to_string),
            top_z(self.layer_keys(Layer::Over)).map(str::to_string),
        ];
        let mut change = InkChange::default();
        for (_, s) in self.in_draw_order(ids) {
            let top = &mut tops[Layer::of(s.tool) as usize];
            let z = z_after(top.as_deref());
            *top = Some(z.clone());
            let mut n = translate_stroke(s, dx, dy);
            n.z = z;
            change.added.push((new_id(), encode(&n)));
        }
        change
    }

    /// Strokes from blobs (the clipboard's, in drawing order) added shifted by (`dx`, `dy`), on
    /// top of their layers in that order, with new ids. Unreadable blobs are skipped.
    pub fn paste(
        &self,
        blobs: &[Vec<u8>],
        dx: f32,
        dy: f32,
        new_id: &mut dyn FnMut() -> String,
    ) -> InkChange {
        let mut tops = [
            top_z(self.layer_keys(Layer::Under)).map(str::to_string),
            top_z(self.layer_keys(Layer::Over)).map(str::to_string),
        ];
        let mut change = InkChange::default();
        for b in blobs {
            let Ok(s) = crate::blob::decode(b) else {
                continue;
            };
            if s.points.is_empty() {
                continue;
            }
            let top = &mut tops[Layer::of(s.tool) as usize];
            let z = z_after(top.as_deref());
            *top = Some(z.clone());
            let mut n = translate_stroke(&s, dx, dy);
            n.z = z;
            change.added.push((new_id(), encode(&n)));
        }
        change
    }

    /// The blobs of `ids` (readable ones) in drawing order, for the clipboard.
    pub fn blobs_in_draw_order(&self, ids: &[String]) -> Vec<Vec<u8>> {
        self.in_draw_order(ids)
            .into_iter()
            .map(|(e, _)| e.data.clone())
            .collect()
    }

    fn in_draw_order<'a>(&'a self, ids: &'a [String]) -> Vec<(&'a Entry, &'a Stroke)> {
        let mut v: Vec<(&Entry, &Stroke)> = self.readable(ids).collect();
        v.sort_by(|(a, _), (b, _)| cmp_draw(a.z(), &a.id, b.z(), &b.id));
        v
    }

    /// Raise strokes above everything on their layer, keeping their order among themselves.
    pub fn bring_to_front(&self, ids: &[String], new_id: &mut dyn FnMut() -> String) -> InkChange {
        let mut tops = [
            top_z(self.layer_keys(Layer::Under)).map(str::to_string),
            top_z(self.layer_keys(Layer::Over)).map(str::to_string),
        ];
        let mut change = InkChange::default();
        for (e, s) in self.in_draw_order(ids) {
            let top = &mut tops[Layer::of(s.tool) as usize];
            let z = z_after(top.as_deref());
            *top = Some(z.clone());
            change.removed.push(self.removal(e));
            change
                .added
                .push((new_id(), encode(&Stroke { z, ..s.clone() })));
        }
        change
    }

    /// Lower strokes below everything on their layer, keeping their order among themselves.
    /// Strokes whose layer's lowest key is empty (nothing sorts below it) stay where they are.
    pub fn send_to_back(&self, ids: &[String], new_id: &mut dyn FnMut() -> String) -> InkChange {
        let mut lows = [
            bottom_z(self.layer_keys(Layer::Under)).map(str::to_string),
            bottom_z(self.layer_keys(Layer::Over)).map(str::to_string),
        ];
        let mut change = InkChange::default();
        let mut order = self.in_draw_order(ids);
        order.reverse(); // the highest goes down first, so the rest end up below it in order
        for (e, s) in order {
            let low = &mut lows[Layer::of(s.tool) as usize];
            let Some(z) = low.as_deref().and_then(z_before) else {
                continue;
            };
            *low = Some(z.clone());
            change.removed.push(self.removal(e));
            change
                .added
                .push((new_id(), encode(&Stroke { z, ..s.clone() })));
        }
        change
    }

    // ------------------------------------------------------------------ output

    /// The page's ink as one SVG, the web's `inkSvg` (`src/ink/svg.ts`): highlighters first, then
    /// pens, each in z order; the page origin kept in view; `pad` page px around the ink; no
    /// wider than `max_width` (scaled down) when given. `None` when nothing can be drawn.
    pub fn svg(&self, pad: f32, max_width: Option<f32>) -> Option<String> {
        let items = self.draw_order();
        if items.is_empty() {
            return None;
        }
        let (mut x0, mut y0, mut x1, mut y1) = (f32::INFINITY, f32::INFINITY, f32::MIN, f32::MIN);
        for e in &items {
            x0 = x0.min(e.bbox.min_x);
            y0 = y0.min(e.bbox.min_y);
            x1 = x1.max(e.bbox.max_x);
            y1 = y1.max(e.bbox.max_y);
        }
        let (x0, y0) = (x0.min(0.0) - pad, y0.min(0.0) - pad);
        let (w, h) = (x1 + pad - x0, y1 + pad - y0);
        let scale = match max_width {
            Some(m) if m > 0.0 && w > m => m / w,
            _ => 1.0,
        };
        let mut out = format!(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" class=\"ink-svg\" viewBox=\"{} {} {} {}\" width=\"{}\" height=\"{}\" fill-rule=\"nonzero\">",
            num(x0), num(y0), num(w), num(h), num(w * scale), num(h * scale)
        );
        for e in items {
            let Some(s) = e.drawable() else { continue };
            let [r, g, b, a] = s.color;
            out.push_str(&format!(
                "<path d=\"{}\" fill=\"#{r:02x}{g:02x}{b:02x}\"",
                geom::svg_path(&geom::pieces(&geom::samples(s)))
            ));
            if a < 255 {
                out.push_str(&format!(" fill-opacity=\"{}\"", num(a as f32 / 255.0)));
            }
            out.push_str("/>");
        }
        out.push_str("</svg>");
        Some(out)
    }
}

/// A number the way the web's svg.ts writes it (`String(Math.round(n * 100) / 100)`).
fn num(n: f32) -> String {
    let v = ((n as f64) * 100.0 + 0.5).floor() / 100.0;
    if v == 0.0 {
        "0".to_string()
    } else {
        format!("{v}")
    }
}

/// The colour a stroke is drawn in (`0xRRGGBBAA`), the web's `displayColor`: in dark mode, ink
/// darker than 25% luminance is drawn light grey (#e6e6e6) with its own alpha, so black ink
/// stays readable. Stored colours never change.
pub fn display_color(color: u32, dark: bool) -> u32 {
    if dark {
        let [r, g, b, a] = color.to_be_bytes();
        let lum = (0.2126 * r as f64 + 0.7152 * g as f64 + 0.0722 * b as f64) / 255.0;
        if lum < 0.25 {
            return (0xe6e6e6 << 8) | a as u32;
        }
    }
    color
}

/// An undo stack of ink changes, for surfaces with no yrs undo manager (a page not opened live,
/// a preview, tests). Record each change after writing it; `undo` / `redo` hand back the change
/// to write (and to `apply`).
#[derive(Clone, Debug, Default)]
pub struct InkHistory {
    undo: Vec<InkChange>,
    redo: Vec<InkChange>,
    limit: usize,
}

impl InkHistory {
    /// A stack keeping at most `limit` steps (0: no limit).
    pub fn new(limit: usize) -> InkHistory {
        InkHistory {
            limit,
            ..InkHistory::default()
        }
    }

    /// A change was written: it is the newest step and the redo steps are dropped.
    pub fn record(&mut self, change: InkChange) {
        if change.is_empty() {
            return;
        }
        self.redo.clear();
        self.undo.push(change);
        if self.limit > 0 && self.undo.len() > self.limit {
            self.undo.remove(0);
        }
    }

    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }

    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }

    /// The change that undoes the newest step (write it, then `apply` it).
    pub fn undo(&mut self) -> Option<InkChange> {
        let c = self.undo.pop()?;
        let inv = c.inverse();
        self.redo.push(c);
        Some(inv)
    }

    /// The change that redoes the newest undone step.
    pub fn redo(&mut self) -> Option<InkChange> {
        let c = self.redo.pop()?;
        self.undo.push(c.clone());
        Some(c)
    }

    /// Strokes a remote edit removed or replaced can't be brought back sensibly: drop every step
    /// that touches one of `ids` (the web's undo is per origin and has the same effect).
    pub fn forget(&mut self, ids: &[String]) {
        let touches = |c: &InkChange| {
            c.removed
                .iter()
                .chain(&c.added)
                .any(|(id, _)| ids.contains(id))
        };
        self.undo.retain(|c| !touches(c));
        self.redo.retain(|c| !touches(c));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::blob::{flags, Point};

    fn line(tool_id: u8, x0: f32, y: f32, x1: f32) -> Stroke {
        let n = 20;
        Stroke {
            tool: tool_id,
            color: [0, 0, 0, 255],
            width: 2.0,
            z: String::new(),
            flags: flags::PRESSURE,
            created: 0,
            points: (0..=n)
                .map(|i| Point::new(x0 + (x1 - x0) * i as f32 / n as f32, y, 0.5))
                .collect(),
        }
    }

    fn ids() -> impl FnMut() -> String {
        let mut n = 0;
        move || {
            n += 1;
            format!("n{n:03}")
        }
    }

    fn with(strokes: &[(&str, Stroke)]) -> InkSet {
        let mut set = InkSet::new();
        for (id, s) in strokes {
            let c = set.add(s, id, 7);
            set.apply(&c);
        }
        set
    }

    #[test]
    fn add_gives_layered_z_keys() {
        let set = with(&[
            ("p1", line(tool::PEN, 0.0, 10.0, 100.0)),
            ("h1", line(tool::HIGHLIGHTER, 0.0, 20.0, 100.0)),
            ("p2", line(tool::PEN, 0.0, 30.0, 100.0)),
        ]);
        let z = |id: &str| set.get(id).unwrap().z().to_string();
        assert_eq!(
            (z("p1"), z("h1"), z("p2")),
            ("a0".into(), "a0".into(), "a1".into())
        );
        let order: Vec<&str> = set.draw_order().iter().map(|e| e.id.as_str()).collect();
        assert_eq!(order, ["h1", "p1", "p2"]);
        assert_eq!(set.get("p1").unwrap().stroke.as_ref().unwrap().created, 7);
        assert!(set
            .add(
                &Stroke {
                    points: vec![],
                    ..line(0, 0.0, 0.0, 1.0)
                },
                "e",
                0
            )
            .is_empty());
    }

    #[test]
    fn unreadable_strokes_are_kept_but_not_touched() {
        let mut set = with(&[("p1", line(tool::PEN, 0.0, 10.0, 100.0))]);
        set.set_entry("future", Some(vec![9, 9, 9]));
        set.set_entry("empty", Some(vec![]));
        assert_eq!(set.len(), 2);
        assert!(!set.get("future").unwrap().readable());
        assert_eq!(set.draw_order().len(), 1);
        let all = vec!["p1".to_string(), "future".to_string()];
        let c = set.translate(&all, 1.0, 1.0, &mut ids());
        assert_eq!(c.removed_ids(), ["p1"]);
        assert_eq!(set.delete(&all).removed_ids(), all);
        let gone = set.erase(
            &[[-50.0, -50.0], [5000.0, 5000.0]],
            5000.0,
            false,
            &mut ids(),
        );
        assert_eq!(gone.removed_ids(), ["p1"]);
    }

    #[test]
    fn hit_tests_follow_draw_order() {
        let set = with(&[
            ("a", line(tool::PEN, 0.0, 10.0, 100.0)),
            ("b", line(tool::PEN, 50.0, 10.0, 150.0)),
            ("c", line(tool::PEN, 0.0, 200.0, 100.0)),
        ]);
        assert_eq!(set.hit_point(60.0, 10.0, 2.0), ["b", "a"]);
        assert_eq!(
            set.hit_path(&[[60.0, 0.0], [60.0, 300.0]], 2.0),
            ["a", "b", "c"]
        );
        let poly = [[-5.0, 0.0], [105.0, 0.0], [105.0, 20.0], [-5.0, 20.0]];
        assert_eq!(set.hit_lasso(&poly, 0.5), ["a", "b"]);
        assert_eq!(set.hit_lasso(&poly, 0.9), ["a"]);
        let b = set.bounds(&["a".into(), "c".into()]);
        assert!(b.min_y < 10.0 && b.max_y > 200.0);
    }

    #[test]
    fn erase_partial_cuts_with_new_ids() {
        let set = with(&[("a", line(tool::PEN, 0.0, 10.0, 100.0))]);
        let c = set.erase(&[[50.0, 0.0], [50.0, 20.0]], 4.0, true, &mut ids());
        assert_eq!(c.removed_ids(), ["a"]);
        assert_eq!(c.added_ids(), ["n001", "n002"]);
        let mut after = set.clone();
        after.apply(&c);
        assert_eq!(after.len(), 2);
        let mut back = after.clone();
        back.apply(&c.inverse());
        assert_eq!(back, set);
    }

    #[test]
    fn transforms_restyle_and_z_moves() {
        let set = with(&[
            ("a", line(tool::PEN, 0.0, 10.0, 100.0)),
            ("b", line(tool::PEN, 0.0, 20.0, 100.0)),
            ("c", line(tool::PEN, 0.0, 30.0, 100.0)),
        ]);
        let ab = vec!["a".to_string(), "b".to_string(), "a".to_string()];
        let t = set.transform(
            &ab,
            &Affine::scale_about(2.0, 2.0, 0.0, 0.0),
            true,
            &mut ids(),
        );
        assert_eq!(t.removed_ids(), ["a", "b"]);
        let s = decode(&t.added[0].1).unwrap();
        assert_eq!((s.points[1].x, s.width, s.z.as_str()), (10.0, 4.0, "a0"));
        let r = set.restyle(&ab, Some(0xff0000ff), None, &mut ids());
        assert_eq!(decode(&r.added[0].1).unwrap().color, [255, 0, 0, 255]);
        assert!(set
            .restyle(&ab, Some(0x000000ff), Some(2.0), &mut ids())
            .is_empty());

        let mut front = set.clone();
        front.apply(&front.bring_to_front(&ab, &mut ids()));
        let order: Vec<String> = front.draw_order().iter().map(|e| e.id.clone()).collect();
        assert_eq!(order, ["c", "n001", "n002"]);

        let mut back = set.clone();
        back.apply(&back.send_to_back(&["c".into(), "b".into()], &mut ids()));
        let order: Vec<String> = back.draw_order().iter().map(|e| e.id.clone()).collect();
        // b then c (their old order), both below a.
        assert_eq!(order, ["n002", "n001", "a"]);

        let d = set.duplicate(&ab, 5.0, 5.0, &mut ids());
        assert!(d.removed.is_empty());
        let zs: Vec<String> = d.added.iter().map(|(_, b)| decode(b).unwrap().z).collect();
        assert_eq!(zs, ["a3", "a4"]);
    }

    #[test]
    fn history_undoes_and_redoes() {
        let mut set = InkSet::new();
        let mut h = InkHistory::new(2);
        for (i, y) in [10.0, 20.0, 30.0].into_iter().enumerate() {
            let c = set.add(&line(tool::PEN, 0.0, y, 50.0), &format!("s{i}"), 0);
            set.apply(&c);
            h.record(c);
        }
        let u = h.undo().unwrap();
        set.apply(&u);
        assert_eq!(set.len(), 2);
        set.apply(&h.undo().unwrap());
        assert!(!h.can_undo()); // the limit kept two steps
        set.apply(&h.redo().unwrap());
        assert_eq!(set.len(), 2);
        assert!(h.can_redo());
        h.forget(&["s2".into()]);
        assert!(!h.can_redo());
    }

    #[test]
    fn changes_chain() {
        let a = InkChange {
            removed: vec![("x".into(), vec![1])],
            added: vec![("y".into(), vec![2]), ("z".into(), vec![3])],
        };
        let b = InkChange {
            removed: vec![("y".into(), vec![2])],
            added: vec![("w".into(), vec![4])],
        };
        let c = a.then(b);
        assert_eq!(c.removed_ids(), ["x"]);
        assert_eq!(c.added_ids(), ["z", "w"]);
    }

    #[test]
    fn svg_and_colours() {
        assert_eq!(InkSet::new().svg(4.0, None), None);
        let mut h = line(tool::HIGHLIGHTER, 10.0, 10.0, 60.0);
        h.color = [255, 255, 0, 128];
        let set = with(&[("p", line(tool::PEN, 10.0, 10.0, 60.0)), ("h", h)]);
        let svg = set.svg(4.0, Some(32.0)).unwrap();
        assert!(svg.starts_with(
            "<svg xmlns=\"http://www.w3.org/2000/svg\" class=\"ink-svg\" viewBox=\"-4 -4 "
        ));
        let hi = svg.find("#ffff00").unwrap();
        assert!(hi < svg.find("#000000").unwrap(), "highlighter first");
        assert!(svg.contains("fill-opacity=\"0.5\""));
        assert!(svg.contains("width=\"32\""));
        assert_eq!(num(-0.001), "0");
        assert_eq!(num(0.125), "0.13");
        assert_eq!(num(12.5), "12.5");
        assert_eq!(display_color(0x000000ff, true), 0xe6e6e6ff);
        assert_eq!(display_color(0x00000080, false), 0x00000080);
        assert_eq!(display_color(0xffd400ff, true), 0xffd400ff);
    }
}
