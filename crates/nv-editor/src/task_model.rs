//! The task model in a box (docs/design/task-model.md §1-§5): where a pasted or moved task goes
//! (`task_place`), the tasks a selection covers, "Copy link" chips (`taskLink`), subtask ↔
//! checklist item, and the note's bulk selection of task lines. The server does the moves and
//! copies (the core calls it); the editor only says where and keeps its own lines right.
//! Today's web: `src/editor/taskClipboard.ts`, `TaskLink.tsx`, `noteTaskSelection.ts`.

use crate::editor::{near_text, Editor, Focus};
use crate::node::Node;
use crate::schema::Attrs;
use crate::selection::Selection;
use crate::tasks::{task_pos, TASK};
use serde_json::json;

/// The inline "Copy link" chip: a task by id, no placement.
pub const TASK_LINK: &str = "taskLink";

/// Where pasted tasks go in this box, as the server's `to` wants it (the page and box ids are
/// the caller's): into a task's notes (`parent_task_id`), right after a task line
/// (`after_task_id`), or at a top-level `index`.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TaskSpot {
    pub index: Option<usize>,
    pub after_task_id: Option<String>,
    pub parent_task_id: Option<String>,
}

/// The selected task lines of a note (the bulk bar's selection), in document order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TaskPicks {
    pub ids: Vec<String>,
    /// The last one clicked, for Shift-click ranges.
    pub anchor: Option<String>,
}

fn link_node(id: &str) -> Node {
    let mut a = Attrs::new();
    a.insert("taskId".into(), json!(id));
    Node::new(TASK_LINK, a, vec![])
}

/// The task whose notes hold the node at `path` (the nearest task line above it), if any.
fn enclosing_task(doc: &Node, path: &[usize]) -> Option<(String, Vec<usize>)> {
    let mut found = None;
    let mut n = doc;
    for (d, &i) in path.iter().enumerate() {
        let Some(c) = n.content.get(i) else { break };
        if c.is(TASK) && d + 1 < path.len() {
            if let Some(id) = c.attr("taskId").as_str() {
                found = Some((id.to_string(), path[..=d].to_vec()));
            }
        }
        n = c;
    }
    found
}

impl Editor {
    /// Where pasted (or dropped) tasks go: after the task whose title has the keyboard; in a
    /// task's notes, after the caret's line; else after the caret's top-level block (before
    /// it when that block is an empty line, so a paste on a blank line takes its place).
    pub fn task_place(&self) -> TaskSpot {
        if let Focus::TaskTitle(id) = &self.focus {
            let parent = task_pos(&self.doc, id).and_then(|p| {
                let r = self.resolve(p);
                let mut path = r.path.clone();
                path.push(r.index);
                enclosing_task(&self.doc, &path).map(|(pid, _)| pid)
            });
            return TaskSpot {
                after_task_id: Some(id.clone()),
                parent_task_id: parent,
                index: None,
            };
        }
        let pos = self
            .sel
            .head()
            .unwrap_or(self.range().0)
            .min(self.doc.content_size());
        let r = self.resolve(pos);
        let mut path = r.path.clone();
        if path.is_empty() {
            return TaskSpot {
                index: Some(r.index),
                ..Default::default()
            };
        }
        // A position between blocks: the path is the parent; the index is the gap.
        if !r.parent(&self.doc).is_textblock() {
            path.push(r.index);
        }
        let blank = |n: &Node| n.is("paragraph") && n.content.is_empty();
        match enclosing_task(&self.doc, &path) {
            Some((pid, tpath)) => {
                let i = path[tpath.len()];
                let line = &self.doc.at(&tpath).content.get(i);
                TaskSpot {
                    parent_task_id: Some(pid),
                    index: Some(if line.is_some_and(blank) { i } else { i + 1 }),
                    after_task_id: None,
                }
            }
            None => {
                let i = path[0];
                let top = self.doc.content.get(i);
                if let Some(t) = top.filter(|n| n.is(TASK)) {
                    return TaskSpot {
                        after_task_id: t.attr("taskId").as_str().map(str::to_string),
                        ..Default::default()
                    };
                }
                TaskSpot {
                    index: Some(if top.is_some_and(blank) { i } else { i + 1 }),
                    ..Default::default()
                }
            }
        }
    }

    /// Task lines the selection covers, top-level ones only (a subtask whose parent is covered
    /// goes with it), in order; with picks, the picked lines' tasks too. A caret in a task's
    /// title or a selected task line counts.
    pub fn selected_task_ids(&self) -> Vec<String> {
        if let Focus::TaskTitle(id) = &self.focus {
            return vec![id.clone()];
        }
        let mut ranges = vec![self.range()];
        ranges.extend(self.picks.ranges.iter().map(|r| (r.from, r.to)));
        let mut out: Vec<String> = Vec::new();
        for (from, to) in ranges {
            if from == to {
                continue;
            }
            self.doc.descendants(&mut |n, p| {
                if n.is(TASK) {
                    let end = p + n.node_size();
                    // The task's title line is its first position; covering it counts.
                    if p < to && end > from && (from <= p + 1 || to >= end) {
                        if let Some(id) = n.attr("taskId").as_str() {
                            if !out.iter().any(|x| x == id) {
                                out.push(id.to_string());
                            }
                        }
                        return false;
                    }
                }
                true
            });
        }
        out
    }

    /// A cut of task lines with text around them (Ctrl/Cmd+X on a mixed selection): the task
    /// lines stay where they are until a paste moves them, and the selected text around them is
    /// deleted now (it is on the task clipboard, and comes back with the paste). A stretch of
    /// blank lines between two task lines stays. False when nothing was deleted (only task
    /// lines selected, or a caret in a task's title).
    pub fn cut_around_tasks(&mut self) -> bool {
        if matches!(self.focus, Focus::TaskTitle(_)) {
            return false;
        }
        let (from, to) = self.range();
        if from == to {
            return false;
        }
        // The covered task lines (as `selected_task_ids` takes them), whole.
        let mut keep: Vec<(usize, usize)> = Vec::new();
        self.doc.descendants(&mut |n, p| {
            if n.is(TASK) {
                let end = p + n.node_size();
                if p < to && end > from && (from <= p + 1 || to >= end) {
                    keep.push((p, end));
                    return false;
                }
            }
            true
        });
        if keep.is_empty() {
            return false;
        }
        let mut gaps: Vec<(usize, usize)> = Vec::new();
        let mut at = from;
        for (a, b) in keep {
            if a > at {
                gaps.push((at, a));
            }
            at = at.max(b);
        }
        if to > at {
            gaps.push((at, to));
        }
        let mut changed = false;
        for (a, b) in gaps.into_iter().rev() {
            if self.text_between(a, b).trim().is_empty() && !self.has_leaf_block(a, b) {
                continue;
            }
            let ra = self.resolve(a);
            let rb = self.resolve(b);
            if !ra.parent(&self.doc).is_textblock() && rb.parent(&self.doc).is_textblock() {
                // From a block boundary into a line: the line keeps what is after the selection.
                let before = rb.before(rb.depth());
                self.splice(&rb.path.clone(), 0, rb.parent_offset, vec![]);
                self.delete_range(a, before);
            } else {
                self.delete_range(a, b);
            }
            changed = true;
        }
        if changed {
            let at = from.min(self.doc.content_size());
            self.sel = Selection::caret(near_text(&self.doc, at, -1));
        }
        changed
    }

    /// Is a picture, a rule or a file card wholly inside `a..b`?
    fn has_leaf_block(&self, a: usize, b: usize) -> bool {
        let mut found = false;
        self.doc.descendants(&mut |n, p| {
            if !found && n.is_leaf() && !n.is_inline() && p >= a && p + n.node_size() <= b {
                found = true;
            }
            !found && !n.is_textblock()
        });
        found
    }

    /// "Copy link" pasted: a chip for each task at the caret (over the selection), with a space
    /// between. False where inline content can't go.
    pub fn insert_task_links(&mut self, ids: &[String]) -> bool {
        if ids.is_empty() {
            return false;
        }
        self.node_selection_to_line();
        let Some(pos) = self.sel.head() else {
            return false;
        };
        if !self.resolve(pos).parent(&self.doc).is_textblock() {
            return false;
        }
        for (i, id) in ids.iter().enumerate() {
            if i > 0 {
                self.insert_text_raw(" ");
            }
            self.insert_inline(link_node(id));
        }
        true
    }

    /// "Make checklist item": the task line becomes a checklist line in the same notes (joining
    /// the checklist just above, if there is one); its notes follow it. Its task leaves the doc,
    /// so `sync_tasks` deletes it (to Trash, one Undo). False for an unknown id.
    pub fn task_to_checklist_item(&mut self, id: &str, checked: bool) -> bool {
        let Some(p) = task_pos(&self.doc, id) else {
            return false;
        };
        let r = self.resolve(p);
        let parent = r.path.clone();
        let i = r.index;
        let task = self.doc.at(&parent).content[i].clone();
        let title = self.tasks.title(id).unwrap_or_default();
        let para = if title.is_empty() {
            Node::el("paragraph", vec![])
        } else {
            Node::el("paragraph", vec![Node::text(&title, vec![])])
        };
        let mut a = Attrs::new();
        a.insert("checked".into(), json!(checked));
        let item = Node::new("taskItem", a, vec![para]);
        let siblings = &mut self.doc.at_mut(&parent).content;
        let joined = i > 0 && siblings[i - 1].is("taskList");
        let mut repl = Vec::new();
        if joined {
            siblings[i - 1].content.push(item);
        } else {
            repl.push(Node::el("taskList", vec![item]));
        }
        repl.extend(task.content);
        siblings.splice(i..=i, repl);
        // The caret goes to the end of the new item's text.
        let mut para = parent.clone();
        if joined {
            let n = self.doc.at(&parent).content[i - 1].content.len();
            para.extend([i - 1, n - 1, 0]);
        } else {
            para.extend([i, 0, 0]);
        }
        let at = crate::tasks::pos_of_path(&self.doc, &para) + 1 + title.encode_utf16().count();
        self.focus = Focus::Doc;
        let at = at.min(self.doc.content_size());
        self.sel = Selection::caret(near_text(&self.doc, at, -1));
        true
    }

    /// "Make subtask": the checklist line at the caret becomes a subtask line (a new task, its
    /// text the title, done when ticked) in the same place; the checklist is split around it.
    /// Only inside a task's notes (a checklist line elsewhere becomes a task with Mod+Enter).
    /// Returns the new task's id.
    pub fn checklist_item_to_subtask(&mut self) -> Option<String> {
        let pos = self.sel.head()?;
        let r = self.resolve(pos);
        // Find the taskItem around the caret.
        let mut d = r.depth();
        while d > 0 && !r.node(&self.doc, d).is("taskItem") {
            d -= 1;
        }
        if d == 0 {
            return None;
        }
        let item_path = r.path_to(d);
        let list_path = item_path[..item_path.len() - 1].to_vec();
        enclosing_task(&self.doc, &item_path)?;
        let item = self.doc.at(&item_path).clone();
        let k = *item_path.last()?;
        let title = item
            .content
            .first()
            .filter(|n| n.is_textblock())
            .map(Node::text_content)
            .unwrap_or_default();
        let done = item.attr("checked") == &json!(true);
        let id = self.tasks.new_id();
        let mut a = Attrs::new();
        a.insert("taskId".into(), json!(id));
        let task = Node::new(TASK, a, item.content[1..].to_vec());
        let list = self.doc.at(&list_path).clone();
        let before: Vec<Node> = list.content[..k].to_vec();
        let after: Vec<Node> = list.content[k + 1..].to_vec();
        let mut repl = Vec::new();
        if !before.is_empty() {
            repl.push(list.copy(before));
        }
        repl.push(task);
        if !after.is_empty() {
            repl.push(list.copy(after));
        }
        let li = *list_path.last()?;
        let owner = list_path[..list_path.len() - 1].to_vec();
        self.doc.at_mut(&owner).content.splice(li..=li, repl);
        self.tasks.create(&id, title.trim(), done);
        self.known_tasks.push(id.clone());
        self.focus = Focus::TaskTitle(id.clone());
        let tp = task_pos(&self.doc, &id).unwrap_or(0);
        self.sel = Selection::Node { pos: tp };
        Some(id)
    }

    /// "Add subtask" (the line's + button): a new empty task line first in the task's notes,
    /// its title focused. Returns the new id.
    pub fn add_subtask(&mut self, parent_id: &str) -> Option<String> {
        let p = task_pos(&self.doc, parent_id)?;
        let r = self.resolve(p);
        let mut path = r.path.clone();
        path.push(r.index);
        let id = self.tasks.new_id();
        let mut a = Attrs::new();
        a.insert("taskId".into(), json!(id));
        let parent = self.doc.at_mut(&path);
        // After the notes' text lines and checklists, before nothing: at the end of the notes.
        parent.content.push(Node::new(TASK, a, vec![]));
        self.tasks.create(&id, "", false);
        self.known_tasks.push(id.clone());
        self.focus = Focus::TaskTitle(id.clone());
        let tp = task_pos(&self.doc, &id).unwrap_or(0);
        self.sel = Selection::Node { pos: tp };
        Some(id)
    }

    /// Take task lines out of the box without deleting their tasks: the server has moved or
    /// detached them (a live page gets the change from the server too; this keeps a box that
    /// isn't live right meanwhile). Their notes go with them.
    pub fn drop_task_lines(&mut self, ids: &[String]) -> bool {
        let mut any = false;
        for id in ids {
            let Some(p) = task_pos(&self.doc, id) else {
                continue;
            };
            let r = self.resolve(p);
            let parent = r.path.clone();
            self.doc.at_mut(&parent).content.remove(r.index);
            any = true;
        }
        if !any {
            return false;
        }
        if self.doc.content.is_empty() {
            self.doc.content.push(Node::el("paragraph", vec![]));
        }
        // Forget them (and their subtask lines) without deleting.
        let now = crate::tasks::task_ids(&self.doc);
        self.known_tasks.retain(|k| now.contains(k));
        if let Focus::TaskTitle(f) = &self.focus {
            if ids.contains(f) {
                self.focus = Focus::Doc;
            }
        }
        let size = self.doc.content_size();
        let head = self.sel.head().unwrap_or(0).min(size);
        self.sel = Selection::caret(near_text(&self.doc, head, -1));
        true
    }
}

impl TaskPicks {
    /// Drop ids whose lines are gone.
    pub fn prune(&mut self, doc: &Node) {
        let now = crate::tasks::task_ids(doc);
        self.ids.retain(|id| now.contains(id));
        if self.anchor.as_ref().is_some_and(|a| !now.contains(a)) {
            self.anchor = None;
        }
    }

    /// Cmd/Ctrl-click or a tap in selection mode: in or out.
    pub fn toggle(&mut self, doc: &Node, id: &str) {
        if let Some(i) = self.ids.iter().position(|x| x == id) {
            self.ids.remove(i);
        } else {
            self.ids.push(id.to_string());
            self.sort(doc);
        }
        self.anchor = Some(id.to_string());
    }

    /// Shift-click: every task line from the anchor to this one (document order) is added.
    pub fn extend_to(&mut self, doc: &Node, id: &str) {
        let all = crate::tasks::task_ids(doc);
        let Some(to) = all.iter().position(|x| x == id) else {
            return;
        };
        let from = self
            .anchor
            .as_ref()
            .and_then(|a| all.iter().position(|x| x == a))
            .unwrap_or(to);
        let (a, b) = (from.min(to), from.max(to));
        for x in &all[a..=b] {
            if !self.ids.contains(x) {
                self.ids.push(x.clone());
            }
        }
        self.sort(doc);
        self.anchor = Some(id.to_string());
    }

    /// "Select all tasks" in the box.
    pub fn all(&mut self, doc: &Node) {
        self.ids = crate::tasks::task_ids(doc);
    }

    pub fn clear(&mut self) {
        self.ids.clear();
        self.anchor = None;
    }

    fn sort(&mut self, doc: &Node) {
        let all = crate::tasks::task_ids(doc);
        self.ids
            .sort_by_key(|id| all.iter().position(|x| x == id).unwrap_or(usize::MAX));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notation::parse;
    use crate::tasks::{task_ids, task_parents, TaskHost};
    use std::sync::{Arc, Mutex};

    #[derive(Clone, Default)]
    struct Rec(Arc<Mutex<Vec<String>>>);
    impl TaskHost for Rec {
        fn new_id(&mut self) -> String {
            "new".into()
        }
        fn create(&mut self, id: &str, title: &str, done: bool) {
            self.0
                .lock()
                .unwrap()
                .push(format!("create {id} {title} {done}"));
        }
        fn delete(&mut self, id: &str) {
            self.0.lock().unwrap().push(format!("delete {id}"));
        }
        fn restore(&mut self, _: &str) -> bool {
            false
        }
        fn title(&self, id: &str) -> Option<String> {
            Some(format!("T{id}"))
        }
        fn set_title(&mut self, _: &str, _: &str) {}
    }

    fn editor(src: &str) -> (Editor, Rec) {
        let (doc, sel) = parse(src).unwrap();
        let mut ed = Editor::new(doc, sel.unwrap_or(Selection::caret(0)));
        let rec = Rec::default();
        ed.tasks = Box::new(rec.clone());
        (ed, rec)
    }

    #[test]
    fn task_place_follows_the_caret() {
        let (mut ed, _) =
            editor("<paragraph>a|</paragraph><taskRef taskId=\"t\"><paragraph>n</paragraph></taskRef><paragraph/>");
        assert_eq!(ed.task_place().index, Some(1));
        ed.focus = Focus::TaskTitle("t".into());
        assert_eq!(ed.task_place().after_task_id.as_deref(), Some("t"));
        ed.focus = Focus::Doc;
        // In t's notes: after the caret's note line.
        let p = task_pos(&ed.doc, "t").unwrap() + 2;
        ed.sel = Selection::caret(p);
        let s = ed.task_place();
        assert_eq!(s.parent_task_id.as_deref(), Some("t"));
        assert_eq!(s.index, Some(1));
        // On the blank last line: its place.
        let end = ed.doc.content_size() - 1;
        ed.sel = Selection::caret(end);
        assert_eq!(ed.task_place().index, Some(2));
    }

    #[test]
    fn selection_covers_task_lines_top_level_only() {
        let (mut ed, _) = editor(
            "<paragraph>x</paragraph><taskRef taskId=\"a\"><taskRef taskId=\"b\"/></taskRef><taskRef taskId=\"c\"/><paragraph/>",
        );
        ed.sel = Selection::All;
        assert_eq!(ed.selected_task_ids(), vec!["a", "c"]);
        ed.sel = Selection::caret(1);
        assert!(ed.selected_task_ids().is_empty());
        ed.focus = Focus::TaskTitle("b".into());
        assert_eq!(ed.selected_task_ids(), vec!["b"]);
    }

    fn kinds(ed: &Editor) -> Vec<String> {
        ed.doc
            .content
            .iter()
            .map(|n| match n.attr("taskId").as_str() {
                Some(id) => format!("task:{id}"),
                None => format!("{}:{}", n.kind, n.text_content()),
            })
            .collect()
    }

    #[test]
    fn a_cut_around_tasks_takes_the_text_and_leaves_the_task_lines() {
        let (mut ed, _) = editor(
            "<paragraph>be[fore</paragraph><taskRef taskId=\"a\"><paragraph>note</paragraph></taskRef><paragraph>between</paragraph><taskRef taskId=\"b\"/><paragraph>af]ter</paragraph>",
        );
        assert_eq!(ed.selected_task_ids(), vec!["a", "b"]);
        assert!(ed.cut_around_tasks());
        assert_eq!(
            kinds(&ed),
            vec!["paragraph:be", "task:a", "task:b", "paragraph:ter"]
        );
        // The task keeps its notes.
        assert_eq!(ed.doc.content[1].text_content(), "note");
    }

    #[test]
    fn a_cut_of_task_lines_alone_deletes_nothing() {
        let (mut ed, _) = editor(
            "<paragraph>x</paragraph><taskRef taskId=\"a\"/><paragraph/><taskRef taskId=\"b\"/><paragraph>y</paragraph>",
        );
        let a = task_pos(&ed.doc, "a").unwrap();
        let b = task_pos(&ed.doc, "b").unwrap();
        ed.sel = Selection::text(a, b + ed.doc.content[3].node_size());
        assert_eq!(ed.selected_task_ids(), vec!["a", "b"]);
        assert!(!ed.cut_around_tasks());
        assert_eq!(kinds(&ed).len(), 5);
        // No task line in the selection: the plain cut's business.
        ed.sel = Selection::text(1, 2);
        assert!(!ed.cut_around_tasks());
        // A caret in a task's title: the task alone.
        ed.focus = Focus::TaskTitle("a".into());
        assert!(!ed.cut_around_tasks());
    }

    #[test]
    fn links_insert_as_chips() {
        let (mut ed, _) = editor("<paragraph>a|</paragraph>");
        assert!(ed.insert_task_links(&["x".into(), "y".into()]));
        let p = &ed.doc.content[0];
        let links: Vec<_> = p.content.iter().filter(|n| n.is(TASK_LINK)).collect();
        assert_eq!(links.len(), 2);
        assert_eq!(links[0].attr("taskId").as_str(), Some("x"));
        // Links add no task lines.
        assert!(task_ids(&ed.doc).is_empty());
    }

    #[test]
    fn subtask_to_checklist_item_and_back() {
        let (mut ed, rec) = editor(
            "<taskRef taskId=\"p\"><taskList><taskItem checked=false><paragraph>one</paragraph></taskItem></taskList><taskRef taskId=\"s\"><paragraph>note</paragraph></taskRef></taskRef><paragraph/>",
        );
        assert!(ed.task_to_checklist_item("s", true));
        ed.finish();
        assert_eq!(task_ids(&ed.doc), vec!["p"]);
        let notes = &ed.doc.content[0].content;
        assert!(notes[0].is("taskList"));
        assert_eq!(notes[0].content.len(), 2, "joined the checklist above");
        assert_eq!(notes[0].content[1].text_content(), "Ts");
        assert_eq!(notes[1].text_content(), "note", "its notes follow");
        assert!(rec.0.lock().unwrap().contains(&"delete s".to_string()));

        // The caret on "one": make it a subtask.
        let p = task_pos(&ed.doc, "p").unwrap() + 4;
        ed.sel = Selection::caret(p);
        let id = ed.checklist_item_to_subtask().unwrap();
        ed.finish();
        assert_eq!(id, "new");
        assert_eq!(task_parents(&ed.doc)["new"].as_deref(), Some("p"));
        let notes = &ed.doc.content[0].content;
        assert!(notes[0].is(TASK), "the list split: the subtask first");
        assert!(notes[1].is("taskList"));
        assert!(rec
            .0
            .lock()
            .unwrap()
            .contains(&"create new one false".to_string()));
    }

    #[test]
    fn add_subtask_and_drop_lines_without_deleting() {
        let (mut ed, rec) = editor("<taskRef taskId=\"p\"/><taskRef taskId=\"q\"/><paragraph/>");
        assert_eq!(ed.add_subtask("p").as_deref(), Some("new"));
        ed.finish();
        assert_eq!(task_parents(&ed.doc)["new"].as_deref(), Some("p"));
        assert!(ed.drop_task_lines(&["p".into()]));
        ed.finish();
        assert_eq!(task_ids(&ed.doc), vec!["q"]);
        assert!(
            !rec.0
                .lock()
                .unwrap()
                .iter()
                .any(|c| c.starts_with("delete")),
            "a moved line's task isn't deleted"
        );
    }

    #[test]
    fn task_picks_toggle_range_all() {
        let (ed, _) = editor(
            "<taskRef taskId=\"a\"/><taskRef taskId=\"b\"/><taskRef taskId=\"c\"/><paragraph/>",
        );
        let mut s = TaskPicks::default();
        s.toggle(&ed.doc, "c");
        s.toggle(&ed.doc, "a");
        assert_eq!(s.ids, vec!["a", "c"]);
        s.clear();
        s.toggle(&ed.doc, "c");
        s.extend_to(&ed.doc, "a");
        assert_eq!(s.ids, vec!["a", "b", "c"]);
        s.clear();
        s.all(&ed.doc);
        assert_eq!(s.ids.len(), 3);
    }
}

#[cfg(test)]
mod html_tests {
    use crate::clipboard::{html_of, parse_html};

    #[test]
    fn task_link_chips_survive_html() {
        let html = "<p>see <span data-type=\"task-link\" data-task-id=\"t1\" class=\"task-link\">☐ Buy milk</span> ok</p>";
        let blocks = parse_html(html);
        let p = &blocks[0];
        let link = p.content.iter().find(|n| n.is(super::TASK_LINK)).unwrap();
        assert_eq!(link.attr("taskId").as_str(), Some("t1"));
        assert_eq!(
            p.text_content().replace(' ', ""),
            "seeok",
            "the label isn't text"
        );
        assert!(html_of(&blocks).contains("data-task-id=\"t1\""));
    }
}
