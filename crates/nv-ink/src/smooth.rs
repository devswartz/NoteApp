//! Input smoothing: a one-euro filter (Casiez, Roussel, Vogel 2012) on the pen's position, and
//! the builder that turns pen samples into a stroke. The filter smooths jitter when the pen
//! moves slowly and gets out of the way when it moves fast, so the line stays close to the tip.
//! What the builder keeps is what's stored; the curve fit (`geom.rs`, centripetal Catmull-Rom)
//! happens when drawing.
//!
//! [`Smoothing`] is the user's setting (Off / Light / Medium / Strong). Light is the web's
//! capture smoothing exactly. Medium and Strong filter harder while drawing, draw the live tip at
//! the pen's raw position (so the stronger filter shows no lag), end the stroke where the pen
//! lifted, and fit the finished stroke ([`fit`]: a pinned binomial smoothing of the positions,
//! then a pressure-aware simplification), so a stroke never gains points and keeps its pressure.
//! The builder also holds a recognised shape (`shape.rs`) while the pen rests: draw and hold.

use crate::blob::{flags, Point, Stroke};

/// Points closer than this (page px) to the last kept one are dropped (the blob stores 1/8 px).
pub const MIN_STEP: f32 = 0.5;

/// One-euro filter settings. Cutoffs are in Hz, beta per (page px / s).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct OneEuroConfig {
    pub min_cutoff: f32,
    pub beta: f32,
    pub d_cutoff: f32,
}

impl Default for OneEuroConfig {
    /// Tuned for a pen at 120-240 Hz: light smoothing when slow, almost none when fast.
    /// Feel is judged on the device (PLAN_INK quality bar); these are the knobs.
    fn default() -> Self {
        OneEuroConfig {
            min_cutoff: 4.0,
            beta: 0.04,
            d_cutoff: 1.0,
        }
    }
}

fn alpha(cutoff: f32, dt: f32) -> f32 {
    let tau = 1.0 / (core::f32::consts::TAU * cutoff);
    1.0 / (1.0 + tau / dt)
}

/// How much a stroke is smoothed (the user's setting; Medium by default on the native apps).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum Smoothing {
    Off,
    /// The web's capture smoothing, unchanged.
    Light,
    #[default]
    Medium,
    Strong,
}

impl Smoothing {
    /// 0 off, 1 light, 2 medium, 3 strong (anything higher is strong).
    pub fn from_code(code: u8) -> Smoothing {
        match code {
            0 => Smoothing::Off,
            1 => Smoothing::Light,
            2 => Smoothing::Medium,
            _ => Smoothing::Strong,
        }
    }

    pub fn code(self) -> u8 {
        self as u8
    }

    /// The live filter (`None`: the pen's samples as they are).
    pub fn one_euro(self) -> Option<OneEuroConfig> {
        match self {
            Smoothing::Off => None,
            Smoothing::Light => Some(OneEuroConfig::default()),
            Smoothing::Medium => Some(OneEuroConfig {
                min_cutoff: 2.0,
                beta: 0.03,
                d_cutoff: 1.0,
            }),
            Smoothing::Strong => Some(OneEuroConfig {
                min_cutoff: 1.2,
                beta: 0.02,
                d_cutoff: 1.0,
            }),
        }
    }

    /// The finished stroke's fit: binomial passes and the simplification tolerance (page px).
    fn fit(self) -> Option<(usize, f32)> {
        match self {
            Smoothing::Off | Smoothing::Light => None,
            Smoothing::Medium => Some((2, 0.2)),
            Smoothing::Strong => Some((4, 0.35)),
        }
    }

    /// The live tip follows the raw pen and the stroke ends where the pen lifted.
    fn raw_tip(self) -> bool {
        matches!(self, Smoothing::Medium | Smoothing::Strong)
    }
}

/// Pressure differences above this are kept by the simplification.
const PRESSURE_TOLERANCE: f32 = 0.04;

/// Fit a finished stroke: `passes` of a [1 2 1] smoothing of the positions (ends pinned, pressure,
/// tilt and time untouched), then a Douglas-Peucker simplification at `tol` page px that also
/// keeps points where the pressure departs from its straight-line value. Never adds points.
pub fn fit(points: &[Point], passes: usize, tol: f32) -> Vec<Point> {
    if points.len() < 3 {
        return points.to_vec();
    }
    let mut pts = points.to_vec();
    for _ in 0..passes {
        let prev = pts.clone();
        for i in 1..pts.len() - 1 {
            pts[i].x = (prev[i - 1].x + 2.0 * prev[i].x + prev[i + 1].x) / 4.0;
            pts[i].y = (prev[i - 1].y + 2.0 * prev[i].y + prev[i + 1].y) / 4.0;
        }
    }
    if tol <= 0.0 {
        return pts;
    }
    let mut keep = vec![false; pts.len()];
    keep[0] = true;
    *keep.last_mut().unwrap() = true;
    let mut stack = vec![(0usize, pts.len() - 1)];
    while let Some((a, b)) = stack.pop() {
        if b <= a + 1 {
            continue;
        }
        let (pa, pb) = (pts[a], pts[b]);
        let (dx, dy) = (pb.x - pa.x, pb.y - pa.y);
        let l2 = dx * dx + dy * dy;
        let mut worst = (0.0f32, 0usize);
        for (i, p) in pts.iter().enumerate().take(b).skip(a + 1) {
            let t = if l2 < 1e-9 {
                0.0
            } else {
                (((p.x - pa.x) * dx + (p.y - pa.y) * dy) / l2).clamp(0.0, 1.0)
            };
            let d = ((p.x - pa.x - t * dx).powi(2) + (p.y - pa.y - t * dy).powi(2)).sqrt();
            let f = (i - a) as f32 / (b - a) as f32;
            let dp = (p.pressure - (pa.pressure + (pb.pressure - pa.pressure) * f)).abs();
            let err = (d / tol).max(dp / PRESSURE_TOLERANCE);
            if err > worst.0 {
                worst = (err, i);
            }
        }
        if worst.0 > 1.0 {
            keep[worst.1] = true;
            stack.push((a, worst.1));
            stack.push((worst.1, b));
        }
    }
    pts.into_iter()
        .zip(keep)
        .filter_map(|(p, k)| k.then_some(p))
        .collect()
}

/// A one-euro filter for one value.
#[derive(Clone, Debug)]
pub struct OneEuro {
    cfg: OneEuroConfig,
    x: Option<f32>,
    dx: f32,
}

impl OneEuro {
    pub fn new(cfg: OneEuroConfig) -> Self {
        OneEuro {
            cfg,
            x: None,
            dx: 0.0,
        }
    }
    /// The filtered value of `v`, `dt` seconds after the previous one.
    pub fn filter(&mut self, v: f32, dt: f32) -> f32 {
        let Some(prev) = self.x else {
            self.x = Some(v);
            return v;
        };
        let dt = if dt.is_finite() && dt > 0.0 {
            dt
        } else {
            1.0 / 240.0
        };
        let d = (v - prev) / dt;
        self.dx += alpha(self.cfg.d_cutoff, dt) * (d - self.dx);
        let cutoff = self.cfg.min_cutoff + self.cfg.beta * self.dx.abs();
        let x = prev + alpha(cutoff, dt) * (v - prev);
        self.x = Some(x);
        x
    }
}

/// Builds a stroke from pen samples as they arrive.
#[derive(Clone, Debug)]
pub struct StrokeBuilder {
    pub stroke: Stroke,
    fx: OneEuro,
    fy: OneEuro,
    start: Option<f64>,
    last_t: f64,
    /// The newest filtered sample when it was too close to keep: it ends the stroke if nothing follows.
    pending: Option<Point>,
    smoothing: Smoothing,
    /// The newest sample as the pen gave it (time and tilt as kept points have them).
    raw: Option<Point>,
    /// A recognised shape the pen is holding (draw and hold).
    shape: Option<crate::shape::Held>,
}

impl StrokeBuilder {
    /// A new stroke. `flags` says whether the device gives pressure and tilt.
    pub fn new(
        tool: u8,
        color: [u8; 4],
        width: f32,
        z: String,
        flags: u8,
        created: u64,
        cfg: OneEuroConfig,
    ) -> Self {
        let mut b = Self::with_smoothing(tool, color, width, z, flags, created, Smoothing::Light);
        b.fx = OneEuro::new(cfg);
        b.fy = OneEuro::new(cfg);
        b
    }

    /// A new stroke smoothed at `level`.
    pub fn with_smoothing(
        tool: u8,
        color: [u8; 4],
        width: f32,
        z: String,
        flags: u8,
        created: u64,
        level: Smoothing,
    ) -> Self {
        let cfg = level.one_euro().unwrap_or(OneEuroConfig {
            min_cutoff: 1.0e6,
            beta: 0.0,
            d_cutoff: 1.0,
        });
        StrokeBuilder {
            stroke: Stroke {
                tool,
                color,
                width,
                z,
                flags,
                created,
                points: Vec::new(),
            },
            fx: OneEuro::new(cfg),
            fy: OneEuro::new(cfg),
            start: None,
            last_t: 0.0,
            pending: None,
            smoothing: level,
            raw: None,
            shape: None,
        }
    }

    pub fn smoothing(&self) -> Smoothing {
        self.smoothing
    }

    /// A pen sample: page px, pressure 0..=1, tilt in radians, time in ms (any clock that only runs forwards).
    pub fn push(&mut self, x: f32, y: f32, pressure: f32, altitude: f32, azimuth: f32, t_ms: f64) {
        if !x.is_finite()
            || !y.is_finite()
            || self.stroke.points.len() >= crate::blob::MAX_POINTS - 1
        {
            return;
        }
        if let Some(h) = self.shape.as_mut() {
            h.adjust(x, y);
            return;
        }
        let t_ms = if t_ms.is_finite() { t_ms } else { self.last_t };
        let start = *self.start.get_or_insert(t_ms);
        let dt = ((t_ms - self.last_t).max(0.0) / 1000.0) as f32;
        let first = self.stroke.points.is_empty() && self.pending.is_none();
        self.last_t = self.last_t.max(t_ms);
        let (fx, fy) = if self.smoothing == Smoothing::Off {
            (x, y)
        } else {
            (self.fx.filter(x, dt), self.fy.filter(y, dt))
        };
        let pressure = if self.stroke.flags & flags::PRESSURE != 0 {
            pressure
        } else {
            0.5
        };
        let t = (self.last_t - start).clamp(0.0, u32::MAX as f64) as u32;
        self.raw = Some(Point {
            x,
            y,
            pressure,
            altitude,
            azimuth,
            t,
        });
        let p = Point {
            x: fx,
            y: fy,
            pressure,
            altitude,
            azimuth,
            t,
        };
        if first {
            self.stroke.points.push(p);
            return;
        }
        let last = *self.stroke.points.last().unwrap_or(&p);
        let far = ((p.x - last.x).powi(2) + (p.y - last.y).powi(2)).sqrt() >= MIN_STEP;
        if far || (p.pressure - last.pressure).abs() > 0.1 {
            self.stroke.points.push(p);
            self.pending = None;
        } else {
            self.pending = Some(p);
        }
    }

    /// The stroke so far plus `predicted` points (x, y, pressure), unfiltered, for drawing ahead of the pen.
    pub fn preview(&self, predicted: &[[f32; 3]]) -> Vec<Point> {
        if let Some(h) = &self.shape {
            return h.points();
        }
        let mut pts = self.stroke.points.clone();
        pts.extend(self.pending);
        if self.smoothing.raw_tip() {
            pts.extend(self.raw);
        }
        let t = pts.last().map_or(0, |p| p.t);
        pts.extend(
            predicted
                .iter()
                .filter(|p| p[0].is_finite() && p[1].is_finite())
                .map(|p| Point {
                    t,
                    ..Point::new(p[0], p[1], p[2])
                }),
        );
        pts
    }

    /// The finished stroke (the last sample included even when it was close).
    pub fn finish(mut self) -> Stroke {
        if let Some(h) = self.shape.take() {
            self.stroke.points = h.points();
            return self.stroke;
        }
        if let Some(p) = self.pending.take() {
            self.stroke.points.push(p);
        }
        if self.smoothing.raw_tip() {
            let n = self.stroke.points.len();
            if let (Some(r), true) = (self.raw, n > 1) {
                // The filter trails the pen: the stroke ends where the pen lifted.
                self.stroke.points[n - 1] = r;
            }
        }
        if let Some((passes, tol)) = self.smoothing.fit() {
            self.stroke.points = fit(&self.stroke.points, passes, tol);
        }
        self.stroke
    }

    /// The points so far, as `finish` would keep them (shape recognition reads these).
    pub fn points_so_far(&self) -> Vec<Point> {
        let mut pts = self.stroke.points.clone();
        pts.extend(self.pending);
        if let Some(r) = self.raw {
            if pts.len() > 1 {
                *pts.last_mut().unwrap() = r;
            }
        }
        pts
    }

    /// Draw and hold: recognise the stroke so far as a clean shape. On a match the stroke becomes
    /// the shape (later samples turn and scale it about its anchor, the pen at the hold point
    /// staying on the shape) and its kind is returned; otherwise nothing changes.
    pub fn snap_shape(&mut self) -> Option<crate::shape::ShapeKind> {
        if self.shape.is_some() {
            return self.shape.as_ref().map(|h| h.kind());
        }
        let pts = self.points_so_far();
        let shape = crate::shape::recognize(&pts)?;
        let kind = shape.kind;
        let pressure = if pts.is_empty() {
            0.5
        } else {
            pts.iter().map(|p| p.pressure).sum::<f32>() / pts.len() as f32
        };
        let hold = self
            .raw
            .or(pts.last().copied())
            .unwrap_or(Point::new(0.0, 0.0, 0.5));
        let template = pts.last().copied().unwrap_or(hold);
        self.shape = Some(crate::shape::Held::new(
            shape,
            [hold.x, hold.y],
            Point {
                pressure,
                ..template
            },
        ));
        Some(kind)
    }

    /// The shape the pen holds, if any.
    pub fn held_shape(&self) -> Option<crate::shape::ShapeKind> {
        self.shape.as_ref().map(|h| h.kind())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn steady_input_passes_through() {
        let mut f = OneEuro::new(OneEuroConfig::default());
        for _ in 0..100 {
            f.filter(5.0, 1.0 / 240.0);
        }
        assert!((f.filter(5.0, 1.0 / 240.0) - 5.0).abs() < 1e-4);
    }

    #[test]
    fn jitter_is_damped_when_slow() {
        let mut f = OneEuro::new(OneEuroConfig::default());
        let mut max: f32 = 0.0;
        for i in 0..240 {
            let v = if i % 2 == 0 { 0.5 } else { -0.5 };
            max = max.max(f.filter(v, 1.0 / 240.0).abs());
        }
        assert!(max <= 0.5);
        let late = f.filter(0.5, 1.0 / 240.0).abs();
        assert!(late < 0.25, "{late}");
    }

    #[test]
    fn fast_moves_lag_little() {
        let mut f = OneEuro::new(OneEuroConfig::default());
        let mut y = 0.0;
        for i in 0..120 {
            y = f.filter(i as f32 * 10.0, 1.0 / 240.0); // 2400 px/s
        }
        assert!(1190.0 - y < 25.0, "lag {}", 1190.0 - y);
    }

    #[test]
    fn builder_thins_and_keeps_the_end() {
        let mut b = StrokeBuilder::new(
            0,
            [0, 0, 0, 255],
            2.0,
            "a".into(),
            flags::PRESSURE,
            0,
            OneEuroConfig::default(),
        );
        for i in 0..50 {
            b.push(i as f32 * 0.05, 0.0, 0.5, 1.0, 0.0, i as f64 * 4.0);
        }
        let n = b.stroke.points.len();
        let s = b.finish();
        assert!(n < 10);
        assert_eq!(s.points.len(), n + 1);
        assert_eq!(s.points.last().unwrap().t, 196);
    }

    #[test]
    fn mouse_pressure_is_even() {
        let mut b = StrokeBuilder::new(0, [0; 4], 2.0, "a".into(), 0, 0, OneEuroConfig::default());
        b.push(0.0, 0.0, 0.0, 1.0, 0.0, 0.0);
        b.push(10.0, 0.0, 1.0, 1.0, 0.0, 10.0);
        assert!(b.finish().points.iter().all(|p| p.pressure == 0.5));
    }

    /// A wobbly, pressure-ramped line sampled at 240 Hz: x 0..400, y noise, pressure 0.2..0.9.
    fn wobbly(level: Smoothing) -> (StrokeBuilder, usize) {
        let mut b = StrokeBuilder::with_smoothing(
            0,
            [0, 0, 0, 255],
            2.0,
            "a".into(),
            flags::PRESSURE,
            0,
            level,
        );
        let n = 400;
        let mut seed = 7u32;
        for i in 0..n {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            let noise = ((seed >> 8) as f32 / (1u32 << 24) as f32 - 0.5) * 3.0;
            let f = i as f32 / (n - 1) as f32;
            b.push(
                f * 400.0,
                100.0 + noise,
                0.2 + 0.7 * f,
                1.0,
                0.0,
                i as f64 * 1000.0 / 240.0,
            );
        }
        (b, n)
    }

    fn roughness(p: &[Point]) -> f32 {
        // Sum of turning: a smoother line turns less.
        p.windows(3)
            .map(|w| {
                let (a, b) = (
                    (w[1].x - w[0].x, w[1].y - w[0].y),
                    (w[2].x - w[1].x, w[2].y - w[1].y),
                );
                (a.0 * b.1 - a.1 * b.0).atan2(a.0 * b.0 + a.1 * b.1).abs()
            })
            .sum()
    }

    #[test]
    fn levels_smooth_more_without_adding_points_and_keep_pressure() {
        let mut last_rough = f32::MAX;
        for level in [
            Smoothing::Off,
            Smoothing::Light,
            Smoothing::Medium,
            Smoothing::Strong,
        ] {
            let (b, n) = wobbly(level);
            let s = b.finish();
            assert!(
                s.points.len() <= n,
                "{level:?}: {} points from {n}",
                s.points.len()
            );
            assert!(s.points.len() >= 2);
            // Pressure is kept: it still ramps from light to hard.
            let (first, last) = (s.points[0], *s.points.last().unwrap());
            assert!(
                (first.pressure - 0.2).abs() < 0.02,
                "{level:?} {}",
                first.pressure
            );
            assert!(
                (last.pressure - 0.9).abs() < 0.02,
                "{level:?} {}",
                last.pressure
            );
            assert!(s
                .points
                .windows(2)
                .all(|w| w[1].pressure >= w[0].pressure - 0.01));
            // Each level is smoother than the one before.
            let r = roughness(&s.points);
            assert!(r <= last_rough, "{level:?}: {r} > {last_rough}");
            last_rough = r;
            // The stroke still runs the whole way.
            assert!(
                first.x < 1.0 && last.x > 390.0,
                "{level:?} {} {}",
                first.x,
                last.x
            );
        }
    }

    #[test]
    fn medium_ends_where_the_pen_lifted_and_previews_the_raw_tip() {
        let (mut b, _) = wobbly(Smoothing::Medium);
        b.push(450.0, 100.0, 0.9, 1.0, 0.0, 2000.0);
        let tip = *b.preview(&[]).last().unwrap();
        assert_eq!((tip.x, tip.y), (450.0, 100.0));
        let s = b.finish();
        let end = s.points.last().unwrap();
        assert_eq!((end.x, end.y), (450.0, 100.0));
    }

    #[test]
    fn fit_keeps_corners_of_pressure_and_never_grows() {
        let pts: Vec<Point> = (0..100)
            .map(|i| Point::new(i as f32, 0.0, if i < 50 { 0.2 } else { 0.9 }))
            .collect();
        let out = fit(&pts, 3, 0.3);
        assert!(out.len() < pts.len());
        assert!(out.iter().any(|p| (p.pressure - 0.2).abs() < 1e-6));
        assert!(out.iter().any(|p| (p.pressure - 0.9).abs() < 1e-6));
        assert_eq!(fit(&pts[..2], 3, 0.3).len(), 2);
    }

    #[test]
    fn hold_snaps_to_a_shape_and_follows_the_pen() {
        let mut b = StrokeBuilder::with_smoothing(
            0,
            [0; 4],
            2.0,
            "a".into(),
            flags::PRESSURE,
            0,
            Smoothing::Medium,
        );
        for i in 0..=100 {
            b.push(
                i as f32 * 2.0,
                50.0 + (i % 3) as f32 * 0.5,
                0.6,
                1.0,
                0.0,
                i as f64 * 4.0,
            );
        }
        assert_eq!(b.snap_shape(), Some(crate::shape::ShapeKind::Line));
        b.push(200.0, 250.0, 0.6, 1.0, 0.0, 900.0);
        let s = b.finish();
        let end = s.points.last().unwrap();
        assert!(
            (end.x - 200.0).abs() < 1.0 && (end.y - 250.0).abs() < 1.0,
            "{} {}",
            end.x,
            end.y
        );
        assert!(s.points.iter().all(|p| (p.pressure - 0.6).abs() < 1e-3));
        // A scribble stays as drawn.
        let mut b =
            StrokeBuilder::with_smoothing(0, [0; 4], 2.0, "a".into(), 0, 0, Smoothing::Medium);
        for i in 0..200 {
            let t = i as f32 * 0.3;
            b.push(
                t * 10.0 + 20.0 * t.cos(),
                30.0 * (t * 1.7).sin(),
                0.5,
                1.0,
                0.0,
                i as f64 * 4.0,
            );
        }
        assert_eq!(b.snap_shape(), None);
        assert!(b.held_shape().is_none());
    }
}
