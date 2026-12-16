//! Stroke z keys: the fractional-index strings that order strokes on a page (PLAN_INK, "Storage").
//! Strokes draw in key order (JS string order, that is UTF-16 code units), then by id.
//!
//! [`z_after`] and [`top_z`] are the web's `zAfter` / `topZ` (`src/ink/strokes.ts`), byte for
//! byte, so a stroke added natively gets the key the web would give it. [`z_before`] is new (the
//! web has no "send to back"): it gives a key below any key, ours or not.
//!
//! "Our" keys are a head letter `a`..`z` telling the digit count (`a`: 1, `b`: 2, ...) and that
//! many base-62 digits (`0-9A-Za-z`), so they sort by number. Any other string is a foreign key
//! and gets a suffix instead.

use core::cmp::Ordering;

const DIGITS: &[u8; 62] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/// The first z key: what the first stroke of a layer gets.
pub const FIRST_Z: &str = "a0";

/// JS string order (UTF-16 code units), the order z keys and ids are compared in.
pub fn cmp_js(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// Draw order: z key, then id (the web's `zCompare`).
pub fn cmp_draw(a_z: &str, a_id: &str, b_z: &str, b_id: &str) -> Ordering {
    cmp_js(a_z, b_z).then_with(|| cmp_js(a_id, b_id))
}

/// The digits of one of our keys, or None for a foreign key.
fn ours(z: &str) -> Option<(u8, Vec<u8>)> {
    let b = z.as_bytes();
    let head = *b.first()?;
    if !head.is_ascii_lowercase() || b.len() != (head - b'a') as usize + 2 {
        return None;
    }
    let digits = b[1..]
        .iter()
        .map(|c| DIGITS.iter().position(|d| d == c).map(|i| i as u8))
        .collect::<Option<Vec<u8>>>()?;
    Some((head, digits))
}

fn key(head: u8, digits: &[u8]) -> String {
    let mut s = String::with_capacity(digits.len() + 1);
    s.push(head as char);
    s.extend(digits.iter().map(|&d| DIGITS[d as usize] as char));
    s
}

/// `zAfter`: a key above `z` (`FIRST_Z` above nothing or an empty key).
pub fn z_after(z: Option<&str>) -> String {
    let Some(z) = z.filter(|z| !z.is_empty()) else {
        return FIRST_Z.to_string();
    };
    let Some((head, mut digits)) = ours(z) else {
        return format!("{z}V");
    };
    for i in (0..digits.len()).rev() {
        if (digits[i] as usize) < DIGITS.len() - 1 {
            digits[i] += 1;
            return key(head, &digits);
        }
        digits[i] = 0;
    }
    if head == b'z' {
        return format!("{z}V");
    }
    // Every digit rolled over: one digit more (`a` + "z" -> `b10`).
    let mut d = vec![0u8; digits.len() + 1];
    d[0] = 1;
    key(head + 1, &d)
}

/// A key below `z` (new; the web has no send-to-back). `None` only for the empty key, which
/// nothing sorts below. Our keys count down (`a1` -> `a0`, `b10` -> `az`); below `a0` and for
/// foreign keys the last character is lowered and `V` appended, which keeps room on both sides.
pub fn z_before(z: &str) -> Option<String> {
    if let Some((head, mut digits)) = ours(z) {
        for i in (0..digits.len()).rev() {
            if digits[i] > 0 {
                digits[i] -= 1;
                return Some(key(head, &digits));
            }
            digits[i] = (DIGITS.len() - 1) as u8;
        }
        if head > b'a' {
            // All zeros: the largest key with one digit fewer.
            return Some(key(
                head - 1,
                &vec![(DIGITS.len() - 1) as u8; digits.len() - 1],
            ));
        }
    }
    lower(z)
}

/// A string below `z` in JS order: a proper prefix is below; otherwise lower the last code unit.
fn lower(z: &str) -> Option<String> {
    let mut units: Vec<u16> = z.encode_utf16().collect();
    let last = units.pop()?;
    if (0xdc00..=0xdfff).contains(&last)
        && units.last().is_some_and(|u| (0xd800..=0xdbff).contains(u))
    {
        units.pop(); // the whole surrogate pair goes
    }
    if last > 0x21 {
        // A printable ASCII unit below `last` when there is one, so keys stay readable.
        let below = if last > 0x7e { 0x7e } else { last - 1 };
        units.push(below);
        units.push(u16::from(b'V'));
    }
    // A prefix (the last character dropped) is below, and so is that prefix plus a smaller
    // ASCII unit. Whole surrogate pairs were dropped, so this decodes cleanly.
    let s = String::from_utf16_lossy(&units);
    (cmp_js(&s, z) == Ordering::Less).then_some(s)
}

/// `topZ`: the highest key (JS order), if any.
pub fn top_z<'a>(keys: impl IntoIterator<Item = &'a str>) -> Option<&'a str> {
    keys.into_iter().fold(None, |top, k| match top {
        Some(t) if cmp_js(k, t).is_le() => Some(t),
        _ => Some(k),
    })
}

/// The lowest key (JS order), if any.
pub fn bottom_z<'a>(keys: impl IntoIterator<Item = &'a str>) -> Option<&'a str> {
    keys.into_iter().fold(None, |low, k| match low {
        Some(l) if cmp_js(k, l).is_ge() => Some(l),
        _ => Some(k),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use proptest::prelude::*;

    #[test]
    fn after_matches_the_web() {
        assert_eq!(z_after(None), "a0");
        assert_eq!(z_after(Some("")), "a0");
        assert_eq!(z_after(Some("a0")), "a1");
        assert_eq!(z_after(Some("a9")), "aA");
        assert_eq!(z_after(Some("az")), "b10");
        assert_eq!(z_after(Some("b1z")), "b20");
        assert_eq!(z_after(Some("bzz")), "c100");
        assert_eq!(z_after(Some("x")), "xV");
        assert_eq!(z_after(Some("a00")), "a00V");
    }

    #[test]
    fn before_counts_down() {
        assert_eq!(z_before("a1").as_deref(), Some("a0"));
        assert_eq!(z_before("b10").as_deref(), Some("b0z"));
        assert_eq!(z_before("b00").as_deref(), Some("az"));
        assert_eq!(z_before(""), None);
        let below = z_before("a0").unwrap();
        assert!(cmp_js(&below, "a0").is_lt());
    }

    #[test]
    fn top_and_bottom() {
        let keys = ["a1", "b10", "a0", "aV"];
        assert_eq!(top_z(keys), Some("b10"));
        assert_eq!(bottom_z(keys), Some("a0"));
        assert_eq!(top_z(core::iter::empty()), None);
    }

    proptest! {
        #[test]
        fn after_is_above_and_before_is_below(z in "[ -~]{0,8}|[a-c][0-9A-Za-z]{1,3}") {
            let a = z_after(Some(&z));
            prop_assert!(z.is_empty() || cmp_js(&a, &z).is_gt());
            if let Some(b) = z_before(&z) {
                prop_assert!(cmp_js(&b, &z).is_lt(), "{b:?} !< {z:?}");
            } else {
                prop_assert!(z.is_empty());
            }
        }

        #[test]
        fn repeated_before_keeps_going_down(start in "[a-b][0-9A-Za-z]{1,2}") {
            let mut z = start;
            for _ in 0..200 {
                let b = z_before(&z).unwrap();
                prop_assert!(cmp_js(&b, &z).is_lt());
                z = b;
            }
        }
    }
}
