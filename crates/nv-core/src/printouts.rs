//! PDF printouts for the native apps (docs/design/pdf-printout.md): the pages of a PDF placed on
//! a canvas page as images (`nv_model::printout`). The apps draw each page's `src` image (a stored
//! upload path; sign it like any image) under the boxes and the ink, lazily, and show a chip over
//! each set's first page linking to `file`.

use crate::client::LivePage;
use crate::CoreError;
use nv_model::printout::{self as model, PrintoutPage};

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
    /// edit. Answers whether anything changed.
    pub fn set_printout_locked(&self, set: String, locked: bool) -> bool {
        !self.is_closed() && model::set_printout_locked(self.doc(), &set, locked) > 0
    }
}

/// One rendered page of a PDF being inserted: its uploaded image and its size as displayed.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct PrintoutSheet {
    /// `/uploads/<id>.png|.jpg` (what `upload_file` answered for the rendered page).
    pub src: String,
    /// Page size as displayed (rotation applied), PDF points.
    pub pw: f64,
    pub ph: f64,
}

/// What `insert_printout` did.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct PrintoutInserted {
    /// The new set's id (lock, move and remove go by it).
    pub set: String,
    /// Where its header chip starts (page px); the first page is 32 px below.
    pub top: f64,
    /// The page was blank: its empty boxes went and the printout sits at the top.
    pub replaced_blank: bool,
}

/// The core's limit on pages per insert (the web's `MAX_PRINTOUT_PAGES`): render at most this many.
#[uniffi::export]
pub fn max_printout_pages() -> u32 {
    model::MAX_PRINTOUT_PAGES as u32
}

#[uniffi::export]
impl LivePage {
    /// Place a PDF's rendered pages on the page as one printout set, locked, in one undo step
    /// (docs/design/pdf-printout.md). `file` is the uploaded original (`/uploads/<id>.pdf`),
    /// `name` its file name, `sheets` the uploaded page images in order (at most
    /// `max_printout_pages`). `below`: the bottom of what the app shows on the page (boxes as
    /// measured, ink), page px; the set goes 24 px under it and under any printout already
    /// there. A page holding only empty boxes loses them and the printout goes at the top, as on
    /// the web. Paths that aren't stored uploads are refused (`Invalid`).
    pub fn insert_printout(
        &self,
        file: String,
        name: String,
        sheets: Vec<PrintoutSheet>,
        below: f64,
    ) -> Result<PrintoutInserted, crate::BoxError> {
        let bad = |m: &str| crate::BoxError::Invalid { message: m.into() };
        if sheets.is_empty() {
            return Err(bad("a printout needs at least one page"));
        }
        if !model::is_upload_path(&file) || sheets.iter().any(|s| !model::is_upload_path(&s.src)) {
            return Err(bad("printout files must be stored uploads"));
        }
        if !below.is_finite()
            || sheets
                .iter()
                .any(|s| !(s.pw.is_finite() && s.ph.is_finite() && s.pw > 0.0 && s.ph > 0.0))
        {
            return Err(bad("printout sizes must be positive numbers"));
        }
        let sheets: Vec<PrintoutSheet> =
            sheets.into_iter().take(model::MAX_PRINTOUT_PAGES).collect();
        let name = if name.trim().is_empty() {
            "document.pdf".to_string()
        } else {
            name.chars().take(200).collect()
        };
        self.printout_edit(|doc, origin| {
            let blank = model::blank_boxes(doc);
            let top = if blank.is_some() {
                0.0
            } else {
                let printed = model::printout_extent(&model::printouts(doc)).1;
                let bottom = below.max(printed).max(0.0);
                if bottom > 0.0 {
                    (bottom + 24.0).round()
                } else {
                    0.0
                }
            };
            let set = crate::boxes::new_box_id();
            let sizes: Vec<(f64, f64)> = sheets.iter().map(|s| (s.pw, s.ph)).collect();
            let total = sheets.len() as u32;
            let pages: Vec<PrintoutPage> = model::layout_printout(&sizes, 0.0, top)
                .into_iter()
                .zip(&sheets)
                .enumerate()
                .map(|(i, ((x, y, w, h), s))| PrintoutPage {
                    id: crate::boxes::new_box_id(),
                    set: set.clone(),
                    file: file.clone(),
                    name: name.clone(),
                    page: i as u32 + 1,
                    pages: total,
                    src: s.src.clone(),
                    x,
                    y,
                    w,
                    h,
                    pw: s.pw,
                    ph: s.ph,
                    locked: true,
                })
                .collect();
            model::add_printout_pages(doc, origin, &pages, blank.as_deref().unwrap_or(&[]));
            PrintoutInserted {
                set,
                top,
                replaced_blank: blank.is_some_and(|b| !b.is_empty()),
            }
        })
    }

    /// Move every page of a set by (`dx`, `dy`) page px (an unlocked printout dragged), one undo
    /// step. Answers whether anything moved.
    pub fn move_printout(&self, set: String, dx: f64, dy: f64) -> bool {
        if !(dx.is_finite() && dy.is_finite()) {
            return false;
        }
        self.printout_edit(|doc, o| model::move_printout_set(doc, o, &set, dx, dy) > 0)
            .unwrap_or(false)
    }

    /// Remove a printout (every page of `set`; its uploads stay), one undo step. Answers whether
    /// anything went.
    pub fn remove_printout(&self, set: String) -> bool {
        self.printout_edit(|doc, o| model::remove_printout_set(doc, o, &set) > 0)
            .unwrap_or(false)
    }
}

impl LivePage {
    /// A printout edit recorded in the page's undo (the same history as boxes and ink).
    fn printout_edit<R>(
        &self,
        f: impl FnOnce(&nv_model::yrs::Doc, Option<nv_model::yrs::Origin>) -> R,
    ) -> Result<R, crate::BoxError> {
        if self.is_closed() {
            return Err(crate::BoxError::Closed);
        }
        let mut guard = self.ink_undo.lock().unwrap();
        guard.get_or_insert_with(|| {
            crate::ink::new_ink_undo(self.doc(), self.page_undo.seq.clone())
        });
        Ok(f(self.doc(), Some(crate::boxes::geom_origin())))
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
}
