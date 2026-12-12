//! The ink clipboard: strokes copied from a page, to paste on any page or app of ours. A private
//! pasteboard type carries [`encode_clip`]'s bytes (apps add a PNG for other apps).
//!
//! Format: `NVINK` + version 1, a u32 count, then per stroke a u32 length and its blob (the
//! stored format, `blob.rs`); little endian. Strokes are in drawing order.

use crate::blob::{decode, decode_header, BBox};

const MAGIC: &[u8; 6] = b"NVINK\x01";

/// Clipboard bytes holding `blobs` (drawing order).
pub fn encode_clip(blobs: &[Vec<u8>]) -> Vec<u8> {
    let mut out = MAGIC.to_vec();
    out.extend((blobs.len() as u32).to_le_bytes());
    for b in blobs {
        out.extend((b.len() as u32).to_le_bytes());
        out.extend(b);
    }
    out
}

/// The blobs in clipboard bytes; `None` when they aren't ours or are cut short.
pub fn decode_clip(data: &[u8]) -> Option<Vec<Vec<u8>>> {
    let rest = data.strip_prefix(MAGIC.as_slice())?;
    let (n, mut rest) = rest.split_first_chunk::<4>()?;
    let n = u32::from_le_bytes(*n) as usize;
    let mut out = Vec::with_capacity(n.min(4096));
    for _ in 0..n {
        let (l, r) = rest.split_first_chunk::<4>()?;
        let l = u32::from_le_bytes(*l) as usize;
        if r.len() < l {
            return None;
        }
        out.push(r[..l].to_vec());
        rest = &r[l..];
    }
    Some(out)
}

/// The ink bounds of the readable strokes in clipboard bytes (empty when none).
pub fn clip_bounds(data: &[u8]) -> BBox {
    let mut b = BBox::EMPTY;
    for blob in decode_clip(data).unwrap_or_default() {
        // The stored ink box (curve and width included), for readable strokes only.
        if let (Ok(s), Ok(h)) = (decode(&blob), decode_header(&blob)) {
            if s.points.is_empty() || h.bbox.is_empty() {
                continue;
            }
            b.add(h.bbox.min_x, h.bbox.min_y);
            b.add(h.bbox.max_x, h.bbox.max_y);
        }
    }
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip_and_garbage() {
        let blobs = vec![vec![1, 2, 3], vec![], vec![9; 300]];
        let c = encode_clip(&blobs);
        assert_eq!(decode_clip(&c), Some(blobs));
        assert_eq!(decode_clip(b"hello"), None);
        assert_eq!(decode_clip(&c[..c.len() - 1]), None);
        assert!(clip_bounds(&c).is_empty());
    }
}
