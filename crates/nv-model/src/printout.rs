//! PDF printouts (`shared/printout.ts`, docs/design/pdf-printout.md): the `printouts` root map of a
//! page holds printout id -> map { set, file, name, page, pages, src, x, y, w, h, pw, ph, locked },
//! one entry per printed page of a PDF. Each page is shown as the image at `src` under the boxes
//! and the ink. Only stored upload paths (`/uploads/<32 hex>.<ext>`) are accepted for `file` and
//! `src`, as on the web: an entry with anything else is not a printout and is skipped.

use yrs::types::ToJson;
use yrs::{Any, Doc, Map, Origin, Out, ReadTxn, Transact, WriteTxn, XmlFragment};

pub const PRINTOUTS_KEY: &str = "printouts";
/// Page px per PDF point (US Letter is 816 px wide).
pub const PX_PER_PT: f64 = 96.0 / 72.0;
/// Room above a printout's first page for its header chip (page px).
pub const PRINTOUT_HEADER_H: f64 = 32.0;
/// Space between the pages of a printout (page px).
pub const PRINTOUT_GAP: f64 = 16.0;
/// Most pages one insert prints (a longer PDF prints its first pages; the chip links the whole file).
pub const MAX_PRINTOUT_PAGES: usize = 50;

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
    set_printout_locked_with(doc, None, set, locked)
}

fn begin(doc: &Doc, origin: Option<Origin>) -> yrs::TransactionMut<'_> {
    match origin {
        Some(o) => doc.transact_mut_with(o),
        None => doc.transact_mut(),
    }
}

/// `set_printout_locked` in a transaction with `origin` (so the page's undo can track it).
pub fn set_printout_locked_with(
    doc: &Doc,
    origin: Option<Origin>,
    set: &str,
    locked: bool,
) -> usize {
    let ids: Vec<String> = printouts(doc)
        .into_iter()
        .filter(|p| p.set == set && p.locked != locked)
        .map(|p| p.id)
        .collect();
    if ids.is_empty() {
        return 0;
    }
    let mut txn = begin(doc, origin);
    let map = txn.get_or_insert_map(PRINTOUTS_KEY);
    for id in &ids {
        if let Some(Out::YMap(m)) = map.get(&txn, id) {
            m.insert(&mut txn, "locked", locked);
        }
    }
    ids.len()
}

/// Remove every page of a set (`removePrintoutSet`; its uploads stay, like a removed image's), in
/// one transaction with `origin`. Returns how many pages went (nothing is written for none).
pub fn remove_printout_set_with(doc: &Doc, origin: Option<Origin>, set: &str) -> usize {
    let ids: Vec<String> = {
        let txn = doc.transact();
        let Some(map) = txn.get_map(PRINTOUTS_KEY) else {
            return 0;
        };
        map.iter(&txn)
            .filter(|(_, v)| {
                let fields = match v {
                    Out::YMap(m) => m.to_json(&txn),
                    Out::Any(a) => a.clone(),
                    _ => return false,
                };
                matches!(&fields, Any::Map(m) if matches!(m.get("set"), Some(Any::String(s)) if &**s == set))
            })
            .map(|(k, _)| k.to_string())
            .collect()
    };
    if ids.is_empty() {
        return 0;
    }
    let mut txn = begin(doc, origin);
    let map = txn.get_or_insert_map(PRINTOUTS_KEY);
    for id in &ids {
        map.remove(&mut txn, id);
    }
    ids.len()
}

/// Where a new printout's pages go (`layoutPrintout`): stacked under `top` (room for the chip
/// first), at `x`, at real size. `sizes` are (pw, ph) in PDF points as displayed; answers
/// (x, y, w, h) per page in page px.
pub fn layout_printout(sizes: &[(f64, f64)], x: f64, top: f64) -> Vec<(f64, f64, f64, f64)> {
    let mut y = top + PRINTOUT_HEADER_H;
    sizes
        .iter()
        .map(|&(pw, ph)| {
            let r = (x, y, (pw * PX_PER_PT).round(), (ph * PX_PER_PT).round());
            y += r.3 + PRINTOUT_GAP;
            r
        })
        .collect()
}

/// The page holds nothing but empty text boxes (`blankBoxes`, insert.ts): no printout, no ink, no
/// text in the `default` field, and every box empty. Their ids (maybe none), so an insert removes
/// them and puts the printout at the top; None when the page has content.
pub fn blank_boxes<T: ReadTxn>(txn: &T) -> Option<Vec<String>> {
    use crate::boxes::fragment_is_empty;
    use crate::tree::read_fragment;
    if !page_printouts(txn).is_empty()
        || !crate::page::page_ink(txn).is_empty()
        || !fragment_is_empty(&read_fragment(txn, crate::page::DEFAULT_FIELD))
    {
        return None;
    }
    let ids: Vec<String> = crate::page::box_geoms(txn)
        .into_iter()
        .map(|b| b.id)
        .collect();
    ids.iter()
        .all(|id| fragment_is_empty(&read_fragment(txn, &crate::page::box_field(id))))
        .then_some(ids)
}

/// What `insert_printout_pages` did.
#[derive(Debug, Clone, PartialEq)]
pub struct InsertedPrintout {
    /// The new entries' ids, in the order given.
    pub ids: Vec<String>,
    /// The page was blank: its empty boxes (`removed_boxes`, maybe none) went and the pages moved
    /// to the top left.
    pub blank: bool,
    pub removed_boxes: Vec<String>,
    /// How far the pages were moved from where they were given (0, 0 unless the page was blank).
    pub dx: f64,
    pub dy: f64,
}

/// A page's fields as `parse` reads them (to check a new entry the way a reader will).
fn fields_of(p: &PrintoutPage) -> std::collections::HashMap<String, Any> {
    std::collections::HashMap::from([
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
    ])
}

/// Place a printout's pages (the write in insert.ts `insertOne`), in **one** transaction with
/// `origin`: on a blank page (`blank_boxes`) its empty boxes go and the pages move so the set
/// starts at the top left (its chip at y 0, the first page at `PRINTOUT_HEADER_H`); otherwise they
/// go where given (the app places them under what is on the page, `layout_printout`). Each page
/// gets a new id from `new_id`; `id` is ignored and `locked` written as given. Err (nothing
/// written) when there are no pages or one is not a valid printout entry (`isPrintoutValue`:
/// upload paths for `file` and `src`, sane sizes).
pub fn insert_printout_pages(
    doc: &Doc,
    origin: Option<Origin>,
    pages: &[PrintoutPage],
    mut new_id: impl FnMut() -> String,
) -> Result<InsertedPrintout, String> {
    if pages.is_empty() {
        return Err("no pages to insert".into());
    }
    if let Some(i) = pages
        .iter()
        .position(|p| parse("new", &fields_of(p)).is_none())
    {
        return Err(format!("page {} is not a valid printout page", i + 1));
    }
    let mut txn = begin(doc, origin);
    let blank = blank_boxes(&txn);
    let (mut dx, mut dy) = (0.0, 0.0);
    let mut removed = Vec::new();
    if let Some(ids) = &blank {
        let min_x = pages.iter().map(|p| p.x).fold(f64::INFINITY, f64::min);
        let min_y = pages.iter().map(|p| p.y).fold(f64::INFINITY, f64::min);
        dx = -min_x;
        dy = PRINTOUT_HEADER_H - min_y;
        for id in ids {
            if let Some(boxes) = txn.get_map(crate::page::BOXES_KEY) {
                boxes.remove(&mut txn, id);
            }
            let frag = txn.get_or_insert_xml_fragment(crate::page::box_field(id));
            let len = frag.len(&txn);
            if len > 0 {
                frag.remove_range(&mut txn, 0, len);
            }
            removed.push(id.clone());
        }
    }
    let map = txn.get_or_insert_map(PRINTOUTS_KEY);
    let mut ids = Vec::with_capacity(pages.len());
    for p in pages {
        let id = new_id();
        let placed = PrintoutPage {
            id: id.clone(),
            x: p.x + dx,
            y: p.y + dy,
            ..p.clone()
        };
        map.insert(&mut txn, id.as_str(), printout_prelim(&placed));
        ids.push(id);
    }
    Ok(InsertedPrintout {
        ids,
        blank: blank.is_some(),
        removed_boxes: removed,
        dx,
        dy,
    })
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

    fn new_page(set: &str, page: u32, y: f64) -> PrintoutPage {
        PrintoutPage {
            id: String::new(),
            set: set.into(),
            file: FILE.into(),
            name: "form.pdf".into(),
            page,
            pages: 2,
            src: SRC.into(),
            x: 0.0,
            y,
            w: 816.0,
            h: 1056.0,
            pw: 612.0,
            ph: 792.0,
            locked: true,
        }
    }

    fn ids() -> impl FnMut() -> String {
        let mut n = 0;
        move || {
            n += 1;
            format!("p{n}")
        }
    }

    fn add_box(doc: &Doc, id: &str, text: &str) {
        crate::boxes::create_box(doc, id, 10.0, 10.0, 400.0, 1.0).unwrap();
        let mut txn = doc.transact_mut();
        let frag = txn.get_or_insert_xml_fragment(crate::page::box_field(id));
        let p = frag.push_back(&mut txn, yrs::XmlElementPrelim::empty("paragraph"));
        if !text.is_empty() {
            use yrs::XmlElementRef;
            let p: XmlElementRef = p;
            yrs::XmlFragment::push_back(&p, &mut txn, yrs::XmlTextPrelim::new(text));
        }
    }

    #[test]
    fn layout_stacks_at_real_size() {
        let r = layout_printout(&[(612.0, 792.0), (792.0, 612.0)], 0.0, 100.0);
        assert_eq!(r[0], (0.0, 132.0, 816.0, 1056.0));
        assert_eq!(r[1], (0.0, 132.0 + 1056.0 + 16.0, 1056.0, 816.0));
    }

    #[test]
    fn blank_page_loses_empty_boxes_and_goes_to_the_top() {
        let doc = new_doc();
        assert_eq!(blank_boxes(&doc.transact()), Some(vec![]));
        add_box(&doc, "b1", "");
        assert_eq!(blank_boxes(&doc.transact()), Some(vec!["b1".to_string()]));
        let pages = [new_page("s", 1, 500.0), new_page("s", 2, 1572.0)];
        let r = insert_printout_pages(&doc, None, &pages, ids()).unwrap();
        assert!(r.blank);
        assert_eq!(r.removed_boxes, ["b1"]);
        assert!(crate::page::box_geoms(&doc.transact()).is_empty());
        let p = printouts(&doc);
        assert_eq!((p[0].id.as_str(), p[0].y, p[1].y), ("p1", 32.0, 1104.0));
        assert!(p.iter().all(|p| p.locked && p.set == "s" && p.x == 0.0));
        // Not blank any more: the next one stays where it is given.
        let r = insert_printout_pages(&doc, None, &[new_page("t", 1, 3000.0)], ids()).unwrap();
        assert!(!r.blank && r.removed_boxes.is_empty() && r.dy == 0.0);
        assert_eq!(printouts(&doc).last().unwrap().y, 3000.0);
        assert_eq!(blank_boxes(&doc.transact()), None);
    }

    #[test]
    fn page_with_text_keeps_its_boxes() {
        let doc = new_doc();
        add_box(&doc, "b1", "");
        add_box(&doc, "b2", "hello");
        assert_eq!(blank_boxes(&doc.transact()), None);
        let r = insert_printout_pages(&doc, None, &[new_page("s", 1, 400.0)], ids()).unwrap();
        assert!(!r.blank);
        assert_eq!(crate::page::box_geoms(&doc.transact()).len(), 2);
        assert_eq!(printouts(&doc)[0].y, 400.0);
    }

    #[test]
    fn refuses_outside_urls_and_removes_sets() {
        let doc = new_doc();
        let mut bad = new_page("s", 1, 0.0);
        bad.src = "https://example.com/x.png".into();
        assert!(insert_printout_pages(&doc, None, &[bad], ids()).is_err());
        assert!(insert_printout_pages(&doc, None, &[], ids()).is_err());
        assert!(printouts(&doc).is_empty());
        let two = [new_page("s", 1, 0.0), new_page("s", 2, 1100.0)];
        insert_printout_pages(&doc, None, &two, ids()).unwrap();
        add(&doc, "other", 1.0, 5000.0, SRC);
        assert_eq!(remove_printout_set_with(&doc, None, "s"), 2);
        assert_eq!(remove_printout_set_with(&doc, None, "s"), 0);
        assert_eq!(printouts(&doc).len(), 1);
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
