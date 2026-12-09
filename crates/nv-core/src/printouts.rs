//! PDF printouts for the native apps (docs/design/pdf-printout.md): the pages of a PDF placed on
//! a canvas page as images (`nv_model::printout`). The apps draw each page's `src` image (a stored
//! upload path; sign it like any image) under the boxes and the ink, lazily, and show a chip over
//! each set's first page linking to `file`.

use crate::client::LivePage;
use crate::CoreError;
use nv_model::printout::{self as model, PrintoutPage};
use nv_model::yrs::Transact;

/// One printed page of a PDF on a canvas page. Read-only for the apps (new calls, not new fields).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct PagePrintout {
    pub id: String,
    /// Pages of one insert share it (they move, lock and go together).
    pub set: String,
    /// `/uploads/<id>.pdf`: the original PDF.
    pub file: String,
    pub name: String,
    /// 1-based page number in the original; how many pages the set shows.
    pub page: u32,
    pub pages: u32,
    /// `/uploads/<id>.png|.jpg`: the page rendered once at insert time.
    pub src: String,
    /// Where the image sits on the canvas (page px).
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    /// Page size as displayed, PDF points.
    pub pw: f64,
    pub ph: f64,
    /// Locked (the default): the pointer and the pen go through it to the canvas.
    pub locked: bool,
}

fn record(p: PrintoutPage) -> PagePrintout {
    PagePrintout {
        id: p.id,
        set: p.set,
        file: p.file,
        name: p.name,
        page: p.page,
        pages: p.pages,
        src: p.src,
        x: p.x,
        y: p.y,
        w: p.w,
        h: p.h,
        pw: p.pw,
        ph: p.ph,
        locked: p.locked,
    }
}

/// The printed pages of a stored page (a Yjs update), top to bottom.
#[uniffi::export]
pub fn read_printouts(update: Vec<u8>) -> Result<Vec<PagePrintout>, CoreError> {
    let doc = nv_model::doc_from_update(&update)?;
    Ok(model::printouts(&doc).into_iter().map(record).collect())
}

#[uniffi::export]
impl LivePage {
    /// The page's printed pages as they are now, top to bottom (`on_change` fires when they change).
    pub fn printouts(&self) -> Vec<PagePrintout> {
        model::printouts(self.doc())
            .into_iter()
            .map(record)
            .collect()
    }

    /// Lock or unlock a printout (every page of `set`), as the web chip does; goes out like any
    /// edit and is one step of the page's `undo`. Answers whether anything changed.
    pub fn set_printout_locked(&self, set: String, locked: bool) -> bool {
        self.printout_edit(None, |doc, o| {
            Ok(model::set_printout_locked_with(doc, o, &set, locked) > 0)
        })
        .unwrap_or(false)
    }

    /// Whether the page is blank for a printout insert (`blankBoxes`, insert.ts): no printout,
    /// no ink, no text in the page's `default` field, and only empty boxes (or none). An insert
    /// on such a page removes those boxes and puts the printout at the top.
    pub fn printout_page_is_blank(&self) -> bool {
        model::blank_boxes(&self.doc().transact()).is_some()
    }

    /// Insert → PDF: place the pages of one printout (every entry the same `set`, from
    /// `new_printout_set_id`), as **one** step of the page's `undo`, written in one transaction
    /// that goes out like any edit. Fill `x`, `y`, `w`, `h` from `layout_printout`, with `top`
    /// 24 page px under everything on the page (boxes as measured, printouts, ink): the web's
    /// `placeAt`. When the page is blank (`printout_page_is_blank`) its empty boxes are removed
    /// in the same transaction and the pages move to the top left (first page at y 32, its chip
    /// above). `file` and `src` must be stored upload paths (`upload_file`'s `url`); the pages
    /// are locked. `Invalid` (nothing written) for no pages or an entry a reader would skip.
    pub fn insert_printout_pages(
        &self,
        pages: Vec<NewPrintoutPage>,
    ) -> Result<PrintoutInsert, PrintoutError> {
        let pages: Vec<PrintoutPage> = pages.into_iter().map(entry).collect();
        let scope = model::blank_boxes(&self.doc().transact()).unwrap_or_default();
        let r = self.printout_edit(Some(&scope), |doc, o| {
            model::insert_printout_pages(doc, o, &pages, crate::boxes::new_box_id)
                .map_err(|message| PrintoutError::Invalid { message })
        })?;
        Ok(PrintoutInsert {
            ids: r.ids,
            blank: r.blank,
            removed_boxes: r.removed_boxes,
            dx: r.dx,
            dy: r.dy,
        })
    }

    /// Remove a printout (every page of `set`), the unlocked chip's Remove: one step of the
    /// page's `undo`. The uploads stay (as a removed image's). Answers whether anything went.
    pub fn remove_printout_set(&self, set: String) -> Result<bool, PrintoutError> {
        self.printout_edit(None, |doc, o| {
            Ok(model::remove_printout_set_with(doc, o, &set) > 0)
        })
    }
}

/// Why a printout edit failed.
#[derive(Debug, Clone, PartialEq, uniffi::Error)]
pub enum PrintoutError {
    /// No pages, or a page that isn't a valid printout entry (upload paths for `file` and `src`,
    /// sizes above 0 and at most 20000 page px, `page` from 1, a `set` of 1 to 64 characters).
    Invalid { message: String },
    /// `close()` was called on the page: edits aren't sent any more, so none are made.
    Closed,
}

impl std::fmt::Display for PrintoutError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PrintoutError::Invalid { message } => write!(f, "invalid printout: {message}"),
            PrintoutError::Closed => write!(f, "the page is closed"),
        }
    }
}
impl std::error::Error for PrintoutError {}

/// One page of a printout to insert (`LivePage::insert_printout_pages`): the stored fields of
/// `PagePrintout` without the id (made by the core) and `locked` (new printouts are locked).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct NewPrintoutPage {
    /// The same for every page of one insert (`new_printout_set_id`).
    pub set: String,
    /// `/uploads/<id>.pdf`: the original, uploaded with `upload_file`.
    pub file: String,
    /// The original's file name.
    pub name: String,
    /// 1-based page number; how many pages the set shows.
    pub page: u32,
    pub pages: u32,
    /// `/uploads/<id>.png|.jpg`: the page rendered (2 image px per page px, longest side at most
    /// 4096; PNG, or JPEG q 0.88 when the PNG is over 1.5 MB), uploaded with `upload_file`.
    pub src: String,
    /// Canvas rectangle, page px (`layout_printout`).
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    /// Page size as displayed (rotation applied), PDF points.
    pub pw: f64,
    pub ph: f64,
}

/// What `insert_printout_pages` did.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct PrintoutInsert {
    /// The new entries' ids, in the order given.
    pub ids: Vec<String>,
    /// The page was blank: `removed_boxes` (maybe none) went and the pages moved by `dx`, `dy`
    /// to the top left. Drop the focus from a removed box (no caret above the printout).
    pub blank: bool,
    pub removed_boxes: Vec<String>,
    pub dx: f64,
    pub dy: f64,
}

/// A PDF page's size as displayed (rotation applied), PDF points.
#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct PrintoutSize {
    pub pw: f64,
    pub ph: f64,
}

/// Where a printout page goes on the canvas, page px.
#[derive(Debug, Clone, Copy, PartialEq, uniffi::Record)]
pub struct PrintoutRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// Where a new printout's pages go (`layoutPrintout`): the first page `PRINTOUT_HEADER_H` (32)
/// under `top` (room for the chip), the others under it with a 16 px gap, all at `x` and at real
/// size (1 page px = 0.75 pt: US Letter is 816 × 1056).
#[uniffi::export]
pub fn layout_printout(sizes: Vec<PrintoutSize>, x: f64, top: f64) -> Vec<PrintoutRect> {
    let sizes: Vec<(f64, f64)> = sizes.iter().map(|s| (s.pw, s.ph)).collect();
    model::layout_printout(&sizes, x, top)
        .into_iter()
        .map(|(x, y, w, h)| PrintoutRect { x, y, w, h })
        .collect()
}

/// A new id for the pages of one printout (`set`).
#[uniffi::export]
pub fn new_printout_set_id() -> String {
    crate::boxes::new_box_id()
}

/// Most pages one insert prints (50): a longer PDF prints its first pages and says so.
#[uniffi::export]
pub fn max_printout_pages() -> u32 {
    model::MAX_PRINTOUT_PAGES as u32
}

fn entry(p: NewPrintoutPage) -> PrintoutPage {
    PrintoutPage {
        id: String::new(),
        set: p.set,
        file: p.file,
        name: p.name,
        page: p.page,
        pages: p.pages,
        src: p.src,
        x: p.x,
        y: p.y,
        w: p.w,
        h: p.h,
        pw: p.pw,
        ph: p.ph,
        locked: true,
    }
}

impl LivePage {
    /// One printout edit, recorded in the page's undo (the box origin). `scope_boxes`: boxes the
    /// edit may remove, whose content is added to the undo scope first.
    fn printout_edit<R>(
        &self,
        scope_boxes: Option<&[String]>,
        f: impl FnOnce(&nv_model::yrs::Doc, Option<nv_model::yrs::Origin>) -> Result<R, PrintoutError>,
    ) -> Result<R, PrintoutError> {
        if self.is_closed() {
            return Err(PrintoutError::Closed);
        }
        let mut guard = self.ink_undo.lock().unwrap();
        let mgr = guard.get_or_insert_with(|| {
            crate::ink::new_ink_undo(self.doc(), self.page_undo.seq.clone())
        });
        for id in scope_boxes.unwrap_or_default() {
            let frag = self
                .doc()
                .get_or_insert_xml_fragment(nv_model::page::box_field(id));
            mgr.expand_scope(self.doc(), &frag);
        }
        f(self.doc(), Some(crate::boxes::geom_origin()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_page_has_no_printouts() {
        let doc = nv_model::new_doc();
        use nv_model::yrs::{ReadTxn, StateVector, Transact};
        let update = doc
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        assert!(read_printouts(update).unwrap().is_empty());
    }

    const FILE: &str = "/uploads/0123456789abcdef0123456789abcdef.pdf";
    const SRC: &str = "/uploads/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png";

    #[test]
    fn layout_is_real_size() {
        let r = layout_printout(
            vec![
                PrintoutSize {
                    pw: 612.0,
                    ph: 792.0,
                },
                PrintoutSize {
                    pw: 595.0,
                    ph: 842.0,
                },
            ],
            0.0,
            200.0,
        );
        assert_eq!(
            r[0],
            PrintoutRect {
                x: 0.0,
                y: 232.0,
                w: 816.0,
                h: 1056.0
            }
        );
        assert_eq!(
            (r[1].y, r[1].w, r[1].h),
            (232.0 + 1056.0 + 16.0, 793.0, 1123.0)
        );
        assert_eq!(max_printout_pages(), 50);
        assert_eq!(new_printout_set_id().len(), 16);
    }

    /// Insert, lock and remove are each one step of the page's undo manager (the box origin),
    /// and undoing a blank-page insert brings the empty box back.
    #[test]
    fn insert_lock_remove_are_undo_steps() {
        use nv_model::yrs::Transact;
        let doc = nv_model::new_doc();
        let seq = std::sync::Arc::new(nv_editor::bind::PageSeq::default());
        let mut mgr = crate::ink::new_ink_undo(&doc, seq);
        let o = || Some(crate::boxes::geom_origin());
        nv_model::boxes::create_box_with(&doc, o(), "b1", 0.0, 0.0, 600.0, 1.0).unwrap();
        mgr.reset();
        let set = new_printout_set_id();
        let pages: Vec<PrintoutPage> = (1..=2)
            .map(|n| {
                entry(NewPrintoutPage {
                    set: set.clone(),
                    file: FILE.into(),
                    name: "form.pdf".into(),
                    page: n,
                    pages: 2,
                    src: SRC.into(),
                    x: 0.0,
                    y: 300.0 + f64::from(n - 1) * 1072.0,
                    w: 816.0,
                    h: 1056.0,
                    pw: 612.0,
                    ph: 792.0,
                })
            })
            .collect();
        let r = model::insert_printout_pages(&doc, o(), &pages, crate::boxes::new_box_id).unwrap();
        assert!(r.blank);
        assert_eq!(r.removed_boxes, ["b1"]);
        let p = model::printouts(&doc);
        assert_eq!((p.len(), p[0].y), (2, 32.0));
        assert!(nv_model::page::box_geoms(&doc.transact()).is_empty());

        assert_eq!(model::set_printout_locked_with(&doc, o(), &set, false), 2);
        assert_eq!(model::remove_printout_set_with(&doc, o(), &set), 2);
        assert!(model::printouts(&doc).is_empty());

        assert!(mgr.undo_blocking()); // remove
        assert_eq!(model::printouts(&doc).len(), 2);
        assert!(model::printouts(&doc).iter().all(|p| !p.locked));
        assert!(mgr.undo_blocking()); // unlock
        assert!(model::printouts(&doc).iter().all(|p| p.locked));
        assert!(mgr.undo_blocking()); // insert: printouts gone, the box back
        assert!(model::printouts(&doc).is_empty());
        let boxes = nv_model::page::box_geoms(&doc.transact());
        assert_eq!(boxes.len(), 1);
        assert_eq!(boxes[0].id, "b1");
    }
}
