//! PDF printouts (`shared/printout.ts`, docs/design/pdf-printout.md): the `printouts` root map of a
//! page holds printout id -> map { set, file, name, page, pages, src, x, y, w, h, pw, ph, locked },
//! one entry per printed page of a PDF. Each page is shown as the image at `src` under the boxes
//! and the ink. Only stored upload paths (`/uploads/<32 hex>.<ext>`) are accepted for `file` and
//! `src`, as on the web: an entry with anything else is not a printout and is skipped.

use yrs::types::ToJson;
use yrs::{Any, Doc, Map, Out, ReadTxn, Transact, WriteTxn};

pub const PRINTOUTS_KEY: &str = "printouts";
/// Page px per PDF point (US Letter is 816 px wide).
pub const PX_PER_PT: f64 = 96.0 / 72.0;
/// Room above a printout's first page for its header chip (page px).
pub const PRINTOUT_HEADER_H: f64 = 32.0;

#[derive(Debug, Clone, PartialEq)]
pub struct PrintoutPage {
    pub id: String,
    pub set: String,
    pub file: String,
    pub name: String,
    pub page: u32,
    pub pages: u32,
    pub src: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub pw: f64,
    pub ph: f64,
    pub locked: bool,
}

/// `/uploads/<32 hex>` with an optional `.ext` of 1 to 10 lowercase letters or digits (`UPLOAD_PATH`).
pub fn is_upload_path(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("/uploads/") else {
        return false;
    };
    let (id, ext) = match rest.find('.') {
        Some(i) => (&rest[..i], Some(&rest[i + 1..])),
        None => (rest, None),
    };
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && ext.is_none_or(|e| {
            (1..=10).contains(&e.len())
                && e.bytes()
                    .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
        })
}

fn field<'a>(m: &'a std::collections::HashMap<String, Any>, k: &str) -> Option<&'a Any> {
    m.get(k)
}

fn num(v: Option<&Any>) -> Option<f64> {
    crate::js::as_number(v).filter(|f| f.is_finite())
}

fn text(v: Option<&Any>) -> Option<&str> {
    match v {
        Some(Any::String(s)) => Some(s),
        _ => None,
    }
}

/// One entry as a printed page, if it is a valid one (`isPrintoutValue` + `readPrintouts`).
fn parse(id: &str, m: &std::collections::HashMap<String, Any>) -> Option<PrintoutPage> {
    let set = text(field(m, "set")).filter(|s| !s.is_empty() && s.len() <= 64)?;
    let file = text(field(m, "file")).filter(|s| is_upload_path(s))?;
    let src = text(field(m, "src")).filter(|s| is_upload_path(s))?;
    let page = num(field(m, "page")).filter(|p| *p >= 1.0)?;
    let (x, y) = (num(field(m, "x"))?, num(field(m, "y"))?);
    let w = num(field(m, "w")).filter(|w| *w > 0.0 && *w <= 20_000.0)?;
    let h = num(field(m, "h")).filter(|h| *h > 0.0 && *h <= 20_000.0)?;
    let name = text(field(m, "name"))
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(200).collect())
        .unwrap_or_else(|| "document.pdf".to_string());
    Some(PrintoutPage {
        id: id.to_string(),
        set: set.to_string(),
        file: file.to_string(),
        name,
        page: page.floor() as u32,
        pages: num(field(m, "pages"))
            .filter(|p| *p >= 1.0)
            .map_or(1, |p| p.floor() as u32),
        src: src.to_string(),
        x,
        y,
        w,
        h,
        pw: num(field(m, "pw"))
            .filter(|v| *v > 0.0)
            .unwrap_or(w / PX_PER_PT),
        ph: num(field(m, "ph"))
            .filter(|v| *v > 0.0)
            .unwrap_or(h / PX_PER_PT),
        locked: !matches!(field(m, "locked"), Some(Any::Bool(false))),
    })
}

/// The page's printed pages, top to bottom (then left to right, set, page), invalid entries skipped.
pub fn page_printouts<T: ReadTxn>(txn: &T) -> Vec<PrintoutPage> {
    let Some(map) = txn.get_map(PRINTOUTS_KEY) else {
        return Vec::new();
    };
    let mut out: Vec<PrintoutPage> = map
        .iter(txn)
        .filter_map(|(id, v)| {
            let fields = match v {
                Out::YMap(m) => match m.to_json(txn) {
                    Any::Map(m) => m,
                    _ => return None,
                },
                Out::Any(Any::Map(m)) => m,
                _ => return None,
            };
            parse(id, &fields)
        })
        .collect();
    out.sort_by(|a, b| {
        a.y.total_cmp(&b.y)
            .then(a.x.total_cmp(&b.x))
            .then(a.set.cmp(&b.set))
            .then(a.page.cmp(&b.page))
    });
    out
}

/// The printed pages of a whole document.
pub fn printouts(doc: &Doc) -> Vec<PrintoutPage> {
    page_printouts(&doc.transact())
}

/// Lock or unlock every page of a set (`setPrintoutLocked`), in one transaction. Returns how many pages changed.
pub fn set_printout_locked(doc: &Doc, set: &str, locked: bool) -> usize {
    let ids: Vec<String> = printouts(doc)
        .into_iter()
        .filter(|p| p.set == set && p.locked != locked)
        .map(|p| p.id)
        .collect();
    if ids.is_empty() {
        return 0;
    }
    let mut txn = doc.transact_mut();
    let map = txn.get_or_insert_map(PRINTOUTS_KEY);
    for id in &ids {
        if let Some(Out::YMap(m)) = map.get(&txn, id) {
            m.insert(&mut txn, "locked", locked);
        }
    }
    ids.len()
}

/// A printed page as stored (a Y.Map's fields), to write it into a doc (a version restore).
pub fn printout_prelim(p: &PrintoutPage) -> yrs::MapPrelim {
    yrs::MapPrelim::from([
        ("set".to_string(), Any::from(p.set.as_str())),
        ("file".to_string(), Any::from(p.file.as_str())),
        ("name".to_string(), Any::from(p.name.as_str())),
        ("page".to_string(), Any::from(f64::from(p.page))),
        ("pages".to_string(), Any::from(f64::from(p.pages))),
        ("src".to_string(), Any::from(p.src.as_str())),
        ("x".to_string(), Any::from(p.x)),
        ("y".to_string(), Any::from(p.y)),
        ("w".to_string(), Any::from(p.w)),
        ("h".to_string(), Any::from(p.h)),
        ("pw".to_string(), Any::from(p.pw)),
        ("ph".to_string(), Any::from(p.ph)),
        ("locked".to_string(), Any::from(p.locked)),
    ])
}

/// Make the printouts in `txn` exactly `pages` (`replacePrintouts`): entries not in it go, changed ones are rewritten.
pub fn replace_printouts(txn: &mut yrs::TransactionMut, pages: &[PrintoutPage]) {
    let current = page_printouts(txn);
    let map = txn.get_or_insert_map(PRINTOUTS_KEY);
    let keep: std::collections::HashSet<&str> = pages.iter().map(|p| p.id.as_str()).collect();
    let have: Vec<String> = map.keys(txn).map(String::from).collect();
    for k in have {
        if !keep.contains(k.as_str()) {
            map.remove(txn, &k);
        }
    }
    for p in pages {
        if current.iter().any(|c| c == p) {
            continue;
        }
        map.insert(txn, p.id.as_str(), printout_prelim(p));
    }
}

/// Remove entries that aren't valid printout pages (`dropInvalidPrintouts`); returns how many.
pub fn drop_invalid_printouts(doc: &Doc) -> usize {
    let valid: std::collections::HashSet<String> =
        printouts(doc).into_iter().map(|p| p.id).collect();
    let mut txn = doc.transact_mut();
    let Some(map) = txn.get_map(PRINTOUTS_KEY) else {
        return 0;
    };
    let bad: Vec<String> = map
        .keys(&txn)
        .filter(|k| !valid.contains(*k))
        .map(String::from)
        .collect();
    for k in &bad {
        map.remove(&mut txn, k);
    }
    bad.len()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::new_doc;
    use yrs::MapPrelim;

    const FILE: &str = "/uploads/0123456789abcdef0123456789abcdef.pdf";
    const SRC: &str = "/uploads/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png";

    fn add(doc: &Doc, id: &str, page: f64, y: f64, src: &str) {
        let mut txn = doc.transact_mut();
        let map = txn.get_or_insert_map(PRINTOUTS_KEY);
        map.insert(
            &mut txn,
            id,
            MapPrelim::from([
                ("set".to_string(), Any::from("s1")),
                ("file".to_string(), Any::from(FILE)),
                ("name".to_string(), Any::from("form.pdf")),
                ("page".to_string(), Any::from(page)),
                ("pages".to_string(), Any::from(2.0)),
                ("src".to_string(), Any::from(src)),
                ("x".to_string(), Any::from(0.0)),
                ("y".to_string(), Any::from(y)),
                ("w".to_string(), Any::from(816.0)),
                ("h".to_string(), Any::from(1056.0)),
                ("pw".to_string(), Any::from(612.0)),
                ("ph".to_string(), Any::from(792.0)),
                ("locked".to_string(), Any::from(true)),
            ]),
        );
    }

    #[test]
    fn reads_sorted_and_refuses_outside_urls() {
        let doc = new_doc();
        add(&doc, "b", 2.0, 1120.0, SRC);
        add(&doc, "a", 1.0, 32.0, SRC);
        add(&doc, "bad", 1.0, 0.0, "https://example.com/pixel.png");
        let p = printouts(&doc);
        assert_eq!(
            p.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            ["a", "b"]
        );
        assert_eq!(
            (p[0].page, p[0].pages, p[0].pw, p[0].locked),
            (1, 2, 612.0, true)
        );
        assert_eq!(drop_invalid_printouts(&doc), 1);
        assert_eq!(set_printout_locked(&doc, "s1", false), 2);
        assert!(printouts(&doc).iter().all(|p| !p.locked));
    }

    #[test]
    fn upload_paths() {
        assert!(is_upload_path(FILE));
        assert!(is_upload_path("/uploads/0123456789abcdef0123456789abcdef"));
        assert!(!is_upload_path(
            "/uploads/0123456789abcdef0123456789abcdeF.png"
        ));
        assert!(!is_upload_path("/uploads/../etc/passwd"));
        assert!(!is_upload_path(
            "https://x/uploads/0123456789abcdef0123456789abcdef.png"
        ));
    }
}
