//! Draw and hold: recognising a hand-drawn stroke as a clean shape (line, arrow, rectangle or
//! square, ellipse or circle, triangle, polygon) and turning and scaling it while the pen is
//! still down.
//!
//! The app notices the pen resting (about 500 ms without moving) and calls
//! `StrokeBuilder::snap_shape`; on a match the builder's stroke becomes the shape and every later
//! sample adjusts it ([`Held::adjust`]: a similarity about the shape's anchor that keeps the
//! point the pen rested on under the pen). When nothing matches the stroke stays as drawn.
//!
//! The recogniser works on the stroke resampled evenly along its length, so how fast parts were
//! drawn doesn't matter:
//! - open strokes: a **line** when no point is far from the chord; an **arrow** when a long
//!   straight shaft ends in one or two short strokes back from its tip;
//! - closed strokes (the ends meet): both an **ellipse** (extents along the principal axes) and a
//!   **polygon** (Douglas-Peucker corners, near-straight corners dropped) are fitted and the
//!   closer one wins if it is close enough. Four right-ish corners make a **rectangle** (a
//!   **square** when the sides are near equal), three a **triangle**, five to eight a
//!   **polygon** (made regular when it nearly is). Near-axis-aligned shapes are straightened.

use crate::blob::Point;
use core::f32::consts::{PI, TAU};

/// What a stroke was recognised as.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShapeKind {
    Line,
    Arrow,
    Rectangle,
    Square,
    Ellipse,
    Circle,
    Triangle,
    Polygon,
}

impl ShapeKind {
    /// For the FFI: 0 line, 1 arrow, 2 rectangle, 3 square, 4 ellipse, 5 circle, 6 triangle, 7 polygon.
    pub fn code(self) -> u8 {
        self as u8
    }

    pub fn name(self) -> &'static str {
        match self {
            ShapeKind::Line => "Line",
            ShapeKind::Arrow => "Arrow",
            ShapeKind::Rectangle => "Rectangle",
            ShapeKind::Square => "Square",
            ShapeKind::Ellipse => "Ellipse",
            ShapeKind::Circle => "Circle",
            ShapeKind::Triangle => "Triangle",
            ShapeKind::Polygon => "Polygon",
        }
    }
}

/// A clean shape: the polyline to draw (closed shapes repeat their first vertex at the end) and
/// the point it turns and scales about while held.
#[derive(Clone, Debug, PartialEq)]
pub struct Shape {
    pub kind: ShapeKind,
    pub path: Vec<[f32; 2]>,
    pub anchor: [f32; 2],
}

/// Strokes whose box diagonal is shorter than this (page px) are never shapes.
pub const MIN_SIZE: f32 = 12.0;
/// Edges are drawn with points at most this far apart (page px), so the curve fit keeps them straight.
const EDGE_STEP: f32 = 4.0;
/// Rotations this close to an axis (radians) are straightened.
const AXIS_SNAP: f32 = 7.0 * PI / 180.0;

type V = [f32; 2];

fn sub(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1]]
}
fn len(a: V) -> f32 {
    (a[0] * a[0] + a[1] * a[1]).sqrt()
}
fn dist(a: V, b: V) -> f32 {
    len(sub(a, b))
}

fn seg_dist(p: V, a: V, b: V) -> f32 {
    let d = sub(b, a);
    let l2 = d[0] * d[0] + d[1] * d[1];
    let t = if l2 < 1e-9 {
        0.0
    } else {
        (((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / l2).clamp(0.0, 1.0)
    };
    dist(p, [a[0] + t * d[0], a[1] + t * d[1]])
}

fn path_len(p: &[V]) -> f32 {
    p.windows(2).map(|w| dist(w[0], w[1])).sum()
}

/// `p` resampled at `n` evenly spaced points along its length (ends kept).
fn resample(p: &[V], n: usize) -> Vec<V> {
    let total = path_len(p);
    if p.len() < 2 || total <= 0.0 || n < 2 {
        return p.to_vec();
    }
    let step = total / (n - 1) as f32;
    let mut out = vec![p[0]];
    let mut need = step;
    let mut acc = 0.0;
    for w in p.windows(2) {
        let l = dist(w[0], w[1]);
        while l > 0.0 && acc + l >= need && out.len() < n - 1 {
            let f = (need - acc) / l;
            out.push([
                w[0][0] + (w[1][0] - w[0][0]) * f,
                w[0][1] + (w[1][1] - w[0][1]) * f,
            ]);
            need += step;
        }
        acc += l;
    }
    out.push(*p.last().unwrap());
    out
}

/// Douglas-Peucker: indices of the kept points of an open polyline.
fn rdp(p: &[V], tol: f32) -> Vec<usize> {
    if p.len() < 3 {
        return (0..p.len()).collect();
    }
    let mut keep = vec![false; p.len()];
    keep[0] = true;
    keep[p.len() - 1] = true;
    let mut stack = vec![(0, p.len() - 1)];
    while let Some((a, b)) = stack.pop() {
        let mut worst = (0.0f32, 0usize);
        for (i, q) in p.iter().enumerate().take(b).skip(a + 1) {
            let d = seg_dist(*q, p[a], p[b]);
            if d > worst.0 {
                worst = (d, i);
            }
        }
        if worst.0 > tol {
            keep[worst.1] = true;
            stack.push((a, worst.1));
            stack.push((worst.1, b));
        }
    }
    (0..p.len()).filter(|&i| keep[i]).collect()
}

fn bbox_diag(p: &[V]) -> f32 {
    let (mut x0, mut y0, mut x1, mut y1) = (f32::MAX, f32::MAX, f32::MIN, f32::MIN);
    for q in p {
        x0 = x0.min(q[0]);
        y0 = y0.min(q[1]);
        x1 = x1.max(q[0]);
        y1 = y1.max(q[1]);
    }
    dist([x0, y0], [x1, y1])
}

fn rotate(v: V, a: f32) -> V {
    let (s, c) = a.sin_cos();
    [v[0] * c - v[1] * s, v[0] * s + v[1] * c]
}

/// An angle (radians) turned to the nearest axis when it is close to one.
fn snap_axis(theta: f32, period: f32) -> f32 {
    let k = (theta / period).round();
    if (theta - k * period).abs() < AXIS_SNAP {
        k * period
    } else {
        theta
    }
}

/// Recognise a stroke's points (any spacing) as a shape; `None` when nothing fits.
pub fn recognize(points: &[Point]) -> Option<Shape> {
    let raw: Vec<V> = points
        .iter()
        .filter(|p| p.x.is_finite() && p.y.is_finite())
        .map(|p| [p.x, p.y])
        .collect();
    if raw.len() < 3 {
        return None;
    }
    let diag = bbox_diag(&raw);
    let total = path_len(&raw);
    if diag < MIN_SIZE || total <= 0.0 {
        return None;
    }
    let pts = resample(&raw, 160);
    let gap = dist(pts[0], *pts.last().unwrap());
    if gap <= 0.12 * total && total > 2.0 * diag {
        closed_shape(&pts[..pts.len() - 1], diag)
    } else {
        line(&pts).or_else(|| arrow(&pts, diag))
    }
}

fn line(p: &[V]) -> Option<Shape> {
    let (a, b) = (p[0], *p.last().unwrap());
    let chord = dist(a, b);
    if chord < MIN_SIZE || chord < 0.6 * path_len(p) {
        return None;
    }
    let dev = p.iter().map(|q| seg_dist(*q, a, b)).fold(0.0, f32::max);
    if dev > (0.06 * chord).max(2.0) {
        return None;
    }
    // Near horizontal or vertical lines are straightened about their start.
    let d = sub(b, a);
    let theta = snap_axis(d[1].atan2(d[0]), PI / 2.0);
    let b = [a[0] + chord * theta.cos(), a[1] + chord * theta.sin()];
    Some(Shape {
        kind: ShapeKind::Line,
        path: vec![a, b],
        anchor: a,
    })
}

fn arrow(p: &[V], diag: f32) -> Option<Shape> {
    let idx = rdp(p, (0.04 * diag).max(2.0));
    if !(3..=6).contains(&idx.len()) {
        return None;
    }
    let a = p[idx[0]];
    let t = p[idx[1]];
    let shaft = dist(a, t);
    if shaft < MIN_SIZE {
        return None;
    }
    // The shaft is straight.
    if p[..=idx[1]]
        .iter()
        .any(|q| seg_dist(*q, a, t) > 0.08 * shaft)
    {
        return None;
    }
    // Everything after the tip is a short head near it, pointing back along the shaft.
    let rest = &p[idx[1]..];
    if rest.iter().any(|q| dist(*q, t) > 0.6 * shaft) {
        return None;
    }
    let back = sub(a, t);
    let wings: Vec<V> = idx[2..]
        .iter()
        .map(|&i| p[i])
        .filter(|w| dist(*w, t) > 0.08 * shaft)
        .collect();
    if wings.is_empty() {
        return None;
    }
    let mut head = 0.0;
    for w in &wings {
        let v = sub(*w, t);
        let cos = (v[0] * back[0] + v[1] * back[1]) / (len(v) * len(back));
        if cos < (75.0f32).to_radians().cos() {
            return None;
        }
        head += len(v);
    }
    let head = (head / wings.len() as f32).clamp(0.12 * shaft, 0.4 * shaft);
    Some(arrow_shape(a, t, head))
}

fn arrow_shape(a: V, t: V, head: f32) -> Shape {
    let back = sub(a, t);
    let l = len(back).max(1e-6);
    let u = [back[0] / l * head, back[1] / l * head];
    let w1 = rotate(u, PI / 6.0);
    let w2 = rotate(u, -PI / 6.0);
    let p1 = [t[0] + w1[0], t[1] + w1[1]];
    let p2 = [t[0] + w2[0], t[1] + w2[1]];
    Shape {
        kind: ShapeKind::Arrow,
        path: vec![a, t, p1, t, p2],
        anchor: a,
    }
}

fn centroid(v: &[V]) -> V {
    let n = v.len().max(1) as f32;
    let s = v.iter().fold([0.0, 0.0], |s, p| [s[0] + p[0], s[1] + p[1]]);
    [s[0] / n, s[1] / n]
}

struct EllipseFit {
    c: V,
    a: f32,
    b: f32,
    theta: f32,
    err: f32,
}

fn fit_ellipse(p: &[V]) -> EllipseFit {
    let m = centroid(p);
    let (mut sxx, mut syy, mut sxy) = (0.0, 0.0, 0.0);
    for q in p {
        let (x, y) = (q[0] - m[0], q[1] - m[1]);
        sxx += x * x;
        syy += y * y;
        sxy += x * y;
    }
    let theta = 0.5 * (2.0 * sxy).atan2(sxx - syy);
    // Extents along the axes; the centre is their middle.
    let (mut u0, mut u1, mut v0, mut v1) = (f32::MAX, f32::MIN, f32::MAX, f32::MIN);
    for q in p {
        let r = rotate(sub(*q, m), -theta);
        u0 = u0.min(r[0]);
        u1 = u1.max(r[0]);
        v0 = v0.min(r[1]);
        v1 = v1.max(r[1]);
    }
    let a = ((u1 - u0) / 2.0).max(1e-3);
    let b = ((v1 - v0) / 2.0).max(1e-3);
    let off = rotate([(u0 + u1) / 2.0, (v0 + v1) / 2.0], theta);
    let c = [m[0] + off[0], m[1] + off[1]];
    let mut err = 0.0;
    for q in p {
        let r = rotate(sub(*q, c), -theta);
        let rho = len(r);
        let d = ((r[0] / a).powi(2) + (r[1] / b).powi(2)).sqrt();
        if d > 1e-6 {
            err += (rho - rho / d).abs();
        }
    }
    EllipseFit {
        c,
        a,
        b,
        theta,
        err: err / p.len() as f32,
    }
}

/// Corners of a closed loop: Douglas-Peucker from the point farthest from the start, close
/// corners merged, near-straight ones dropped.
fn corners(p: &[V], diag: f32) -> Vec<V> {
    let far = (0..p.len())
        .max_by(|&i, &j| dist(p[i], p[0]).total_cmp(&dist(p[j], p[0])))
        .unwrap_or(0);
    let tol = (0.05 * diag).max(2.0);
    let first: Vec<V> = p[..=far].to_vec();
    let mut second: Vec<V> = p[far..].to_vec();
    second.push(p[0]);
    let mut v: Vec<V> = rdp(&first, tol).into_iter().map(|i| first[i]).collect();
    v.pop();
    v.extend(rdp(&second, tol).into_iter().map(|i| second[i]));
    v.pop();
    // Merge close corners, then drop near-straight ones until nothing changes.
    let mut changed = true;
    while changed && v.len() >= 3 {
        changed = false;
        let n = v.len();
        for i in 0..n {
            let (a, b) = (v[i], v[(i + 1) % n]);
            if dist(a, b) < 0.12 * diag {
                v[i] = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
                v.remove((i + 1) % n);
                changed = true;
                break;
            }
        }
        if changed {
            continue;
        }
        let n = v.len();
        for i in 0..n {
            let (prev, cur, next) = (v[(i + n - 1) % n], v[i], v[(i + 1) % n]);
            let (d1, d2) = (sub(cur, prev), sub(next, cur));
            let turn = (d1[0] * d2[1] - d1[1] * d2[0]).atan2(d1[0] * d2[0] + d1[1] * d2[1]);
            if turn.abs() < 25f32.to_radians() {
                v.remove(i);
                changed = true;
                break;
            }
        }
    }
    v
}

fn polygon_err(p: &[V], v: &[V]) -> f32 {
    let n = v.len();
    p.iter()
        .map(|q| {
            (0..n)
                .map(|i| seg_dist(*q, v[i], v[(i + 1) % n]))
                .fold(f32::MAX, f32::min)
        })
        .sum::<f32>()
        / p.len() as f32
}

fn closed_shape(p: &[V], diag: f32) -> Option<Shape> {
    let e = fit_ellipse(p);
    let v = corners(p, diag);
    let poly_err = if (3..=8).contains(&v.len()) {
        polygon_err(p, &v)
    } else {
        f32::MAX
    };
    if poly_err <= 0.035 * diag && poly_err < e.err {
        return Some(polygon_shape(v));
    }
    if e.err <= 0.04 * diag {
        return Some(ellipse_shape(e));
    }
    None
}

fn closed(v: Vec<V>) -> Vec<V> {
    let mut v = v;
    if let Some(&f) = v.first() {
        v.push(f);
    }
    v
}

fn ellipse_shape(e: EllipseFit) -> Shape {
    let mut theta = snap_axis(e.theta, PI / 2.0);
    let (mut a, mut b) = (e.a, e.b);
    let circle = a.max(b) / a.min(b) < 1.2;
    if circle {
        a = (a + b) / 2.0;
        b = a;
        theta = 0.0;
    }
    let n = 72;
    let path = closed(
        (0..n)
            .map(|i| {
                let t = TAU * i as f32 / n as f32;
                let r = rotate([a * t.cos(), b * t.sin()], theta);
                [e.c[0] + r[0], e.c[1] + r[1]]
            })
            .collect(),
    );
    Shape {
        kind: if circle {
            ShapeKind::Circle
        } else {
            ShapeKind::Ellipse
        },
        path,
        anchor: e.c,
    }
}

fn polygon_shape(v: Vec<V>) -> Shape {
    let c = centroid(&v);
    let n = v.len();
    if n == 4 {
        let right = (0..4).all(|i| {
            let (d1, d2) = (sub(v[i], v[(i + 3) % 4]), sub(v[(i + 1) % 4], v[i]));
            let cos = (d1[0] * d2[0] + d1[1] * d2[1]) / (len(d1) * len(d2)).max(1e-6);
            cos.abs() < 20f32.to_radians().sin()
        });
        if right {
            // The frame of the longest side, straightened near an axis; the corners' extents in it.
            let i = (0..4)
                .max_by(|&i, &j| dist(v[i], v[(i + 1) % 4]).total_cmp(&dist(v[j], v[(j + 1) % 4])))
                .unwrap_or(0);
            let d = sub(v[(i + 1) % 4], v[i]);
            let theta = snap_axis(d[1].atan2(d[0]), PI / 2.0);
            let (mut u0, mut u1, mut w0, mut w1) = (f32::MAX, f32::MIN, f32::MAX, f32::MIN);
            for q in &v {
                let r = rotate(sub(*q, c), -theta);
                u0 = u0.min(r[0]);
                u1 = u1.max(r[0]);
                w0 = w0.min(r[1]);
                w1 = w1.max(r[1]);
            }
            let (mut hw, mut hh) = ((u1 - u0) / 2.0, (w1 - w0) / 2.0);
            let mid = rotate([(u0 + u1) / 2.0, (w0 + w1) / 2.0], theta);
            let cc = [c[0] + mid[0], c[1] + mid[1]];
            let square = hw.max(hh) / hw.min(hh).max(1e-3) < 1.15;
            if square {
                hw = (hw + hh) / 2.0;
                hh = hw;
            }
            let path = closed(
                [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]
                    .iter()
                    .map(|q| {
                        let r = rotate(*q, theta);
                        [cc[0] + r[0], cc[1] + r[1]]
                    })
                    .collect(),
            );
            return Shape {
                kind: if square {
                    ShapeKind::Square
                } else {
                    ShapeKind::Rectangle
                },
                path,
                anchor: cc,
            };
        }
    }
    if n >= 5 {
        // Nearly regular: made regular.
        let radii: Vec<f32> = v.iter().map(|q| dist(*q, c)).collect();
        let sides: Vec<f32> = (0..n).map(|i| dist(v[i], v[(i + 1) % n])).collect();
        let cv = |x: &[f32]| {
            let m = x.iter().sum::<f32>() / x.len() as f32;
            (x.iter().map(|y| (y - m).powi(2)).sum::<f32>() / x.len() as f32).sqrt() / m.max(1e-6)
        };
        if cv(&radii) < 0.15 && cv(&sides) < 0.25 {
            let r = radii.iter().sum::<f32>() / n as f32;
            let start = sub(v[0], c);
            let a0 = start[1].atan2(start[0]);
            // The same turning direction as drawn.
            let d1 = sub(v[1], c);
            let dir = if start[0] * d1[1] - start[1] * d1[0] >= 0.0 {
                1.0
            } else {
                -1.0
            };
            let path = closed(
                (0..n)
                    .map(|i| {
                        let t = a0 + dir * TAU * i as f32 / n as f32;
                        [c[0] + r * t.cos(), c[1] + r * t.sin()]
                    })
                    .collect(),
            );
            return Shape {
                kind: ShapeKind::Polygon,
                path,
                anchor: c,
            };
        }
    }
    Shape {
        kind: if n == 3 {
            ShapeKind::Triangle
        } else {
            ShapeKind::Polygon
        },
        path: closed(v),
        anchor: c,
    }
}

/// A shape the pen is holding: later pen positions turn and scale it about its anchor.
#[derive(Clone, Debug)]
pub struct Held {
    shape: Shape,
    hold: V,
    template: Point,
    /// The shape as adjusted now.
    path: Vec<V>,
}

impl Held {
    /// `hold`: where the pen rested; `template`: pressure, tilt and time for every point.
    pub fn new(shape: Shape, hold: [f32; 2], template: Point) -> Held {
        let path = shape.path.clone();
        Held {
            shape,
            hold,
            template,
            path,
        }
    }

    pub fn kind(&self) -> ShapeKind {
        self.shape.kind
    }

    pub fn shape(&self) -> &Shape {
        &self.shape
    }

    /// The pen is at (x, y): the shape turned and scaled about its anchor so that the hold point
    /// follows the pen.
    pub fn adjust(&mut self, x: f32, y: f32) {
        if !(x.is_finite() && y.is_finite()) {
            return;
        }
        let o = self.shape.anchor;
        let v0 = sub(self.hold, o);
        let v1 = sub([x, y], o);
        let (l0, l1) = (len(v0), len(v1));
        if l0 < 1.0 || l1 < 1e-3 {
            return;
        }
        let s = (l1 / l0).clamp(0.05, 20.0);
        let a = v1[1].atan2(v1[0]) - v0[1].atan2(v0[0]);
        self.path = self
            .shape
            .path
            .iter()
            .map(|q| {
                let r = rotate(sub(*q, o), a);
                [o[0] + r[0] * s, o[1] + r[1] * s]
            })
            .collect();
    }

    /// The shape as stroke points: its edges filled in every few px (so the curve fit keeps them
    /// straight), each with the template's pressure, tilt and time.
    pub fn points(&self) -> Vec<Point> {
        let mut out: Vec<Point> = Vec::new();
        let at = |q: V| Point {
            x: q[0],
            y: q[1],
            ..self.template
        };
        for (i, w) in self.path.windows(2).enumerate() {
            if i == 0 {
                out.push(at(w[0]));
            }
            let n = (dist(w[0], w[1]) / EDGE_STEP).ceil().max(1.0) as usize;
            for k in 1..=n {
                let f = k as f32 / n as f32;
                out.push(at([
                    w[0][0] + (w[1][0] - w[0][0]) * f,
                    w[0][1] + (w[1][1] - w[0][1]) * f,
                ]));
            }
        }
        if out.is_empty() {
            out.extend(self.path.first().map(|q| at(*q)));
        }
        out.truncate(crate::blob::MAX_POINTS);
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A small deterministic noise source.
    struct Lcg(u32);
    impl Lcg {
        fn next(&mut self) -> f32 {
            self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
            (self.0 >> 8) as f32 / (1u32 << 24) as f32 - 0.5
        }
    }

    /// Points along a polyline every `step` px with `noise` px of jitter.
    fn trace(path: &[V], step: f32, noise: f32, seed: u32) -> Vec<Point> {
        let mut rng = Lcg(seed);
        let mut out = Vec::new();
        for w in path.windows(2) {
            let n = (dist(w[0], w[1]) / step).ceil().max(1.0) as usize;
            for k in 0..n {
                let f = k as f32 / n as f32;
                out.push(Point::new(
                    w[0][0] + (w[1][0] - w[0][0]) * f + rng.next() * noise,
                    w[0][1] + (w[1][1] - w[0][1]) * f + rng.next() * noise,
                    0.5,
                ));
            }
        }
        let l = path.last().unwrap();
        out.push(Point::new(l[0], l[1], 0.5));
        out
    }

    fn ellipse_path(c: V, a: f32, b: f32, rot: f32, turns: f32) -> Vec<V> {
        let n = (64.0 * turns) as usize;
        (0..=n)
            .map(|i| {
                let t = TAU * turns * i as f32 / n as f32;
                let r = rotate([a * t.cos(), b * t.sin()], rot);
                [c[0] + r[0], c[1] + r[1]]
            })
            .collect()
    }

    fn kind(p: &[Point]) -> Option<ShapeKind> {
        recognize(p).map(|s| s.kind)
    }

    #[test]
    fn lines() {
        let s = recognize(&trace(&[[10.0, 10.0], [210.0, 60.0]], 3.0, 2.0, 1)).unwrap();
        assert_eq!(s.kind, ShapeKind::Line);
        assert_eq!(s.path.len(), 2);
        // A nearly flat line is straightened.
        let s = recognize(&trace(&[[0.0, 100.0], [300.0, 108.0]], 3.0, 2.0, 2)).unwrap();
        assert_eq!(s.kind, ShapeKind::Line);
        assert!((s.path[1][1] - s.path[0][1]).abs() < 1e-3);
    }

    #[test]
    fn rectangles_and_squares() {
        let r = [
            [0.0, 0.0],
            [200.0, 0.0],
            [200.0, 100.0],
            [0.0, 100.0],
            [0.0, 2.0],
        ];
        let s = recognize(&trace(&r, 3.0, 2.5, 3)).unwrap();
        assert_eq!(s.kind, ShapeKind::Rectangle);
        assert_eq!(s.path.len(), 5);
        assert!((s.path[0][1] - s.path[1][1]).abs() < 1e-3, "straightened");
        let sq: Vec<V> = [
            [0.0, 0.0],
            [100.0, 0.0],
            [100.0, 100.0],
            [0.0, 100.0],
            [0.0, 3.0],
        ]
        .iter()
        .map(|p| {
            let r = rotate(*p, 0.5);
            [r[0] + 300.0, r[1] + 300.0]
        })
        .collect();
        let s = recognize(&trace(&sq, 3.0, 2.0, 4)).unwrap();
        assert_eq!(s.kind, ShapeKind::Square);
        let side = dist(s.path[0], s.path[1]);
        assert!((side - 100.0).abs() < 8.0, "{side}");
    }

    #[test]
    fn ellipses_and_circles() {
        let c = trace(
            &ellipse_path([100.0, 100.0], 60.0, 60.0, 0.0, 1.0),
            3.0,
            2.0,
            5,
        );
        let s = recognize(&c).unwrap();
        assert_eq!(s.kind, ShapeKind::Circle);
        assert!(dist(s.anchor, [100.0, 100.0]) < 4.0);
        let e = trace(
            &ellipse_path([0.0, 0.0], 120.0, 50.0, 0.6, 1.05),
            3.0,
            2.0,
            6,
        );
        assert_eq!(kind(&e), Some(ShapeKind::Ellipse));
    }

    #[test]
    fn triangles_and_polygons() {
        let t = [[0.0, 100.0], [60.0, 0.0], [120.0, 100.0], [2.0, 100.0]];
        assert_eq!(kind(&trace(&t, 3.0, 2.0, 7)), Some(ShapeKind::Triangle));
        let mut pent: Vec<V> = (0..5)
            .map(|i| {
                let a = TAU * i as f32 / 5.0 - PI / 2.0;
                [200.0 + 80.0 * a.cos(), 200.0 + 80.0 * a.sin()]
            })
            .collect();
        pent.push(pent[0]);
        let s = recognize(&trace(&pent, 3.0, 2.0, 8)).unwrap();
        assert_eq!(s.kind, ShapeKind::Polygon);
        assert_eq!(s.path.len(), 6);
    }

    #[test]
    fn arrows() {
        // Shaft, then one wing, back to the tip, the other wing.
        let a = [
            [0.0, 0.0],
            [200.0, 0.0],
            [175.0, -15.0],
            [200.0, 0.0],
            [175.0, 15.0],
        ];
        let s = recognize(&trace(&a, 3.0, 1.5, 9)).unwrap();
        assert_eq!(s.kind, ShapeKind::Arrow);
        assert!(dist(s.path[1], [200.0, 0.0]) < 5.0);
        // One wing is enough.
        let a = [[0.0, 0.0], [0.0, 150.0], [-14.0, 128.0]];
        assert_eq!(kind(&trace(&a, 3.0, 1.0, 10)), Some(ShapeKind::Arrow));
    }

    #[test]
    fn scribbles_stay_as_drawn() {
        let mut rng = Lcg(11);
        let scribble: Vec<V> = (0..40)
            .map(|_| [100.0 + rng.next() * 200.0, 100.0 + rng.next() * 200.0])
            .collect();
        assert_eq!(kind(&trace(&scribble, 3.0, 1.0, 12)), None);
        // An S curve and a half circle are not shapes.
        let s: Vec<V> = (0..=60)
            .map(|i| {
                let t = i as f32 / 60.0;
                [t * 300.0, 60.0 * (t * TAU).sin()]
            })
            .collect();
        assert_eq!(kind(&trace(&s, 3.0, 0.5, 13)), None);
        let arc = trace(
            &ellipse_path([0.0, 0.0], 80.0, 80.0, 0.0, 0.5),
            3.0,
            0.5,
            14,
        );
        assert_eq!(kind(&arc), None);
        // Too small.
        assert_eq!(kind(&trace(&[[0.0, 0.0], [6.0, 3.0]], 1.0, 0.0, 15)), None);
        // Handwriting-like loops.
        let w: Vec<V> = (0..=200)
            .map(|i| {
                let t = i as f32 / 200.0 * 4.0 * TAU;
                [t * 8.0 + 15.0 * t.cos(), 30.0 * t.sin()]
            })
            .collect();
        assert_eq!(kind(&trace(&w, 3.0, 0.5, 16)), None);
    }

    #[test]
    fn held_shapes_follow_the_pen() {
        let s = recognize(&trace(&[[0.0, 0.0], [100.0, 0.0]], 3.0, 0.0, 17)).unwrap();
        let mut h = Held::new(s, [100.0, 0.0], Point::new(0.0, 0.0, 0.7));
        h.adjust(0.0, 200.0);
        let p = h.points();
        let end = p.last().unwrap();
        assert!(dist([end.x, end.y], [0.0, 200.0]) < 1e-2);
        assert!(p.iter().all(|q| q.pressure == 0.7));
        // Edges are filled in.
        assert!(p.len() >= 50);
    }
}
