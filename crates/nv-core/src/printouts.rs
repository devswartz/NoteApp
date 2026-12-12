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
