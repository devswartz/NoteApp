//! Browser-style Back / Forward through the places a window has shown (pages, sections,
//! notebooks, task views, Settings). One object per window, in memory only; the Apple and
//! Windows apps share it so both behave the same.
//!
//! The app calls [`NavHistory::visit`] with the place it shows whenever that may have
//! changed (visiting the current place again does nothing, so it is safe to call on every
//! redraw). A new place after going back drops the places ahead, like a browser.
//! [`NavHistory::go`] skips places the app lists as gone (deleted, or no longer shared with
//! this person) without forgetting them: a tree that is still loading brings them back.

use std::sync::Mutex;

/// The most places kept; the oldest go first.
const CAPACITY: usize = 100;

/// What kind of place it is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum NavKind {
    /// `id` is the page.
    Page,
    /// `id` is the section (shown without a page).
    Section,
    /// `id` is the notebook, or empty for the list of notebooks.
    Notebook,
    /// `id` is the task view's name.
    Tasks,
    /// The calendar (`id` empty).
    Calendar,
    /// Settings (`id` empty).
    Settings,
}

/// One place. Two places are the same when their kind and id are; `notebook` is only
/// what to show around it when going back there.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct NavPlace {
    pub kind: NavKind,
    pub id: String,
    /// The notebook open with it, when known.
    pub notebook: Option<String>,
}

impl NavPlace {
    fn same(&self, other: &NavPlace) -> bool {
        self.kind == other.kind && self.id == other.id
    }
}

#[derive(Default)]
struct State {
    places: Vec<NavPlace>,
    /// The place shown; meaningless while `places` is empty.
    at: usize,
}

impl State {
    /// The index Back (or Forward) would land on: the nearest place that is not gone and is
    /// not the one already shown. `current` is `None` when the app shows something it does
    /// not record (a page in the trash): Back then returns to the last recorded place.
    fn target(&self, back: bool, current: Option<&NavPlace>, gone: &[NavPlace]) -> Option<usize> {
        if self.places.is_empty() {
            return None;
        }
        let usable = |i: &usize| {
            let p = &self.places[*i];
            !gone.iter().any(|g| g.same(p)) && !current.is_some_and(|c| c.same(p))
        };
        if back {
            let end = if current.is_none() {
                self.at + 1
            } else {
                self.at
            };
            (0..end).rev().find(usable)
        } else {
            (self.at + 1..self.places.len()).find(usable)
        }
    }
}

/// A window's Back / Forward history.
#[derive(Default, uniffi::Object)]
pub struct NavHistory {
    state: Mutex<State>,
}

impl NavHistory {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

#[uniffi::export]
impl NavHistory {
    #[uniffi::constructor]
    pub fn new() -> std::sync::Arc<Self> {
        Default::default()
    }

    /// The window now shows `place`.
    pub fn visit(&self, place: NavPlace) {
        let mut s = self.state();
        let at = s.at;
        if let Some(shown) = s.places.get_mut(at) {
            if shown.same(&place) {
                // The notebook can follow a moment after the page does.
                if place.notebook.is_some() {
                    shown.notebook = place.notebook;
                }
                return;
            }
            s.places.truncate(at + 1);
        }
        s.places.push(place);
        if s.places.len() > CAPACITY {
            s.places.remove(0);
        }
        s.at = s.places.len() - 1;
    }

    /// Every place held, oldest first: the app picks out the ones that are gone.
    pub fn places(&self) -> Vec<NavPlace> {
        self.state().places.clone()
    }

    /// Whether the Back button (`back`) or the Forward button has somewhere to go.
    pub fn can_go(&self, back: bool, current: Option<NavPlace>, gone: Vec<NavPlace>) -> bool {
        self.state().target(back, current.as_ref(), &gone).is_some()
    }

    /// Goes back or forward and returns the place to show, or `None` (nothing moves).
    pub fn go(
        &self,
        back: bool,
        current: Option<NavPlace>,
        gone: Vec<NavPlace>,
    ) -> Option<NavPlace> {
        let mut s = self.state();
        let to = s.target(back, current.as_ref(), &gone)?;
        s.at = to;
        Some(s.places[to].clone())
    }

    /// An id changed (something made offline got its server id).
    pub fn rename(&self, old: String, new: String) {
        for p in self.state().places.iter_mut() {
            if p.id == old {
                p.id = new.clone();
            }
            if p.notebook.as_ref() == Some(&old) {
                p.notebook = Some(new.clone());
            }
        }
    }

    /// Forgets everything (signing out, or another account).
    pub fn clear(&self) {
        *self.state() = State::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(id: &str) -> NavPlace {
        NavPlace {
            kind: NavKind::Page,
            id: id.into(),
            notebook: None,
        }
    }

    fn history(ids: &[&str]) -> std::sync::Arc<NavHistory> {
        let h = NavHistory::new();
        for id in ids {
            h.visit(page(id));
        }
        h
    }

    fn back(h: &NavHistory, current: &str) -> Option<String> {
        h.go(true, Some(page(current)), vec![]).map(|p| p.id)
    }

    fn forward(h: &NavHistory, current: &str) -> Option<String> {
        h.go(false, Some(page(current)), vec![]).map(|p| p.id)
    }

    #[test]
    fn empty_and_first_place_go_nowhere() {
        let h = NavHistory::new();
        assert!(!h.can_go(true, None, vec![]));
        assert!(!h.can_go(false, None, vec![]));
        h.visit(page("a"));
        assert!(!h.can_go(true, Some(page("a")), vec![]));
        assert!(!h.can_go(false, Some(page("a")), vec![]));
    }

    #[test]
    fn back_and_forward_like_a_browser() {
        let h = history(&["a", "b", "c"]);
        assert_eq!(back(&h, "c").as_deref(), Some("b"));
        // the app shows it and reports it: nothing is pushed, so Forward still works
        h.visit(page("b"));
        assert_eq!(back(&h, "b").as_deref(), Some("a"));
        assert_eq!(back(&h, "a"), None);
        assert_eq!(forward(&h, "a").as_deref(), Some("b"));
        assert_eq!(forward(&h, "b").as_deref(), Some("c"));
        assert_eq!(forward(&h, "c"), None);
    }

    #[test]
    fn a_new_place_after_back_drops_what_was_ahead() {
        let h = history(&["a", "b", "c"]);
        back(&h, "c");
        h.visit(page("d"));
        assert!(!h.can_go(false, Some(page("d")), vec![]));
        assert_eq!(back(&h, "d").as_deref(), Some("b"));
    }

    #[test]
    fn visiting_the_same_place_again_only_refreshes_its_notebook() {
        let h = history(&["a", "b"]);
        back(&h, "b");
        h.visit(NavPlace {
            notebook: Some("n".into()),
            ..page("a")
        });
        h.visit(page("a"));
        assert_eq!(h.places().len(), 2);
        assert_eq!(h.places()[0].notebook.as_deref(), Some("n"));
        assert!(h.can_go(false, Some(page("a")), vec![]));
    }

    #[test]
    fn gone_places_are_skipped_and_kept() {
        let h = history(&["a", "b", "a", "c"]);
        let gone = vec![page("b")];
        assert_eq!(
            h.go(true, Some(page("c")), gone.clone()).map(|p| p.id),
            Some("a".into())
        );
        // the only place further back is b (gone) then a, which is already shown
        assert!(!h.can_go(true, Some(page("a")), gone.clone()));
        assert!(h.can_go(true, Some(page("a")), vec![]));
        assert_eq!(h.places().len(), 4);
        assert!(!h.can_go(false, Some(page("a")), vec![page("c")]));
    }

    #[test]
    fn from_an_unrecorded_place_back_returns_to_the_last_one() {
        let h = history(&["a", "b"]);
        assert_eq!(h.go(true, None, vec![]).map(|p| p.id), Some("b".into()));
    }

    #[test]
    fn rename_and_clear() {
        let h = history(&["local-1", "b"]);
        h.rename("local-1".into(), "server-1".into());
        assert_eq!(back(&h, "b").as_deref(), Some("server-1"));
        h.clear();
        assert!(h.places().is_empty());
    }

    #[test]
    fn the_oldest_places_go_first() {
        let h = NavHistory::new();
        for i in 0..CAPACITY + 5 {
            h.visit(page(&i.to_string()));
        }
        assert_eq!(h.places().len(), CAPACITY);
        assert_eq!(h.places()[0].id, "5");
    }
}
