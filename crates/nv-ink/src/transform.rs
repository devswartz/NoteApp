//! Moving, resizing, rotating and restyling strokes (PLAN_INK I5: lasso and selection).
//!
//! A transform makes a **new** stroke from an old one (strokes are immutable): the points go
//! through an affine map, the width scales with the map's area change when asked, and the pen's
//! azimuth turns with the map's rotation so tilt shading keeps its direction. Nothing else
//! (tool, colour, z, flags, created, times, pressure) changes.

use crate::blob::{Point, Stroke, MAX_COORD};
use core::f32::consts::TAU;

/// The thinnest and widest a scaled stroke may get (page px): the blob stores widths in 1/16 px
/// up to 65535/16.
pub const MIN_WIDTH: f32 = 1.0 / 16.0;
pub const MAX_WIDTH: f32 = 4095.0;

/// An affine map of the page plane: `x' = a*x + c*y + e`, `y' = b*x + d*y + f` (the order of
/// CGAffineTransform, Canvas2D `setTransform` and SVG `matrix()`).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Affine {
    pub a: f32,
    pub b: f32,
    pub c: f32,
    pub d: f32,
    pub e: f32,
    pub f: f32,
}

impl Affine {
    pub const IDENTITY: Affine = Affine {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        e: 0.0,
        f: 0.0,
    };

    pub fn translate(dx: f32, dy: f32) -> Affine {
        Affine {
            e: dx,
            f: dy,
            ..Affine::IDENTITY
        }
    }

    /// Scale by (`sx`, `sy`) about the point (`cx`, `cy`), which stays put.
    pub fn scale_about(sx: f32, sy: f32, cx: f32, cy: f32) -> Affine {
        Affine {
            a: sx,
            b: 0.0,
            c: 0.0,
            d: sy,
            e: cx - sx * cx,
            f: cy - sy * cy,
        }
    }

    /// Rotate by `radians` (clockwise on screen, where y points down) about (`cx`, `cy`).
    pub fn rotate_about(radians: f32, cx: f32, cy: f32) -> Affine {
        let (s, c) = radians.sin_cos();
        Affine {
            a: c,
            b: s,
            c: -s,
            d: c,
            e: cx - c * cx + s * cy,
            f: cy - s * cx - c * cy,
        }
    }

    /// `self` after `first`: applying the result is applying `first`, then `self`.
    pub fn after(&self, first: &Affine) -> Affine {
        Affine {
            a: self.a * first.a + self.c * first.b,
            b: self.b * first.a + self.d * first.b,
            c: self.a * first.c + self.c * first.d,
            d: self.b * first.c + self.d * first.d,
            e: self.a * first.e + self.c * first.f + self.e,
            f: self.b * first.e + self.d * first.f + self.f,
        }
    }

    pub fn apply(&self, x: f32, y: f32) -> (f32, f32) {
        (
            self.a * x + self.c * y + self.e,
            self.b * x + self.d * y + self.f,
        )
    }

    pub fn det(&self) -> f32 {
        self.a * self.d - self.b * self.c
    }

    /// The factor lengths change by on average (the square root of the area change).
    pub fn mean_scale(&self) -> f32 {
        self.det().abs().sqrt()
    }

    /// The angle the x axis turns through (radians).
    pub fn rotation(&self) -> f32 {
        self.b.atan2(self.a)
    }

    /// Every number finite and the map not flat (it can be undone).
    pub fn is_valid(&self) -> bool {
        [self.a, self.b, self.c, self.d, self.e, self.f]
            .iter()
            .all(|v| v.is_finite())
            && self.det().abs() > 1e-6
    }

    /// From six numbers in `a b c d e f` order (the flat form the app API uses).
    pub fn from_slice(m: &[f32]) -> Option<Affine> {
        let [a, b, c, d, e, f] = <[f32; 6]>::try_from(m).ok()?;
        Some(Affine { a, b, c, d, e, f })
    }
}

/// The stroke with every point mapped through `m`; with `scale_width` its width scales by
/// [`Affine::mean_scale`] (clamped to what a blob can store). `None` when `m` isn't valid or a
/// point would leave the page's coordinate range.
pub fn transform_stroke(s: &Stroke, m: &Affine, scale_width: bool) -> Option<Stroke> {
    if !m.is_valid() {
        return None;
    }
    let turn = m.rotation();
    let mirrored = m.det() < 0.0;
    let mut points = Vec::with_capacity(s.points.len());
    for p in &s.points {
        let (x, y) = m.apply(p.x, p.y);
        if !(x.is_finite() && y.is_finite()) || x.abs() > MAX_COORD || y.abs() > MAX_COORD {
            return None;
        }
        let az = if mirrored { -p.azimuth } else { p.azimuth };
        points.push(Point {
            x,
            y,
            azimuth: (az + turn).rem_euclid(TAU),
            ..*p
        });
    }
    let width = if scale_width {
        (s.width * m.mean_scale()).clamp(MIN_WIDTH, MAX_WIDTH)
    } else {
        s.width
    };
    Some(Stroke {
        points,
        width,
        ..s.clone()
    })
}

/// The stroke shifted by (`dx`, `dy`), exactly as the web's move (decode, add, encode).
pub fn translate_stroke(s: &Stroke, dx: f32, dy: f32) -> Stroke {
    Stroke {
        points: s
            .points
            .iter()
            .map(|p| Point {
                x: p.x + dx,
                y: p.y + dy,
                ..*p
            })
            .collect(),
        ..s.clone()
    }
}

/// The stroke with a new colour (RGBA as `0xRRGGBBAA`) and/or base width.
pub fn restyle_stroke(s: &Stroke, color: Option<u32>, width: Option<f32>) -> Stroke {
    Stroke {
        color: color.map_or(s.color, u32::to_be_bytes),
        width: width
            .filter(|w| w.is_finite())
            .map_or(s.width, |w| w.clamp(MIN_WIDTH, MAX_WIDTH)),
        ..s.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::blob::{flags, tool};

    fn stroke() -> Stroke {
        Stroke {
            tool: tool::PEN,
            color: [1, 2, 3, 255],
            width: 2.0,
            z: "a0".into(),
            flags: flags::PRESSURE | flags::TILT,
            created: 5,
            points: vec![
                Point {
                    azimuth: 0.5,
                    ..Point::new(10.0, 20.0, 0.4)
                },
                Point::new(30.0, 20.0, 0.6),
            ],
        }
    }

    fn close(a: (f32, f32), b: (f32, f32)) -> bool {
        (a.0 - b.0).abs() < 1e-3 && (a.1 - b.1).abs() < 1e-3
    }

    #[test]
    fn maps_compose() {
        let r = Affine::rotate_about(core::f32::consts::FRAC_PI_2, 0.0, 0.0);
        assert!(close(r.apply(1.0, 0.0), (0.0, 1.0)));
        let s = Affine::scale_about(2.0, 3.0, 10.0, 10.0);
        assert!(close(s.apply(10.0, 10.0), (10.0, 10.0)));
        assert!(close(s.apply(11.0, 11.0), (12.0, 13.0)));
        let t = Affine::translate(5.0, -1.0);
        let m = t.after(&s);
        assert!(close(m.apply(11.0, 11.0), (17.0, 12.0)));
        assert!(close(
            Affine::rotate_about(1.0, 7.0, 9.0).apply(7.0, 9.0),
            (7.0, 9.0)
        ));
        assert!(!Affine::scale_about(0.0, 1.0, 0.0, 0.0).is_valid());
        assert_eq!(
            Affine::from_slice(&[1.0, 0.0, 0.0, 1.0, 2.0, 3.0]),
            Some(Affine::translate(2.0, 3.0))
        );
        assert_eq!(Affine::from_slice(&[1.0]), None);
    }

    #[test]
    fn transform_moves_points_width_and_tilt() {
        let s = stroke();
        let m = Affine::scale_about(2.0, 2.0, 0.0, 0.0);
        let t = transform_stroke(&s, &m, true).unwrap();
        assert_eq!((t.points[0].x, t.points[0].y), (20.0, 40.0));
        assert_eq!(t.width, 4.0);
        assert_eq!(transform_stroke(&s, &m, false).unwrap().width, 2.0);
        let r = transform_stroke(&s, &Affine::rotate_about(1.0, 0.0, 0.0), false).unwrap();
        assert!((r.points[0].azimuth - 1.5).abs() < 1e-5);
        assert_eq!(r.points[0].pressure, 0.4);
        assert_eq!((r.z.as_str(), r.created, r.flags), ("a0", 5, s.flags));
        let far = Affine::translate(2.0 * MAX_COORD, 0.0);
        assert_eq!(transform_stroke(&s, &far, false), None);
    }

    #[test]
    fn translate_and_restyle() {
        let s = stroke();
        let t = translate_stroke(&s, 1.0, -2.0);
        assert_eq!((t.points[1].x, t.points[1].y), (31.0, 18.0));
        let r = restyle_stroke(&s, Some(0xff000080), Some(1e9));
        assert_eq!(r.color, [255, 0, 0, 128]);
        assert_eq!(r.width, MAX_WIDTH);
        assert_eq!(restyle_stroke(&s, None, Some(f32::NAN)).width, 2.0);
    }
}
