//! The page-format corpus (tests/corpus, made by today's web code) against nv-ink alone:
//! - every stroke blob stored in a corpus page decodes and encodes back to the same bytes (or is
//!   one this build can't read, which is then never rewritten);
//! - `ink-ops`: the web ink code's add / erase / move / lasso steps, replayed with
//!   [`nv_ink::set::InkSet`], leave exactly the blobs the web left (nv-core checks the same
//!   steps through a live yrs document in crates/nv-core/tests/ink_ops.rs).

use nv_ink::blob::{decode, encode, flags};
use nv_ink::set::{InkChange, InkHistory, InkSet};
use nv_ink::smooth::{OneEuroConfig, StrokeBuilder};
use serde_json::Value;
use std::fs;
use std::path::PathBuf;

fn corpus() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../tests/corpus")
}

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn b64(bytes: &[u8]) -> String {
    let mut out = String::new();
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16
            | (*c.get(1).unwrap_or(&0) as u32) << 8
            | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..4 {
            if i <= c.len() {
                out.push(B64[(n >> (18 - 6 * i) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

fn unb64(s: &str) -> Vec<u8> {
    let mut out = Vec::new();
    let (mut acc, mut bits) = (0u32, 0);
    for c in s.bytes().filter(|&c| c != b'=') {
        let v = B64.iter().position(|&d| d == c).expect("base64") as u32;
        acc = acc << 6 | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits & 0xff) as u8);
        }
    }
    out
}

fn json(path: PathBuf) -> Value {
    serde_json::from_str(&fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path:?}: {e}")))
        .unwrap()
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|s| s.as_str().unwrap().to_string())
        .collect()
}

fn floats(v: &Value) -> Vec<f32> {
    v.as_array()
        .unwrap()
        .iter()
        .map(|n| n.as_f64().unwrap() as f32)
        .collect()
}

fn pairs(flat: &[f32]) -> Vec<[f32; 2]> {
    flat.chunks_exact(2).map(|c| [c[0], c[1]]).collect()
}

#[test]
fn corpus_page_blobs_round_trip() {
    let mut cases = 0;
    let mut readable = 0;
    for dir in fs::read_dir(corpus().join("cases")).unwrap() {
        let path = dir.unwrap().path().join("expected.json");
        if !path.exists() {
            continue;
        }
        let expected = json(path);
        let Some(ink) = expected.get("ink").and_then(Value::as_array) else {
            continue;
        };
        for entry in ink {
            cases += 1;
            let bytes = unb64(entry["bytes"].as_str().unwrap());
            assert_eq!(b64(&bytes), entry["bytes"].as_str().unwrap());
            if let Ok(s) = decode(&bytes) {
                readable += 1;
                assert_eq!(encode(&s), bytes, "{entry}: decode then encode changes it");
            }
            // An InkSet keeps every blob as it was, readable or not.
            let id = entry["id"].as_str().unwrap().to_string();
            let set = InkSet::from_blobs([(id.clone(), bytes.clone())]);
            assert_eq!(set.blobs(), [(id, bytes)]);
        }
    }
    assert!(cases >= 2, "the corpus has ink (settings-and-ink)");
    eprintln!("{cases} corpus blobs, {readable} readable by this build");
}

/// Every blob the web's ink code wrote in `ink-ops` (adds, erase pieces, moves) decodes, and
/// encodes back to the same bytes: the stroke model holds everything the stored format holds.
#[test]
fn web_written_blobs_round_trip() {
    let expected = json(corpus().join("ink-ops/expected.json"));
    let mut all: Vec<String> = strings(&expected["before"]);
    for step in expected["steps"].as_array().unwrap() {
        for key in ["after", "of", "selected"] {
            if let Some(v) = step.get(key) {
                all.extend(strings(v));
            }
        }
        if let Some(b) = step.get("blob") {
            all.push(b.as_str().unwrap().to_string());
        }
    }
    all.sort();
    all.dedup();
    let mut readable = 0;
    for s in &all {
        let bytes = unb64(s);
        let Ok(stroke) = decode(&bytes) else { continue };
        readable += 1;
        assert_eq!(b64(&encode(&stroke)), *s, "decode then encode changes it");
        assert_eq!(nv_ink::blob::quantised(&stroke), stroke);
    }
    // 3 adds, 4 partial-erase pieces (2 each of the arc and the highlighter), 1 moved piece.
    assert!(readable >= 8, "only {readable} readable web blobs");
}

/// Every blob in the set, sorted, plus the empty one the corpus page holds (the web's state()
/// lists every Uint8Array in the map; `InkSet`, like `pageInk`, leaves the empty one out).
fn state(set: &InkSet) -> Vec<String> {
    let mut v: Vec<String> = set.blobs().iter().map(|(_, b)| b64(b)).collect();
    v.push(String::new());
    v.sort();
    v
}

fn ids_of(set: &InkSet, blobs: &[String]) -> Vec<String> {
    set.blobs()
        .into_iter()
        .filter(|(_, b)| blobs.contains(&b64(b)))
        .map(|(id, _)| id)
        .collect()
}

#[test]
fn ink_ops_replay_matches_the_web() {
    let expected = json(corpus().join("ink-ops/expected.json"));
    assert_eq!(
        expected["engineFormatVersion"].as_u64(),
        Some(nv_ink::blob::FORMAT_VERSION as u64)
    );
    let created = expected["created"].as_u64().unwrap();
    let before = strings(&expected["before"]);
    let mut set = InkSet::from_blobs(
        before
            .iter()
            .enumerate()
            .map(|(i, b)| (format!("corpus{i}"), unb64(b))),
    );
    assert_eq!(state(&set), before);

    let mut next = 0;
    let mut new_id = || {
        next += 1;
        format!("rust{next:08}")
    };
    let mut history = InkHistory::new(0);
    let mut snapshots = vec![set.clone()];

    for step in expected["steps"].as_array().unwrap() {
        let op = step["op"].as_str().unwrap();
        let change: InkChange = match op {
            "add" => {
                let i = &step["input"];
                let f = i["flags"].as_u64().unwrap() as u8;
                let mut b = StrokeBuilder::new(
                    i["tool"].as_u64().unwrap() as u8,
                    (i["color"].as_u64().unwrap() as u32).to_be_bytes(),
                    i["width"].as_f64().unwrap() as f32,
                    String::new(),
                    f & (flags::PRESSURE | flags::TILT),
                    0,
                    OneEuroConfig::default(),
                );
                for s in i["samples"].as_array().unwrap() {
                    let s: Vec<f64> = s
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|n| n.as_f64().unwrap())
                        .collect();
                    b.push(
                        s[0] as f32,
                        s[1] as f32,
                        s[2] as f32,
                        s[3] as f32,
                        s[4] as f32,
                        s[5],
                    );
                }
                let c = set.add(&b.finish(), &new_id(), created);
                assert_eq!(
                    b64(&c.added[0].1),
                    step["blob"].as_str().unwrap(),
                    "added blob"
                );
                c
            }
            "erase" => set.erase(
                &pairs(&floats(&step["track"])),
                step["radius"].as_f64().unwrap() as f32,
                step["partial"].as_bool().unwrap(),
                &mut new_id,
            ),
            "move" => {
                let ids = ids_of(&set, &strings(&step["of"]));
                assert!(!ids.is_empty());
                set.translate(
                    &ids,
                    step["dx"].as_f64().unwrap() as f32,
                    step["dy"].as_f64().unwrap() as f32,
                    &mut new_id,
                )
            }
            "lasso" => {
                let ids = set.hit_lasso(
                    &pairs(&floats(&step["polygon"])),
                    step["minFraction"].as_f64().unwrap() as f32,
                );
                let mut got: Vec<String> = ids
                    .iter()
                    .map(|id| b64(&set.get(id).unwrap().data))
                    .collect();
                got.sort();
                let mut want = strings(&step["selected"]);
                want.sort();
                assert_eq!(got, want, "lasso {}", step["polygon"]);
                InkChange::default()
            }
            other => panic!("unknown op {other}"),
        };
        set.apply(&change);
        if !change.is_empty() {
            history.record(change);
            snapshots.push(set.clone());
        }
        if let Some(after) = step.get("after") {
            assert_eq!(state(&set), strings(after), "after {op}");
        }
    }

    // Undo every step back to the corpus page, then redo them all: each change is its own
    // undo record, so both directions land on the exact states the web went through.
    for want in snapshots.iter().rev().skip(1) {
        set.apply(&history.undo().unwrap());
        assert_eq!(&set, want);
    }
    assert!(!history.can_undo());
    for want in snapshots.iter().skip(1) {
        set.apply(&history.redo().unwrap());
        assert_eq!(&set, want);
    }
}
