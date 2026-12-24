//! One undo for a whole page, like the web's `src/editor/pageUndo.ts`: `LivePage::undo` takes
//! back this client's most recent change on the page, whichever history holds it.
//!
//! - Box geometry and ink are one yrs `UndoManager` on the page (`ink.rs`, `new_ink_undo`), as
//!   the web's `canvasUndo.ts`.
//! - The text of a box is the engine's own undo of the `EditorSession` opened live on it.
//!
//! Each step of each history is stamped with a number from one page-wide counter (`PageSeq`),
//! when it is made and again when an undo or redo moves it to the other stack. Undo and redo pick
//! the history whose top step is newest. A new change anywhere makes every earlier redo step
//! stale (`PageSeq::redo_live`), so redo only offers what was undone after the last change.
//!
//! A box's text history lives in its session, so it ends with the session: when the app lets go
//! of the `EditorSession` (the box's editor closes), its text steps leave the page's undo. The
//! web keeps them on the page; here the geometry and ink steps stay, the text ones do not.

use std::sync::{Arc, Mutex, Weak};

use nv_editor::bind::PageSeq;

use crate::editor_session::EditorSession;
use crate::LivePage;

/// Why a page undo call failed.
#[derive(Debug, Clone, PartialEq, uniffi::Error)]
pub enum PageUndoError {
    /// `close()` was called on the page: edits aren't sent any more, so none are made.
    Closed,
}

impl std::fmt::Display for PageUndoError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "the page is closed")
    }
}
impl std::error::Error for PageUndoError {}

/// The page's stamp counter and the text sessions open live on it.
#[derive(Default)]
pub(crate) struct PageUndo {
    pub seq: Arc<PageSeq>,
    sessions: Mutex<Vec<Weak<EditorSession>>>,
    links: Mutex<Vec<Link>>,
}

/// Edits in several boxes that undo and redo together (`LivePage::link_undo_steps`): one
/// block moved between boxes is a take in one box and an insert in another.
struct Link {
    /// In edit order, with the stamp of each member's step in the stack it is in now.
    members: Vec<(Weak<EditorSession>, u64)>,
    /// The steps are on the redo stacks.
    undone: bool,
}

/// How many links are kept (the oldest go first).
const MAX_LINKS: usize = 64;

/// Stamps of `sessions`' steps as they must be on top of each one's stack: per session its own
/// members in edit order (undo) or reverse (redo).
fn tails_match(members: &[(Arc<EditorSession>, u64)], undo: bool) -> bool {
    members.iter().enumerate().all(|(i, (s, _))| {
        // The members of this session, in edit order, up to and including this one.
        let mine: Vec<u64> = members
            .iter()
            .filter(|(o, _)| Arc::ptr_eq(o, s))
            .map(|(_, st)| *st)
            .collect();
        let first_of_session = members.iter().position(|(o, _)| Arc::ptr_eq(o, s)) == Some(i);
        if !first_of_session {
            return true;
        }
        let stamps = s.page_stamps(undo);
        let want: Vec<u64> = if undo {
            mine
        } else {
            mine.into_iter().rev().collect()
        };
        stamps.len() >= want.len() && stamps[stamps.len() - want.len()..] == want[..]
    })
}

impl PageUndo {
    pub fn register(&self, s: &Arc<EditorSession>) {
        let mut v = self.sessions.lock().unwrap();
        v.retain(|w| w.strong_count() > 0);
        v.push(Arc::downgrade(s));
    }

    fn live(&self) -> Vec<Arc<EditorSession>> {
        let mut v = self.sessions.lock().unwrap();
        v.retain(|w| w.strong_count() > 0);
        v.iter().filter_map(Weak::upgrade).collect()
    }
}

enum Pick {
    Geom,
    Text(Arc<EditorSession>),
}

impl LivePage {
    /// The history whose top undo (or redo) step is newest, with its stamp.
    fn page_pick(&self, undo: bool) -> Option<(u64, Pick)> {
        let mut best = self.ink_undo.lock().unwrap().as_ref().and_then(|m| {
            let item = if undo {
                m.undo_stack().last()
            } else {
                m.redo_stack().last()
            }?;
            let s = *item.meta();
            (undo || self.page_undo.seq.redo_live(s)).then_some((s, Pick::Geom))
        });
        for s in self.page_undo.live() {
            if let Some(seq) = s.page_top(undo) {
                if best.as_ref().is_none_or(|(b, _)| seq > *b) {
                    best = Some((seq, Pick::Text(s)));
                }
            }
        }
        best
    }

    /// If the step on top (`seq` in `s`) belongs to a link, undo (or redo) every step of the
    /// link, newest first (oldest first for redo), and say so. `None`: not linked, or the link
    /// no longer matches the stacks (typing or undo in between), which drops it.
    fn linked_step(&self, s: &Arc<EditorSession>, seq: u64, undo: bool) -> Option<bool> {
        let mut links = self.page_undo.links.lock().unwrap();
        links.retain(|l| l.members.iter().all(|(w, _)| w.strong_count() > 0));
        let i = links.iter().position(|l| {
            l.undone != undo && {
                let key = if undo {
                    l.members.last()
                } else {
                    l.members.first()
                };
                key.is_some_and(|(w, st)| {
                    *st == seq && w.upgrade().is_some_and(|m| Arc::ptr_eq(&m, s))
                })
            }
        })?;
        let members: Vec<(Arc<EditorSession>, u64)> = links[i]
            .members
            .iter()
            .filter_map(|(w, st)| w.upgrade().map(|m| (m, *st)))
            .collect();
        if !tails_match(&members, undo) {
            links.remove(i);
            return None;
        }
        let order: Vec<usize> = if undo {
            (0..members.len()).rev().collect()
        } else {
            (0..members.len()).collect()
        };
        let mut changed = false;
        for k in order {
            let (m, _) = &members[k];
            let did = if undo { m.undo() } else { m.redo() };
            changed |= did;
            if !did {
                // Part of the link went through: it cannot be replayed as one step.
                links.remove(i);
                return Some(changed);
            }
            // The step now sits on the other stack, with a new stamp.
            if let Some(st) = m.page_top(!undo) {
                links[i].members[k].1 = st;
            }
        }
        links[i].undone = undo;
        Some(changed)
    }

    fn page_step(&self, undo: bool) -> Result<bool, PageUndoError> {
        if self.is_closed() {
            return Err(PageUndoError::Closed);
        }
        Ok(match self.page_pick(undo) {
            None => false,
            Some((seq, Pick::Text(s))) => {
                if let Some(done) = self.linked_step(&s, seq, undo) {
                    return Ok(done);
                }
                if undo {
                    s.undo()
                } else {
                    s.redo()
                }
            }
            Some((_, Pick::Geom)) => {
                let mut guard = self.ink_undo.lock().unwrap();
                match guard.as_mut() {
                    Some(m) if undo => m.undo_blocking(),
                    Some(m) => m.redo_blocking(),
                    None => false,
                }
            }
        })
    }
}

#[uniffi::export]
impl LivePage {
    /// Undo this client's most recent change on the page, whichever it was: a box created,
    /// moved, resized, brought to front or deleted (a deleted box comes back with its text), an
    /// ink gesture, or the text of a box whose `EditorSession` is open (`open_live`; the caret
    /// comes back there). Others' changes are never undone. The result is an ordinary local
    /// edit, sent like any other, and is not reported through `on_change`: re-read
    /// `ink_strokes()`, `info()` and the open sessions' `view_render()` afterwards. False when
    /// there is nothing to undo.
    pub fn undo(&self) -> Result<bool, PageUndoError> {
        self.page_step(true)
    }

    /// A number from the page's undo counter, for a step the app keeps outside the page (a
    /// batch task change), so it can be ordered with the page's own steps (`undo_stamp`).
    /// `new_change`: the app made a new change, so every earlier redo step is stale and later
    /// typing is its own step. False: that step was undone or redone and moved to the other
    /// stack.
    pub fn mark_undo_step(&self, new_change: bool) -> u64 {
        if new_change {
            for s in self.page_undo.live() {
                s.stop_page_capture();
            }
        }
        self.page_undo.seq.stamp(new_change)
    }

    /// The number of the step `undo` (or, `redo`, `redo`) would take. The app's own step goes
    /// first when its number is larger. None: the page has nothing to take.
    pub fn undo_stamp(&self, redo: bool) -> Option<u64> {
        self.page_pick(!redo).map(|p| p.0)
    }

    /// Whether the app's redo step numbered `stamp` still stands (no new change since).
    pub fn redo_stands(&self, stamp: u64) -> bool {
        self.page_undo.seq.redo_live(stamp)
    }

    /// Redo what `undo` undid. A new change anywhere (text, ink, boxes) drops the redo steps.
    pub fn redo(&self) -> Result<bool, PageUndoError> {
        self.page_step(false)
    }

    /// Make the newest edits of `sessions` (given in the order they were made, each session once
    /// per edit; all opened live on this page) one step for `undo` and `redo` of the page: a
    /// block moved from one box to another is `take_block` in the first box then
    /// `insert_block_at` in the second, and `link_undo_steps([first, second])` right after makes
    /// them undo together (and redo together). Call it straight after the last edit, before
    /// anything else changes these boxes; typing in one of them or undoing a session's own
    /// history (`EditorSession::undo`) afterwards drops the link and the steps undo one by one.
    /// False (nothing linked) when a session is not open on this page, there are fewer than two
    /// edits or a session has fewer undo steps than edits listed.
    pub fn link_undo_steps(&self, sessions: Vec<Arc<EditorSession>>) -> bool {
        if sessions.len() < 2 || self.is_closed() {
            return false;
        }
        let live = self.page_undo.live();
        if !sessions
            .iter()
            .all(|s| live.iter().any(|l| Arc::ptr_eq(l, s)))
        {
            return false;
        }
        let mut members = Vec::new();
        for (i, s) in sessions.iter().enumerate() {
            let count = sessions.iter().filter(|o| Arc::ptr_eq(o, s)).count();
            let occ = sessions[..i].iter().filter(|o| Arc::ptr_eq(o, s)).count();
            let stamps = s.page_stamps(true);
            if stamps.len() < count {
                return false;
            }
            members.push((Arc::downgrade(s), stamps[stamps.len() - count + occ]));
        }
        let mut links = self.page_undo.links.lock().unwrap();
        links.push(Link {
            members,
            undone: false,
        });
        if links.len() > MAX_LINKS {
            links.remove(0);
        }
        true
    }

    /// Whether `undo` would change something (for the ribbon button).
    pub fn can_undo(&self) -> bool {
        !self.is_closed() && self.page_pick(true).is_some()
    }

    /// Whether `redo` would change something.
    pub fn can_redo(&self) -> bool {
        !self.is_closed() && self.page_pick(false).is_some()
    }
}
