//! Who a task names: its assignee, and who assigned it. One lookup for every app, the same as
//! the web's `useTaskPerson` (`src/components/TaskControls.tsx`):
//!
//! 1. the members of the **task's own workspace** (`GET /workspaces/:id/members`), when this
//!    account is a member of it;
//! 2. the people who can open the **task's page** (`GET /pages/:id/people`), asked for only when
//!    step 1 leaves someone unnamed and the task is on a page. This names a person the page is
//!    shared with, and names the page's people for a viewer who only holds a page share.
//!
//! The signed-in user is found by the same lookup. Only when neither list is on this device (a
//! first start without the network) is the user's own name taken from the sign-in.
//!
//! **Nothing is revealed that the server did not give.** An id neither list has stays unnamed:
//! the apps then show the neutral "Assigned to someone else" / "Someone else" state, with no
//! name, initials, colour or email. That happens for a page guest looking at a task assigned to
//! a member who cannot open the page, and for a completed task of someone who has left the
//! workspace. No other request is made for such an id.
//!
//! **Caching.** Each list is kept in memory and, with a store, on the device (id, name and
//! colour only; cleared with the rest of the account's copies on sign-out). A list is asked for
//! again when it is older than `FRESH_FOR`; `cached_task_people` never asks. **Offline** the last
//! stored lists answer, and a list that could not be fetched is not asked for again for
//! `RETRY_AFTER`, so a page of tasks costs one short try, not one per task. A list the server
//! refuses (403/404: not a member, or the page can no longer be opened) is forgotten, on the
//! device too.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use nv_api::ApiError;
use serde::{Deserialize, Serialize};

use crate::{Core, CoreError};

/// A list is asked for again when it is older than this.
const FRESH_FOR: Duration = Duration::from_secs(60);
/// After a fetch that got no answer, the same list is not tried again for this long.
const RETRY_AFTER: Duration = Duration::from_secs(15);

/// A person a task names, as this viewer is given them: for showing, not for picking.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, uniffi::Record)]
pub struct TaskPerson {
    pub id: String,
    pub name: String,
    /// #rrggbb, the colour of their avatar.
    pub color: String,
}

#[derive(Default)]
struct List {
    people: Vec<TaskPerson>,
    /// When the server last answered for this list in this session (None: from the store only).
    fetched: Option<Instant>,
    /// When a fetch last got no answer.
    failed: Option<Instant>,
}

/// The Core's lists of people, by `ws:<workspace id>` and `page:<page id>`.
pub(crate) struct PeopleState {
    lists: Mutex<HashMap<String, List>>,
    /// Held while lists are fetched: one caller asks, the others find the answer.
    loading: Mutex<()>,
    fresh_for: Mutex<Duration>,
}

impl Default for PeopleState {
    fn default() -> Self {
        PeopleState {
            lists: Mutex::default(),
            loading: Mutex::default(),
            fresh_for: Mutex::new(FRESH_FOR),
        }
    }
}

impl PeopleState {
    pub(crate) fn clear(&self) {
        self.lists.lock().unwrap_or_else(|e| e.into_inner()).clear();
    }
}

fn ws_key(workspace_id: &str) -> String {
    format!("ws:{workspace_id}")
}

fn page_key(page_id: &str) -> String {
    format!("page:{page_id}")
}

/// The store's name for a list (`Store::app_value`: cleared on sign-out and for another account).
fn stored_name(key: &str) -> String {
    format!("people:{key}")
}

fn refused(e: &ApiError) -> bool {
    matches!(e, ApiError::Http { status, .. } if *status == 403 || *status == 404)
}

impl Core {
    /// This list as kept in memory, or else as stored on the device (and now in memory too).
    fn people_list(&self, key: &str) -> Vec<TaskPerson> {
        let mut lists = self.people.lists.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(l) = lists.get(key) {
            return l.people.clone();
        }
        let stored: Vec<TaskPerson> = self
            .store
            .as_ref()
            .filter(|s| !s.account_in_doubt())
            .and_then(|s| s.app_value(&stored_name(key)).ok().flatten())
            .and_then(|json| serde_json::from_str(&json).ok())
            .unwrap_or_default();
        lists.entry(key.to_string()).or_default().people = stored.clone();
        stored
    }

    /// Keep a list the server just sent (replacing what was kept), or forget one it refused.
    fn keep_people(&self, key: &str, people: Option<Vec<TaskPerson>>) {
        if let Some(store) = &self.store {
            let json = people
                .as_ref()
                .filter(|p| !p.is_empty())
                .and_then(|p| serde_json::to_string(p).ok());
            let _ = store.set_app_value(&stored_name(key), json.as_deref());
        }
        let mut lists = self.people.lists.lock().unwrap_or_else(|e| e.into_inner());
        lists.insert(
            key.to_string(),
            List {
                people: people.unwrap_or_default(),
                fetched: Some(Instant::now()),
                failed: None,
            },
        );
    }

    /// Whether a list should be asked for now: not fresh, and not just failed.
    fn people_due(&self, key: &str) -> bool {
        let fresh_for = *self
            .people
            .fresh_for
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let lists = self.people.lists.lock().unwrap_or_else(|e| e.into_inner());
        match lists.get(key) {
            None => true,
            Some(l) => {
                l.fetched.is_none_or(|t| t.elapsed() >= fresh_for)
                    && l.failed.is_none_or(|t| t.elapsed() >= RETRY_AFTER)
            }
        }
    }

    fn people_failed(&self, key: &str) {
        // What the device stored is in memory first: the note below must not stand in for it.
        self.people_list(key);
        self.people
            .lists
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(key.to_string())
            .or_default()
            .failed = Some(Instant::now());
    }

    /// One fetch of a list, kept, forgotten or left as it was by the answer.
    fn load_people(&self, key: &str, fetch: impl FnOnce() -> Result<Vec<TaskPerson>, ApiError>) {
        match fetch() {
            Ok(people) => self.keep_people(key, Some(people)),
            Err(e) if refused(&e) => self.keep_people(key, None),
            // No answer, or one that says nothing about the list: what is kept stays.
            Err(_) => self.people_failed(key),
        }
    }

    /// False only when the stored workspace list is known and does not have the workspace: the
    /// member list is for members, so it is not asked for (as the web does not).
    fn may_be_member(&self, workspace_id: &str) -> bool {
        let known = self
            .store
            .as_ref()
            .filter(|s| !s.account_in_doubt())
            .and_then(|s| s.workspaces().ok().flatten());
        known.is_none_or(|ws| ws.iter().any(|w| w.id == workspace_id))
    }

    /// The members `Core::members` just read are the freshest list there is: keep them.
    pub(crate) fn note_members(&self, workspace_id: &str, members: &[nv_api::Member]) {
        self.keep_people(
            &ws_key(workspace_id),
            Some(members.iter().map(person).collect()),
        );
    }

    fn named(
        &self,
        workspace_id: &str,
        page_id: Option<&str>,
        user_ids: &[String],
        me_too: bool,
    ) -> Vec<TaskPerson> {
        let members = self.people_list(&ws_key(workspace_id));
        let page = page_id
            .map(|p| self.people_list(&page_key(p)))
            .unwrap_or_default();
        let me = if me_too { self.api.user() } else { None };
        let mut out: Vec<TaskPerson> = Vec::new();
        for id in user_ids {
            if id.is_empty() || out.iter().any(|p| &p.id == id) {
                continue;
            }
            let found = members
                .iter()
                .chain(page.iter())
                .find(|p| &p.id == id)
                .cloned()
                .or_else(|| {
                    me.as_ref().filter(|u| &u.id == id).map(|u| TaskPerson {
                        id: u.id.clone(),
                        name: u.name.clone(),
                        color: u.color.clone(),
                    })
                });
            out.extend(found);
        }
        out
    }

    /// How long a fetched list counts as fresh (default one minute). Not exported over uniffi;
    /// for tests.
    pub fn set_task_people_fresh_for(&self, fresh_for: Duration) {
        *self
            .people
            .fresh_for
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = fresh_for;
    }
}

fn person(m: &nv_api::Member) -> TaskPerson {
    TaskPerson {
        id: m.id.clone(),
        name: m.name.clone(),
        color: m.color.clone(),
    }
}

#[uniffi::export]
impl Core {
    /// The people among `user_ids` this viewer can be given a name for, on a task of
    /// `workspace_id` that is on `page_id` (none: a task on no page): the workspace's members,
    /// then the people who can open the page. Blocking: asks the server for a list that is not
    /// fresh, the page's people only when the members leave someone unnamed. Never fails: without
    /// the network it answers from what this device has (see the module notes).
    ///
    /// An id that is **not** in the answer has no name this viewer may see. Show "Assigned to
    /// someone else" / "Someone else" for it, never "Unassigned", and no name, initials, colour
    /// or email from anywhere else.
    pub fn task_people(
        &self,
        workspace_id: String,
        page_id: Option<String>,
        user_ids: Vec<String>,
    ) -> Vec<TaskPerson> {
        let page_id = page_id.filter(|p| !p.is_empty());
        if user_ids.iter().all(|id| id.is_empty()) {
            return Vec::new();
        }
        {
            let _one = self
                .people
                .loading
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let ws = ws_key(&workspace_id);
            if self.people_due(&ws) {
                if self.may_be_member(&workspace_id) {
                    self.load_people(&ws, || {
                        Ok(self
                            .api
                            .members(&workspace_id)?
                            .iter()
                            .map(person)
                            .collect())
                    });
                } else {
                    self.keep_people(&ws, None);
                }
            }
            if let Some(page) = &page_id {
                let mut asked: Vec<&String> = user_ids.iter().filter(|id| !id.is_empty()).collect();
                asked.sort();
                asked.dedup();
                let unnamed = self.named(&workspace_id, None, &user_ids, false).len() < asked.len();
                let key = page_key(page);
                if unnamed && self.people_due(&key) {
                    self.load_people(&key, || {
                        Ok(self
                            .api
                            .page_people(page)?
                            .into_iter()
                            .map(|p| TaskPerson {
                                id: p.id,
                                name: p.name,
                                color: p.color,
                            })
                            .collect())
                    });
                }
            }
        }
        self.named(&workspace_id, page_id.as_deref(), &user_ids, true)
    }

    /// `task_people` from what this device already has (local, instant): the lists in memory,
    /// else the stored ones. For drawing before, and without, the network.
    pub fn cached_task_people(
        &self,
        workspace_id: String,
        page_id: Option<String>,
        user_ids: Vec<String>,
    ) -> Vec<TaskPerson> {
        let page_id = page_id.filter(|p| !p.is_empty());
        self.named(&workspace_id, page_id.as_deref(), &user_ids, true)
    }

    /// `task_people` for one person: who `user_id` is on a task, or none when this viewer is not
    /// given a name ("someone else"). Blocking.
    pub fn task_person(
        &self,
        workspace_id: String,
        page_id: Option<String>,
        user_id: String,
    ) -> Option<TaskPerson> {
        self.task_people(workspace_id, page_id, vec![user_id]).pop()
    }

    /// `task_person` from what this device already has (local, instant).
    pub fn cached_task_person(
        &self,
        workspace_id: String,
        page_id: Option<String>,
        user_id: String,
    ) -> Option<TaskPerson> {
        self.cached_task_people(workspace_id, page_id, vec![user_id])
            .pop()
    }
}
