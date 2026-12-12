//! The selection frame: what a selection of strokes looks like on screen and how dragging it
//! turns into a transform (PLAN_INK I5). Pure geometry; the app draws the frame and handles.
//!
//! The frame is the union of the selected strokes' ink boxes. It has eight resize handles (the
//! corners and edge midpoints), a rotate handle above the top edge, and the body (drag to move).
//! A drag gives an [`Affine`] from the frame at the start of the gesture to where the pointer is
//! now; apps preview it as a view transform and commit it once, when the pointer lifts.

use crate::blob::BBox;
use crate::transform::Affine;

/// How far above the top edge the rotate handle sits (page px, before zoom).
pub const ROTATE_OFFSET: f32 = 24.0;
/// Frames are never resized smaller than this (page px) on an axis.
pub const MIN_SIDE: f32 = 2.0;

/// A part of the selection frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Handle {
    TopLeft,
    Top,
    TopRight,
    Right,
    BottomRight,
    Bottom,
    BottomLeft,
    Left,
    Rotate,
    /// Inside the frame: moves the selection.
    Body,
}

impl Handle {
    pub const ALL: [Handle; 10] = [
        Handle::TopLeft,
        Handle::Top,
        Handle::TopRight,
        Handle::Right,
        Handle::BottomRight,
        Handle::Bottom,
        Handle::BottomLeft,
        Handle::Left,
        Handle::Rotate,
        Handle::Body,
    ];

    /// A stable number for FFI (0..=9 in [`Handle::ALL`] order).
    pub fn code(self) -> u8 {
        Handle::ALL.iter().position(|h| *h == self).unwrap_or(9) as u8
    }

    pub fn from_code(c: u8) -> Option<Handle> {
        Handle::ALL.get(c as usize).copied()
    }

    /// The fraction across (x) and down (y) the frame of a resize handle; the opposite one is
    /// the anchor that stays put.
    fn at(self) -> Option<(f32, f32)> {
        Some(match self {
            Handle::TopLeft => (0.0, 0.0),
            Handle::Top => (0.5, 0.0),
            Handle::TopRight => (1.0, 0.0),
            Handle::Right => (1.0, 0.5),
            Handle::BottomRight => (1.0, 1.0),
            Handle::Bottom => (0.5, 1.0),
            Handle::BottomLeft => (0.0, 1.0),
            Handle::Left => (0.0, 0.5),
            Handle::Rotate | Handle::Body => return None,
        })
    }
}

fn lerp(a: f32, b: f32, t: f32) -> f32 {
    a + (b - a) * t
}

/// Where a handle is drawn (its centre), for a frame `b` at a zoom of `zoom` (screen px per
/// page px; the rotate handle keeps its distance on screen). `None` for the body.
pub fn handle_position(b: &BBox, h: Handle, zoom: f32) -> Option<(f32, f32)> {
    if h == Handle::Rotate {
        let z = if zoom.is_finite() && zoom > 0.0 {
            zoom
        } else {
            1.0
        };
        return Some(((b.min_x + b.max_x) / 2.0, b.min_y - ROTATE_OFFSET / z));
    }
    let (fx, fy) = h.at()?;
    Some((lerp(b.min_x, b.max_x, fx), lerp(b.min_y, b.max_y, fy)))
}

/// The part of the frame `b` at (x, y): a handle within `reach` page px (the nearest wins), the
/// body inside the frame, else `None`.
pub fn handle_at(b: &BBox, x: f32, y: f32, reach: f32, zoom: f32) -> Option<Handle> {
    if b.is_empty() {
        return None;
    }
    let mut best: Option<(f32, Handle)> = None;
    for h in Handle::ALL {
        let Some((hx, hy)) = handle_position(b, h, zoom) else {
            continue;
        };
        let d = ((hx - x).powi(2) + (hy - y).powi(2)).sqrt();
        if d <= reach && best.is_none_or(|(bd, _)| d < bd) {
            best = Some((d, h));
        }
    }
    if let Some((_, h)) = best {
        return Some(h);
    }
    (x >= b.min_x && x <= b.max_x && y >= b.min_y && y <= b.max_y).then_some(Handle::Body)
}

/// The transform for dragging handle `h` of frame `b` from (`x0`, `y0`) to (`x1`, `y1`).
///
/// - Body: a move.
/// - Rotate: a turn about the frame's centre by the angle the pointer swept.
/// - Corners: scale about the opposite corner; with `keep_aspect` (the default for ink, like
///   OneNote) one factor for both axes. Edges scale one axis about the opposite edge.
///
/// A handle dragged across its anchor flips the selection. Each axis keeps at least
/// [`MIN_SIDE`] so the map can always be undone.
pub fn drag_transform(
    b: &BBox,
    h: Handle,
    x0: f32,
    y0: f32,
    x1: f32,
    y1: f32,
    keep_aspect: bool,
) -> Affine {
    let (dx, dy) = (x1 - x0, y1 - y0);
    if b.is_empty() || ![x0, y0, x1, y1].iter().all(|v| v.is_finite()) {
        return Affine::IDENTITY;
    }
    let (cx, cy) = ((b.min_x + b.max_x) / 2.0, (b.min_y + b.max_y) / 2.0);
    match h {
        Handle::Body => Affine::translate(dx, dy),
        Handle::Rotate => {
            let a0 = (y0 - cy).atan2(x0 - cx);
            let a1 = (y1 - cy).atan2(x1 - cx);
            Affine::rotate_about(a1 - a0, cx, cy)
        }
        _ => {
            let (fx, fy) = h.at().unwrap_or((0.5, 0.5));
            let (w, hgt) = (b.max_x - b.min_x, b.max_y - b.min_y);
            // The anchor is the opposite point of the frame.
            let (ax, ay) = (
                lerp(b.min_x, b.max_x, 1.0 - fx),
                lerp(b.min_y, b.max_y, 1.0 - fy),
            );
            let factor = |side: f32, moved: f32, dir: f32| -> f32 {
                if side <= 0.0 {
                    return 1.0;
                }
                let s = (side + moved * dir) / side;
                let min = MIN_SIDE / side;
                if s.abs() < min {
                    if s < 0.0 {
                        -min
                    } else {
                        min
                    }
                } else {
                    s
                }
            };
            // Which way each axis grows for this handle (0: the axis doesn't change).
            let dir_x = if fx == 0.5 { 0.0 } else { fx * 2.0 - 1.0 };
            let dir_y = if fy == 0.5 { 0.0 } else { fy * 2.0 - 1.0 };
            let mut sx = if dir_x == 0.0 {
                1.0
            } else {
                factor(w, dx, dir_x)
            };
            let mut sy = if dir_y == 0.0 {
                1.0
            } else {
                factor(hgt, dy, dir_y)
            };
            if keep_aspect && dir_x != 0.0 && dir_y != 0.0 {
                // The larger change wins; the sign of each axis is kept (a flip stays a flip).
                let m = sx.abs().max(sy.abs());
                sx = m.copysign(sx);
                sy = m.copysign(sy);
            }
            Affine::scale_about(sx, sy, ax, ay)
        }
    }
}

/// The frame after a transform: the box around the four transformed corners.
pub fn transformed_bounds(b: &BBox, m: &Affine) -> BBox {
    let mut out = BBox::EMPTY;
    if b.is_empty() {
        return out;
    }
    for (x, y) in [
        (b.min_x, b.min_y),
        (b.max_x, b.min_y),
        (b.max_x, b.max_y),
        (b.min_x, b.max_y),
    ] {
        let (tx, ty) = m.apply(x, y);
        out.add(tx, ty);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame() -> BBox {
        BBox {
            min_x: 100.0,
            min_y: 100.0,
            max_x: 200.0,
            max_y: 150.0,
        }
    }

    #[test]
    fn finds_handles_and_body() {
        let b = frame();
        assert_eq!(handle_at(&b, 101.0, 99.0, 6.0, 1.0), Some(Handle::TopLeft));
        assert_eq!(handle_at(&b, 150.0, 150.0, 6.0, 1.0), Some(Handle::Bottom));
        assert_eq!(handle_at(&b, 150.0, 76.0, 6.0, 1.0), Some(Handle::Rotate));
        assert_eq!(handle_at(&b, 150.0, 88.0, 6.0, 2.0), Some(Handle::Rotate));
        assert_eq!(handle_at(&b, 140.0, 120.0, 6.0, 1.0), Some(Handle::Body));
        assert_eq!(handle_at(&b, 40.0, 120.0, 6.0, 1.0), None);
        assert_eq!(handle_at(&BBox::EMPTY, 0.0, 0.0, 6.0, 1.0), None);
        for h in Handle::ALL {
            assert_eq!(Handle::from_code(h.code()), Some(h));
        }
        assert_eq!(Handle::from_code(10), None);
    }

    #[test]
    fn drags_become_transforms() {
        let b = frame();
        let m = drag_transform(&b, Handle::Body, 0.0, 0.0, 5.0, 6.0, true);
        assert_eq!(m, Affine::translate(5.0, 6.0));
        // Bottom-right corner dragged +100 x, +10 y: aspect kept, the larger factor (2) wins.
        let m = drag_transform(&b, Handle::BottomRight, 200.0, 150.0, 300.0, 160.0, true);
        assert_eq!(m.apply(100.0, 100.0), (100.0, 100.0));
        assert_eq!(m.apply(200.0, 150.0), (300.0, 200.0));
        // Free: each axis on its own.
        let m = drag_transform(&b, Handle::BottomRight, 200.0, 150.0, 300.0, 160.0, false);
        assert_eq!(m.apply(200.0, 150.0), (300.0, 160.0));
        // An edge only scales its axis, about the opposite edge.
        let m = drag_transform(&b, Handle::Left, 100.0, 120.0, 150.0, 999.0, true);
        assert_eq!(m.apply(200.0, 120.0), (200.0, 120.0));
        assert_eq!(m.apply(100.0, 120.0), (150.0, 120.0));
        // Dragged right onto the anchor: clamped, still invertible.
        let m = drag_transform(&b, Handle::Left, 100.0, 120.0, 200.0, 120.0, true);
        assert!(m.is_valid());
        // Rotate a quarter turn about the centre.
        let m = drag_transform(&b, Handle::Rotate, 250.0, 125.0, 150.0, 225.0, true);
        let (x, y) = m.apply(200.0, 125.0);
        assert!((x - 150.0).abs() < 1e-3 && (y - 175.0).abs() < 1e-3);
        let t = transformed_bounds(&b, &m);
        assert!((t.max_x - t.min_x - 50.0).abs() < 1e-3);
    }
}
