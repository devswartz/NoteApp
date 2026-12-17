//! The place last visited in each workspace, per user, on this device (docs/design/remember-page-per-workspace.md;
//! web: `src/components/shell/wsMemory.ts`). Switching from workspace A to B and back reopens A where you were:
//! its view (Notes or Tasks) and, in Notes, the page, then its section, then its notebook.
//!
//! The rules are pure; each app keeps one JSON text (the web's `wsMem` object, same shape: `{"<userId>:<wsId>":
//! {"view","notes","tasks","nb","sec"}}`) in its own key-value store and calls these to read and change it.
//! `notes` / `tasks` are paths in the web's form so one memory means the same on every platform:
//! `/w/<ws>/p/<page>`, `/w/<ws>/notes?sec=<id>` / `?nb=<id>`, `/w/<ws>/tasks/<list>`.

use std::collections::HashSet;

use serde_json::{Map, Value};

/// What is remembered for one workspace. `None`: nothing remembered (as a patch: leave as is).
#[derive(Debug, Clone, Default, PartialEq, Eq, uniffi::Record)]
pub struct WsMemory {
    /// `notes` or `tasks`.
    pub view: Option<String>,
    /// The last Notes path visited.
    pub notes: Option<String>,
    /// The last Tasks path visited, with its query.
    pub tasks: Option<String>,
    /// The notebook and section the last Notes page was in, for when that page is gone.
    pub nb: Option<String>,
    pub sec: Option<String>,
}

/// The ids that exist and are visible to the user in the workspace being opened.
#[derive(Debug, Clone, Default, PartialEq, Eq, uniffi::Record)]
pub struct WsExistence {
    pub pages: Vec<String>,
    pub sections: Vec<String>,
    pub notebooks: Vec<String>,
}

/// Where Notes reopens.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Enum)]
pub enum NotesTarget {
    /// The remembered path itself (a page, or a section / notebook screen that still exists).
    Path { path: String },
    /// The remembered section (reopens its last page, else its first, else the empty-section screen).
    Section { id: String },
    /// The remembered notebook (its last section, as when opening a notebook).
    Notebook { id: String },
}

/// Storage key: one entry per signed-in user and workspace.
#[uniffi::export]
pub fn ws_memory_key(user_id: Option<String>, workspace_id: String) -> String {
    format!("{}:{}", user_id.unwrap_or_default(), workspace_id)
}

/// `/w/<ws>/p/<page>`.
#[uniffi::export]
pub fn ws_page_path(workspace_id: String, page_id: String) -> String {
    format!("/w/{workspace_id}/p/{page_id}")
}

/// `/w/<ws>/notes?sec=<id>` (a section with no page open) or `?nb=<id>` (a notebook screen), else `/w/<ws>/notes`.
#[uniffi::export]
pub fn ws_notes_path(
    workspace_id: String,
    section_id: Option<String>,
    notebook_id: Option<String>,
) -> String {
    match (section_id, notebook_id) {
        (Some(s), _) => format!("/w/{workspace_id}/notes?sec={s}"),
        (None, Some(n)) => format!("/w/{workspace_id}/notes?nb={n}"),
        _ => format!("/w/{workspace_id}/notes"),
    }
}

/// `/w/<ws>/tasks/<list>` (list: today, my, upcoming, all, team, calendar, or a saved view's own path part).
#[uniffi::export]
pub fn ws_tasks_path(workspace_id: String, list: String) -> String {
    format!("/w/{workspace_id}/tasks/{list}")
}

/// The list part of a remembered Tasks path that belongs to this workspace (`/w/<ws>/tasks/<list>[?query]`).
#[uniffi::export]
pub fn ws_tasks_list(workspace_id: String, path: String) -> Option<String> {
    let rest = path.strip_prefix(&format!("/w/{workspace_id}/tasks/"))?;
    let list = rest.split(['?', '#']).next().unwrap_or("");
    (!list.is_empty()).then(|| list.to_string())
}

/// Which page a remembered Notes path names, if it names one.
#[uniffi::export]
pub fn ws_path_page(path: String) -> Option<String> {
    page_of(&path)
}

fn page_of(path: &str) -> Option<String> {
    let at = path.find("/p/")?;
    let id: String = path[at + 3..]
        .chars()
        .take_while(|c| !matches!(c, '/' | '?' | '#'))
        .collect();
    (!id.is_empty()).then_some(id)
}

fn query_of(path: &str, name: &str) -> Option<String> {
    let q = path.split_once('?')?.1;
    q.split('&')
        .filter_map(|kv| kv.split_once('='))
        .find(|(k, _)| *k == name)
        .map(|(_, v)| v.to_string())
        .filter(|v| !v.is_empty())
}

/// Where Notes reopens in a workspace: the remembered path while its page / section / notebook still
/// exists, else the remembered section, else the remembered notebook, else `None` (the caller uses its
/// default). A path of another workspace is ignored. Never fails.
#[uniffi::export]
pub fn ws_memory_resolve_notes(
    mem: Option<WsMemory>,
    workspace_id: String,
    has: WsExistence,
) -> Option<NotesTarget> {
    let mem = mem?;
    let pages: HashSet<&str> = has.pages.iter().map(String::as_str).collect();
    let sections: HashSet<&str> = has.sections.iter().map(String::as_str).collect();
    let notebooks: HashSet<&str> = has.notebooks.iter().map(String::as_str).collect();
    if let Some(path) = mem
        .notes
        .as_deref()
        .filter(|p| p.starts_with(&format!("/w/{workspace_id}/")))
    {
        let alive = if let Some(page) = page_of(path) {
            pages.contains(page.as_str())
        } else if let Some(sec) = query_of(path, "sec") {
            sections.contains(sec.as_str())
        } else if let Some(nb) = query_of(path, "nb") {
            notebooks.contains(nb.as_str())
        } else {
            true
        };
        if alive {
            return Some(NotesTarget::Path {
                path: path.to_string(),
            });
        }
    }
    if let Some(sec) = mem.sec.filter(|s| sections.contains(s.as_str())) {
        return Some(NotesTarget::Section { id: sec });
    }
    if let Some(nb) = mem.nb.filter(|n| notebooks.contains(n.as_str())) {
        return Some(NotesTarget::Notebook { id: nb });
    }
    None
}

/// The view a workspace reopens in: its own remembered one, else the device-wide last view.
#[uniffi::export]
pub fn ws_memory_view_for(mem: Option<WsMemory>, last_view: Option<String>) -> Option<String> {
    mem.and_then(|m| m.view).or(last_view)
}

fn parse(all_json: &str) -> Map<String, Value> {
    match serde_json::from_str::<Value>(all_json) {
        Ok(Value::Object(m)) => m,
        _ => Map::new(),
    }
}

fn field(o: &Map<String, Value>, k: &str) -> Option<String> {
    o.get(k).and_then(Value::as_str).map(str::to_string)
}

/// One workspace's memory out of the stored JSON (empty text, or junk, is nothing remembered).
#[uniffi::export]
pub fn ws_memory_load(all_json: String, key: String) -> Option<WsMemory> {
    let all = parse(&all_json);
    let o = all.get(&key)?.as_object()?;
    Some(WsMemory {
        view: field(o, "view").filter(|v| v == "notes" || v == "tasks"),
        notes: field(o, "notes"),
        tasks: field(o, "tasks"),
        nb: field(o, "nb"),
        sec: field(o, "sec"),
    })
}

/// Merge a change into one workspace's memory (the fields that are `Some`). Returns the new JSON text to
/// store, or `None` when nothing would change (do not write).
#[uniffi::export]
pub fn ws_memory_patch(all_json: String, key: String, patch: WsMemory) -> Option<String> {
    let mut all = parse(&all_json);
    let mut cur = all
        .get(&key)
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    let mut changed = false;
    for (name, value) in [
        ("view", &patch.view),
        ("notes", &patch.notes),
        ("tasks", &patch.tasks),
        ("nb", &patch.nb),
        ("sec", &patch.sec),
    ] {
        if let Some(v) = value {
            if cur.get(name).and_then(Value::as_str) != Some(v.as_str()) {
                cur.insert(name.to_string(), Value::String(v.clone()));
                changed = true;
            }
        }
    }
    if !changed {
        return None;
    }
    all.insert(key, Value::Object(cur));
    serde_json::to_string(&Value::Object(all)).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn has(pages: &[&str], sections: &[&str], notebooks: &[&str]) -> WsExistence {
        let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect();
        WsExistence {
            pages: v(pages),
            sections: v(sections),
            notebooks: v(notebooks),
        }
    }
    fn mem(notes: Option<&str>, sec: Option<&str>, nb: Option<&str>) -> Option<WsMemory> {
        Some(WsMemory {
            notes: notes.map(Into::into),
            sec: sec.map(Into::into),
            nb: nb.map(Into::into),
            ..Default::default()
        })
    }
    fn path(p: &str) -> Option<NotesTarget> {
        Some(NotesTarget::Path { path: p.into() })
    }

    #[test]
    fn keys_are_per_user_and_workspace() {
        let k = |u: &str, w: &str| ws_memory_key(Some(u.into()), w.into());
        assert_ne!(k("u1", "a"), k("u2", "a"));
        assert_ne!(k("u1", "a"), k("u1", "b"));
        assert_eq!(k("u1", "a"), "u1:a");
    }

    #[test]
    fn the_remembered_page_reopens_while_it_exists() {
        let m = mem(Some("/w/a/p/p1"), Some("s1"), Some("n1"));
        let r = ws_memory_resolve_notes(m, "a".into(), has(&["p1"], &["s1"], &["n1"]));
        assert_eq!(r, path("/w/a/p/p1"));
    }

    #[test]
    fn a_deleted_page_falls_back_to_section_then_notebook_then_nothing() {
        let m = mem(Some("/w/a/p/gone"), Some("s1"), Some("n1"));
        let r = |h| ws_memory_resolve_notes(m.clone(), "a".into(), h);
        assert_eq!(
            r(has(&[], &["s1"], &["n1"])),
            Some(NotesTarget::Section { id: "s1".into() })
        );
        assert_eq!(
            r(has(&[], &[], &["n1"])),
            Some(NotesTarget::Notebook { id: "n1".into() })
        );
        assert_eq!(r(has(&[], &[], &[])), None);
    }

    #[test]
    fn nothing_remembered_or_another_workspaces_path_gives_the_default() {
        assert_eq!(
            ws_memory_resolve_notes(None, "a".into(), has(&[], &[], &[])),
            None
        );
        let m = mem(Some("/w/b/p/p1"), None, None);
        assert_eq!(
            ws_memory_resolve_notes(m, "a".into(), has(&["p1"], &[], &[])),
            None
        );
    }

    #[test]
    fn a_section_or_notebook_screen_is_kept_while_it_exists() {
        let m = mem(Some("/w/a/notes?sec=s1"), None, None);
        assert_eq!(
            ws_memory_resolve_notes(m, "a".into(), has(&[], &["s1"], &[])),
            path("/w/a/notes?sec=s1")
        );
        let m = mem(Some("/w/a/notes?nb=n9"), None, None);
        assert_eq!(
            ws_memory_resolve_notes(m, "a".into(), has(&[], &[], &[])),
            None
        );
    }

    #[test]
    fn each_workspace_keeps_its_own_view_and_the_device_view_is_the_fallback() {
        let tasks = Some(WsMemory {
            view: Some("tasks".into()),
            ..Default::default()
        });
        assert_eq!(
            ws_memory_view_for(tasks, Some("notes".into())),
            Some("tasks".into())
        );
        assert_eq!(
            ws_memory_view_for(None, Some("notes".into())),
            Some("notes".into())
        );
        assert_eq!(ws_memory_view_for(Some(WsMemory::default()), None), None);
    }

    #[test]
    fn patch_merges_per_key_and_reports_no_change() {
        let a = ws_memory_patch(
            String::new(),
            "u:a".into(),
            WsMemory {
                view: Some("notes".into()),
                notes: Some("/w/a/p/1".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let b = ws_memory_patch(
            a.clone(),
            "u:b".into(),
            WsMemory {
                view: Some("tasks".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let la = ws_memory_load(b.clone(), "u:a".into()).unwrap();
        assert_eq!(la.view.as_deref(), Some("notes"));
        assert_eq!(la.notes.as_deref(), Some("/w/a/p/1"));
        assert_eq!(
            ws_memory_load(b.clone(), "u:b".into())
                .unwrap()
                .view
                .as_deref(),
            Some("tasks")
        );
        assert_eq!(ws_memory_load(b.clone(), "u:c".into()), None);
        // the same again changes nothing; a patch keeps the fields it does not mention
        let same = WsMemory {
            view: Some("notes".into()),
            ..Default::default()
        };
        assert_eq!(ws_memory_patch(b.clone(), "u:a".into(), same), None);
        let c = ws_memory_patch(
            b,
            "u:a".into(),
            WsMemory {
                sec: Some("s1".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let lc = ws_memory_load(c, "u:a".into()).unwrap();
        assert_eq!(
            (lc.notes.as_deref(), lc.sec.as_deref()),
            (Some("/w/a/p/1"), Some("s1"))
        );
    }

    #[test]
    fn junk_storage_is_nothing_remembered() {
        assert_eq!(ws_memory_load("not json".into(), "u:a".into()), None);
        assert_eq!(ws_memory_load("[1]".into(), "u:a".into()), None);
        assert!(ws_memory_patch(
            "{{".into(),
            "u:a".into(),
            WsMemory {
                view: Some("tasks".into()),
                ..Default::default()
            }
        )
        .is_some());
    }

    #[test]
    fn paths_round_trip() {
        assert_eq!(ws_page_path("a".into(), "p1".into()), "/w/a/p/p1");
        assert_eq!(ws_path_page("/w/a/p/p1?x=1".into()).as_deref(), Some("p1"));
        assert_eq!(ws_path_page("/w/a/notes?sec=s".into()), None);
        assert_eq!(
            ws_notes_path("a".into(), Some("s".into()), None),
            "/w/a/notes?sec=s"
        );
        assert_eq!(
            ws_notes_path("a".into(), None, Some("n".into())),
            "/w/a/notes?nb=n"
        );
        assert_eq!(ws_notes_path("a".into(), None, None), "/w/a/notes");
        assert_eq!(
            ws_tasks_list("a".into(), "/w/a/tasks/upcoming?x=1".into()).as_deref(),
            Some("upcoming")
        );
        assert_eq!(ws_tasks_list("a".into(), "/w/b/tasks/all".into()), None);
        assert_eq!(
            ws_tasks_list("a".into(), ws_tasks_path("a".into(), "my".into())).as_deref(),
            Some("my")
        );
    }
}
