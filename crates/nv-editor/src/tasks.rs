//! Task lines in a box (EDITOR.md 5): `taskRef` blocks, their notes, and the task store behind
//! them. Today's rules: `src/editor/taskChildren.ts`, `TaskRef.tsx`, `undoTasks.ts`.

use crate::editor::{near_text, Editor, Focus};
use crate::node::Node;
use crate::schema::Attrs;
use crate::selection::Selection;
use serde_json::json;

pub const TASK: &str = "taskRef";

/// The task store, as the editor sees it (the core implements it over `nv-store`).
pub trait TaskHost: Send {
    /// A new task id (tasks get their ids on the client, as today).
    fn new_id(&mut self) -> String;
    fn create(&mut self, id: &str, title: &str, done: bool);
    fn delete(&mut self, id: &str);
    /// Bring back a task this session deleted (undo put its line back). False if it can't.
    fn restore(&mut self, id: &str) -> bool;
    /// The task's title, if the task exists.
    fn title(&self, id: &str) -> Option<String>;
    fn set_title(&mut self, id: &str, title: &str);
    /// The task line now sits in another task's notes (`Some(parent)`: Tab made it a subtask),
    /// or in none (`None`: Shift+Tab took it out). The store sets the task's `parent_id`.
    fn set_parent(&mut self, _id: &str, _parent: Option<&str>) {}
    /// Enter on a task line made `to`: it takes the settings of `from` (assignee, tags, team,
    /// priority, due date and time; never the title, done state, notes, reminders or repeat).
    /// Called right after `create(to, ..)`.
    fn copy_settings(&mut self, _from: &str, _to: &str) {}
}

/// A task store that does nothing: for boxes that can't hold tasks, and tests.
#[derive(Debug, Default)]
pub struct NoTasks {
    n: usize,
}

impl TaskHost for NoTasks {
    fn new_id(&mut self) -> String {
        self.n += 1;
        format!("task-{}", self.n)
    }
    fn create(&mut self, _: &str, _: &str, _: bool) {}
    fn delete(&mut self, _: &str) {}
    fn restore(&mut self, _: &str) -> bool {
        false
    }
    fn title(&self, _: &str) -> Option<String> {
        None
    }
    fn set_title(&mut self, _: &str, _: &str) {}
}

/// Task ids in the doc, in order.
pub fn task_ids(doc: &Node) -> Vec<String> {
    let mut out = Vec::new();
    doc.descendants(&mut |n, _| {
        if n.is(TASK) {
            if let Some(id) = n.attr("taskId").as_str() {
                out.push(id.to_string());
            }
        }
        true
    });
    out
}

fn task_node(id: &str, notes: Vec<Node>) -> Node {
    let mut a = Attrs::new();
    a.insert("taskId".into(), json!(id));
    Node::new(TASK, a, notes)
}

/// Each task line's parent task (the nearest task whose notes hold it), by task id.
pub fn task_parents(doc: &Node) -> std::collections::HashMap<String, Option<String>> {
    fn walk(
        n: &Node,
        parent: Option<&str>,
        out: &mut std::collections::HashMap<String, Option<String>>,
    ) {
        for c in &n.content {
            if c.is(TASK) {
                if let Some(id) = c.attr("taskId").as_str() {
                    out.entry(id.to_string())
                        .or_insert(parent.map(str::to_string));
                    walk(c, Some(id), out);
                    continue;
                }
            }
            walk(c, parent, out);
        }
    }
    let mut out = std::collections::HashMap::new();
    walk(doc, None, &mut out);
    out
}

/// The position before the node at a child path.
pub fn pos_of_path(doc: &Node, path: &[usize]) -> usize {
    let mut p = 0;
    let mut n = doc;
    for (depth, &i) in path.iter().enumerate() {
        if depth > 0 {
            p += 1;
        }
        p += n.content[..i].iter().map(Node::node_size).sum::<usize>();
        n = &n.content[i];
    }
    p
}

/// The position before the task line with this id.
pub fn task_pos(doc: &Node, id: &str) -> Option<usize> {
    let mut found = None;
    doc.descendants(&mut |n, p| {
        if found.is_none() && n.is(TASK) && n.attr("taskId").as_str() == Some(id) {
            found = Some(p);
        }
        found.is_none()
    });
    found
}

impl Editor {
    /// `/task` and the ribbon's Task button: a new task line at the caret, its title focused.
    pub fn insert_task(&mut self, title: &str) -> bool {
        let id = self.tasks.new_id();
        self.tasks.create(&id, title, false);
        self.known_tasks.push(id.clone());
        if self.insert_block(task_node(&id, vec![])) {
            self.focus = Focus::TaskTitle(id);
            true
        } else {
            false
        }
    }

    /// Mod+Enter / Mod+1: the caret's line, or the selected lines, become tasks. A list item's
    /// sub-points stay under its task; a checked checklist item makes a done task.
    pub fn convert_to_task(&mut self) -> bool {
        let (from, to) = self.range();
        let single = from == to || {
            let (a, b) = (self.resolve(from), self.resolve(to));
            a.path == b.path
        };
        let to = if single { to.max(from + 1) } else { to };
        // Which lines: overlapping from..to (one line when the selection is inside it).
        let overlaps = |pos: usize, n: &Node| pos < to && pos + n.node_size() > from;
        fn rebuild(
            n: &Node,
            pos: usize,
            ov: &dyn Fn(usize, &Node) -> bool,
            make: &mut dyn FnMut(&str, bool) -> Option<String>,
        ) -> Vec<Node> {
            if !ov(pos, n) || n.is(TASK) {
                return vec![n.clone()];
            }
            if n.is_list() {
                let mut out = Vec::new();
                let mut keep: Vec<Node> = Vec::new();
                let mut converted = false;
                let flush = |keep: &mut Vec<Node>, out: &mut Vec<Node>, converted: bool| {
                    if keep.is_empty() {
                        return;
                    }
                    let mut l = n.copy(std::mem::take(keep));
                    if converted && n.is("orderedList") {
                        l = l
                            .with_attr("start", json!(1))
                            .with_attr("continued", json!(true));
                    }
                    out.push(l);
                };
                let mut p = pos + 1;
                for item in &n.content {
                    let ip = p;
                    p += item.node_size();
                    if !ov(ip, item) {
                        keep.push(item.clone());
                        continue;
                    }
                    let first = &item.content[0];
                    if first.is_textblock() && ov(ip + 1, first) {
                        let done = item.is("taskItem") && item.attr("checked") == &json!(true);
                        if let Some(id) = make(&first.text_content(), done) {
                            flush(&mut keep, &mut out, converted);
                            out.push(task_node(&id, item.content[1..].to_vec()));
                            converted = true;
                            continue;
                        }
                    }
                    keep.push(item.clone());
                }
                flush(&mut keep, &mut out, converted);
                return out;
            }
            if n.is_textblock() && !n.is("codeBlock") {
                if let Some(id) = make(&n.text_content(), false) {
                    return vec![task_node(&id, vec![])];
                }
            }
            vec![n.clone()]
        }
        // The blocks of the selection's parent that it covers.
        let rf = self.resolve(from);
        let mut d = rf.depth();
        while d > 0
            && (rf.node(&self.doc, d).is_textblock()
                || rf.node(&self.doc, d).is_list()
                || rf.node(&self.doc, d).is_list_item())
        {
            d -= 1;
        }
        let parent_path = rf.path_to(d);
        let start = rf.start(d);
        let parent = self.doc.at(&parent_path).clone();
        let mut made: Vec<(String, String, bool)> = Vec::new();
        let host = &mut self.tasks;
        let mut make = |title: &str, done: bool| -> Option<String> {
            let t = title.trim();
            if t.is_empty() && !single {
                return None;
            }
            let id = host.new_id();
            made.push((id.clone(), t.to_string(), done));
            Some(id)
        };
        let mut out = Vec::new();
        let mut p = start;
        for c in &parent.content {
            out.extend(rebuild(c, p, &overlaps, &mut make));
            p += c.node_size();
        }
        if made.is_empty() {
            return false;
        }
        self.doc.at_mut(&parent_path).content = out;
        for (id, title, done) in &made {
            self.tasks.create(id, title, *done);
            self.known_tasks.push(id.clone());
        }
        let empty = made
            .iter()
            .find(|(_, t, _)| t.is_empty())
            .map(|(id, _, _)| id.clone());
        self.finish();
        let last = &made[made.len() - 1].0;
        let end = task_pos(&self.doc, last).map_or(0, |p| {
            p + crate::editor::node_after(&self.doc, p).map_or(0, Node::node_size)
        });
        self.sel = Selection::caret(near_text(&self.doc, end, 1));
        if let Some(id) = empty {
            self.focus = Focus::TaskTitle(id);
        }
        true
    }

    /// Tab on the line just below a task on screen (or a list starting there, its first line): into
    /// the task's notes, at their end. Hidden tasks in between stay where they are, after it.
    pub fn indent_into_task(&mut self) -> bool {
        let Some(pos) = self.sel.head() else {
            return false;
        };
        let r = self.resolve(pos);
        if !r.parent(&self.doc).is_textblock() || r.parent(&self.doc).is("codeBlock") {
            return false;
        }
        // The block to move: the line, or its whole list when on the list's very first line.
        let mut d = r.depth();
        if d >= 3 && r.node(&self.doc, d - 1).is_list_item() {
            if r.index_at(d - 1) == 0 && r.index_at(d - 2) == 0 {
                d -= 2;
            } else {
                return false;
            }
        }
        let parent = r.path_to(d - 1);
        let i = r.index_at(d - 1);
        let Some(above) = self
            .shown_sibling(&parent, i, true)
            .filter(|&k| self.doc.at(&parent).content[k].is(TASK))
        else {
            return false;
        };
        let kids = &mut self.doc.at_mut(&parent).content;
        let passed: usize = kids[above + 1..i].iter().map(Node::node_size).sum();
        let block = kids.remove(i);
        kids[above].content.push(block);
        self.sel = crate::editor::shift_sel(&self.sel, -1 - passed as isize);
        true
    }

    /// Shift+Tab on a line in a task's notes: out of the task, just after it.
    pub fn lift_out_of_task(&mut self) -> bool {
        let Some(pos) = self.sel.head() else {
            return false;
        };
        let r = self.resolve(pos);
        let d = r.depth();
        if d < 2 || !r.parent(&self.doc).is_textblock() || !r.node(&self.doc, d - 1).is(TASK) {
            return false;
        }
        self.move_child_out(&r.path_to(d), 1)
    }

    /// Move the child of a task at `path` to just after the task; a caret inside it moves with it.
    fn move_child_out(&mut self, path: &[usize], _shift: isize) -> bool {
        let old_before = pos_of_path(&self.doc, path);
        let task_path = &path[..path.len() - 1];
        let i = path[path.len() - 1];
        let block = self.doc.at_mut(task_path).content.remove(i);
        let size = block.node_size();
        let outer = task_path[..task_path.len() - 1].to_vec();
        let ti = task_path[task_path.len() - 1];
        self.doc.at_mut(&outer).content.insert(ti + 1, block);
        let mut new_path = outer.clone();
        new_path.push(ti + 1);
        let new_before = pos_of_path(&self.doc, &new_path);
        if let Some(h) = self.sel.head() {
            if self.focus == Focus::Doc && h > old_before && h < old_before + size {
                self.sel = Selection::caret(h - old_before + new_before);
            }
        }
        true
    }

    /// Enter on an empty last line of a task's notes (the last one shown): the line leaves the task.
    pub fn exit_empty_last_child(&mut self) -> bool {
        let Some(pos) = self.sel.head() else {
            return false;
        };
        let r = self.resolve(pos);
        let d = r.depth();
        if d < 2 || !r.parent(&self.doc).content.is_empty() || !r.node(&self.doc, d - 1).is(TASK) {
            return false;
        }
        let below = self.shown_sibling(&r.path_to(d - 1), r.index_at(d - 1), false);
        if below.is_some() {
            return false;
        }
        self.move_child_out(&r.path_to(d), 1)
    }

    // ───────────── The task line's title (its own field) ─────────────

    /// Typing in the focused title.
    pub fn title_input(&mut self, text: &str) {
        let Focus::TaskTitle(id) = self.focus.clone() else {
            return;
        };
        let t = self.tasks.title(&id).unwrap_or_default();
        self.tasks.set_title(&id, &format!("{t}{text}"));
    }

    /// Put the caret in a task line's title.
    pub fn focus_title(&mut self, id: &str) {
        self.focus = Focus::TaskTitle(id.to_string());
    }

    /// The task line's "Add checklist" chip (TaskRef.tsx, taskChildren.ts `addChecklistToTask`):
    /// an empty plain checklist at the top of the task's notes, caret in it. False when the
    /// task is not in this box.
    pub fn add_checklist_to_task(&mut self, id: &str) -> bool {
        let Some(p) = task_pos(&self.doc, id) else {
            return false;
        };
        let r = self.resolve(p);
        let task = [r.path.clone(), vec![r.index]].concat();
        let item = Node::el("taskItem", vec![Node::el("paragraph", vec![])]);
        self.doc
            .at_mut(&task)
            .content
            .insert(0, Node::el("taskList", vec![item]));
        self.focus = Focus::Doc;
        self.sel = Selection::caret(p + 4);
        true
    }

    /// Keys in the focused title (TaskRef.tsx onKeyDown).
    pub fn title_key(&mut self, chord: &str) -> bool {
        let Focus::TaskTitle(id) = self.focus.clone() else {
            return false;
        };
        let Some(p) = task_pos(&self.doc, &id) else {
            return false;
        };
        let title = self.tasks.title(&id).unwrap_or_default();
        let node = crate::editor::node_after(&self.doc, p).unwrap().clone();
        match chord {
            "Enter" => {
                if title.trim().is_empty() {
                    return self.make_plain_line(p);
                }
                // Enter always makes a new task line. A task showing notes or subtasks gets it as
                // its first subtask, right under its line; a folded one (or one without notes)
                // gets it after its whole subtree.
                if !node.content.is_empty() && !self.folded_tasks.contains(&id) {
                    let new_id = self.tasks.new_id();
                    self.tasks.create(&new_id, "", false);
                    self.tasks.copy_settings(&id, &new_id);
                    self.known_tasks.push(new_id.clone());
                    let r = self.resolve(p);
                    let mut path = r.path.clone();
                    path.push(r.index);
                    self.doc
                        .at_mut(&path)
                        .content
                        .insert(0, task_node(&new_id, vec![]));
                    self.focus = Focus::TaskTitle(new_id);
                    return true;
                }
                let new_id = self.tasks.new_id();
                self.tasks.create(&new_id, "", false);
                self.tasks.copy_settings(&id, &new_id);
                self.known_tasks.push(new_id.clone());
                let r = self.resolve(p);
                let parent = r.path.clone();
                self.doc
                    .at_mut(&parent)
                    .content
                    .insert(r.index + 1, task_node(&new_id, vec![]));
                self.focus = Focus::TaskTitle(new_id);
                true
            }
            "Backspace" => {
                if title.is_empty() {
                    // Nested: one level out (never deleted); at the top level a plain line.
                    return self.title_backspace_at_start();
                }
                let mut t = title;
                t.pop();
                self.tasks.set_title(&id, &t);
                true
            }
            "Tab" => {
                self.nest_task_line(p, true);
                true
            }
            "Shift+Tab" => {
                self.nest_task_line(p, false);
                true
            }
            _ => false,
        }
    }

    /// Tab on a task line (its title, the line selected, or the caret at its start): one level in,
    /// under the line just above on screen (never a hidden task: those are passed over and stay
    /// where they are). Under a task line it goes into that task's notes, as a subtask;
    /// under a list it goes under the list's last item. Shift+Tab: one level out: out of its parent
    /// task's notes (just after the parent), or out of a bullet's item (just after the item,
    /// splitting the list there; the lines that were under it in the item come along as its
    /// notes, hidden tasks stay in the item). The parent's id goes to the task store at the next `sync_tasks`. False when there
    /// is nothing to go under or out of. A selected line stays selected; a caret at its start
    /// stays there. (taskChildren.ts `indentTask` / `outdentTask`.)
    pub fn nest_task_line(&mut self, p: usize, indent: bool) -> bool {
        let Some(id) = crate::editor::node_after(&self.doc, p)
            .and_then(|n| n.attr("taskId").as_str().map(str::to_string))
        else {
            return false;
        };
        let caret_at_start = self.focus == Focus::Doc && self.sel == Selection::caret(p);
        let r = self.resolve(p);
        let parent = r.path.clone();
        let i = r.index;
        if indent {
            let Some(above) = self.shown_sibling(&parent, i, true) else {
                return false;
            };
            let prev = &self.doc.at(&parent).content[above];
            if prev.is(TASK) {
                let kids = &mut self.doc.at_mut(&parent).content;
                let me = kids.remove(i);
                kids[above].content.push(me);
            } else if prev.is_list() && prev.content.last().is_some_and(Node::is_list_item) {
                let kids = &mut self.doc.at_mut(&parent).content;
                let me = kids.remove(i);
                let list = &mut kids[above];
                list.content.last_mut().unwrap().content.push(me);
            } else {
                return false;
            }
        } else {
            let holder = self.doc.at(&parent);
            if r.depth() > 0 && holder.is(TASK) {
                let mut path = parent.clone();
                path.push(i);
                self.move_child_out(&path, 0);
            } else if holder.is_list_item() && parent.len() >= 2 {
                self.lift_task_out_of_item(&parent, i);
            } else {
                return false;
            }
        }
        if matches!(self.sel, Selection::Node { .. }) {
            if let Some(np) = task_pos(&self.doc, &id) {
                self.sel = Selection::Node { pos: np };
            }
        } else if caret_at_start {
            if let Some(np) = task_pos(&self.doc, &id) {
                self.sel = Selection::caret(np);
            }
        }
        true
    }

    /// The task line at index `i` of the list item at `item`: out of the item, just after it in
    /// the item's list's parent, the list split around it (`outdentTask`).
    fn lift_task_out_of_item(&mut self, item: &[usize], i: usize) {
        let list_path = &item[..item.len() - 1];
        let k = item[item.len() - 1];
        let outer = &list_path[..list_path.len() - 1];
        let li = list_path[list_path.len() - 1];
        let after: Vec<Node> = self.doc.at_mut(item).content.drain(i + 1..).collect();
        let (stay, tail): (Vec<Node>, Vec<Node>) =
            after.into_iter().partition(|n| self.is_hidden_line(n));
        let it = self.doc.at_mut(item);
        let mut task = it.content.remove(i);
        task.content.extend(tail);
        it.content.extend(stay);
        let list = self.doc.at_mut(list_path);
        let after: Vec<Node> = list.content.drain(k + 1..).collect();
        let mut out = vec![task];
        if !after.is_empty() {
            let mut rest = list.copy(after);
            if list.is("orderedList") {
                rest = rest
                    .with_attr("start", json!(1))
                    .with_attr("continued", json!(true));
            }
            out.push(rest);
        }
        let kids = &mut self.doc.at_mut(outer).content;
        for (n, node) in out.into_iter().enumerate() {
            kids.insert(li + 1 + n, node);
        }
    }

    /// Whether a task line sits inside another line (a task's notes, a bullet's item): Shift+Tab
    /// and Backspace at its start take it one level out.
    pub fn task_line_nested(&self, p: usize) -> bool {
        let r = self.resolve(p);
        r.depth() > 0 && {
            let holder = self.doc.at(&r.path);
            holder.is(TASK) || (holder.is_list_item() && r.path.len() >= 2)
        }
    }

    /// Backspace with the caret at the start of a task line's title (right after its circle): a
    /// nested task goes one level out (never deleted); at the top level an empty title becomes a
    /// plain line, as before, and a named task stays as it is. The caret stays in the title.
    pub fn title_backspace_at_start(&mut self) -> bool {
        let Focus::TaskTitle(id) = self.focus.clone() else {
            return false;
        };
        let Some(p) = task_pos(&self.doc, &id) else {
            return false;
        };
        if self.task_line_nested(p) {
            return self.nest_task_line(p, false);
        }
        if self.tasks.title(&id).unwrap_or_default().is_empty() {
            return self.make_plain_line(p);
        }
        false
    }

    /// The task line the caret is at the start of (Focus::Doc, caret right before a task's
    /// node: an object line's start in the view), as its position.
    pub fn caret_at_task_start(&self) -> Option<usize> {
        if self.focus != Focus::Doc {
            return None;
        }
        let Selection::Text { anchor, head } = self.sel else {
            return None;
        };
        (anchor == head && crate::editor::node_after(&self.doc, head).is_some_and(|n| n.is(TASK)))
            .then_some(head)
    }

    /// Tab / Shift+Tab with a task line selected as a node (`nest_task_line`).
    pub fn nest_selected_task(&mut self, indent: bool) -> bool {
        let Selection::Node { pos } = self.sel else {
            return false;
        };
        if !crate::editor::node_after(&self.doc, pos).is_some_and(|n| n.is(TASK)) {
            return false;
        }
        self.nest_task_line(pos, indent);
        true
    }

    /// An empty task's line becomes an ordinary empty line in its place; its notes stay under it.
    fn make_plain_line(&mut self, p: usize) -> bool {
        let r = self.resolve(p);
        let parent = r.path.clone();
        let i = r.index;
        let task = self.doc.at(&parent).content[i].clone();
        let mut repl = vec![Node::el("paragraph", vec![])];
        repl.extend(task.content);
        self.doc.at_mut(&parent).content.splice(i..=i, repl);
        self.focus = Focus::Doc;
        self.sel = Selection::caret(p + 1);
        true
    }

    /// After every change: a task line gone from the box deletes its task; one back (undo) restores it.
    pub fn sync_tasks(&mut self) {
        let now = task_ids(&self.doc);
        // Nesting first (before a deleted parent takes its subtasks with it on the server): a
        // task line whose parent task changed (Tab, Shift+Tab, a move, undo) tells the store.
        let parents = task_parents(&self.doc);
        for id in &now {
            let restoring = !self.known_tasks.contains(id) && self.tasks.title(id).is_none();
            let parent = parents.get(id).cloned().flatten();
            let changed = match self.known_parents.get(id) {
                Some(before) => *before != parent,
                None => parent.is_some(),
            };
            if changed && !restoring {
                self.tasks.set_parent(id, parent.as_deref());
            }
        }
        self.known_parents = parents;
        for id in &self.known_tasks {
            if !now.contains(id) {
                self.tasks.delete(id);
            }
        }
        for id in &now {
            if !self.known_tasks.contains(id) && self.tasks.title(id).is_none() {
                self.tasks.restore(id);
            }
        }
        self.known_tasks = now;
    }
}

/// Enter on an empty last line of a task's notes (keymap hook).
pub fn exit_empty_last_child(ed: &mut Editor) -> bool {
    ed.exit_empty_last_child()
}

/// Backspace on an empty first note line of a task (TaskRef.tsx): the line goes and the caret
/// goes to the end of the task's title (its own field). A note line with text stays as it is.
pub fn backspace_at_note_start(ed: &mut Editor) -> bool {
    let Some(pos) = ed.sel.head() else {
        return false;
    };
    if !ed.sel.is_empty() || ed.focus != Focus::Doc {
        return false;
    }
    let r = ed.resolve(pos);
    let d = r.depth();
    if d < 2 || !r.at_start() {
        return false;
    }
    let line = r.parent(&ed.doc);
    if !line.is_textblock() || !line.content.is_empty() {
        return false;
    }
    let task = r.node(&ed.doc, d - 1);
    let task_path = r.path_to(d - 1);
    let index = r.index_at(d - 1);
    // The first line shown: hidden subtasks above it are not on screen.
    if !task.is(TASK) || ed.shown_sibling(&task_path, index, true).is_some() {
        return false;
    }
    let id = task.attr("taskId").as_str().unwrap_or("").to_string();
    ed.doc.at_mut(&task_path).content.remove(index);
    ed.sel = Selection::caret(r.before(d - 1));
    ed.focus = Focus::TaskTitle(id);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notation::parse;
    use std::sync::{Arc, Mutex};

    /// Titles for every task, and the `set_parent` calls made.
    #[derive(Clone, Default)]
    struct Rec(Arc<Mutex<Calls>>);
    type Calls = Vec<(String, Option<String>)>;

    impl TaskHost for Rec {
        fn new_id(&mut self) -> String {
            "new".into()
        }
        fn create(&mut self, _: &str, _: &str, _: bool) {}
        fn delete(&mut self, _: &str) {}
        fn restore(&mut self, _: &str) -> bool {
            false
        }
        fn title(&self, id: &str) -> Option<String> {
            Some(id.into())
        }
        fn set_title(&mut self, _: &str, _: &str) {}
        fn copy_settings(&mut self, from: &str, to: &str) {
            self.0
                .lock()
                .unwrap()
                .push((format!("copy {from}"), Some(to.into())));
        }
        fn set_parent(&mut self, id: &str, parent: Option<&str>) {
            self.0
                .lock()
                .unwrap()
                .push((id.into(), parent.map(str::to_string)));
        }
    }

    fn editor(src: &str) -> (Editor, Rec) {
        let (doc, _) = parse(src).unwrap();
        let mut ed = Editor::new(doc, Selection::caret(0));
        let rec = Rec::default();
        ed.tasks = Box::new(rec.clone());
        (ed, rec)
    }

    #[test]
    fn tab_in_a_title_makes_a_subtask_and_shift_tab_clears_it() {
        let (mut ed, rec) = editor("<taskRef taskId=\"a\"/><taskRef taskId=\"b\"/><paragraph/>");
        assert!(rec.0.lock().unwrap().is_empty(), "opening sends nothing");
        ed.focus = Focus::TaskTitle("b".into());
        assert!(ed.key("Tab"));
        assert_eq!(task_parents(&ed.doc)["b"].as_deref(), Some("a"));
        assert_eq!(
            rec.0.lock().unwrap().clone(),
            vec![("b".to_string(), Some("a".to_string()))]
        );
        assert!(ed.key("Shift+Tab"));
        assert_eq!(task_parents(&ed.doc)["b"], None);
        assert_eq!(rec.0.lock().unwrap().last().unwrap().1, None);
        // Nothing above to nest under: no change, no call.
        ed.focus = Focus::TaskTitle("a".into());
        let n = rec.0.lock().unwrap().len();
        ed.key("Tab");
        assert_eq!(rec.0.lock().unwrap().len(), n);
    }

    #[test]
    fn tab_on_a_selected_task_line_nests_it() {
        let (mut ed, rec) = editor("<taskRef taskId=\"a\"/><taskRef taskId=\"b\"/><paragraph/>");
        let pos = task_pos(&ed.doc, "b").unwrap();
        ed.sel = Selection::Node { pos };
        assert!(ed.key("Tab"));
        assert_eq!(task_parents(&ed.doc)["b"].as_deref(), Some("a"));
        assert_eq!(rec.0.lock().unwrap().len(), 1);
        assert!(
            matches!(ed.sel, Selection::Node { pos } if pos == task_pos(&ed.doc, "b").unwrap())
        );
    }

    #[test]
    fn tab_on_a_text_line_still_indents_into_the_notes_without_a_parent_call() {
        let (doc, _) = parse("<taskRef taskId=\"a\"/><paragraph>note</paragraph>").unwrap();
        let mut ed = Editor::new(doc, Selection::caret(0));
        let rec = Rec::default();
        ed.tasks = Box::new(rec.clone());
        let p = task_pos(&ed.doc, "a").unwrap() + 2 + 1;
        ed.sel = Selection::caret(p);
        assert!(ed.key("Tab"));
        assert!(ed.doc.content[0]
            .content
            .first()
            .is_some_and(|n| n.is("paragraph")));
        assert!(rec.0.lock().unwrap().is_empty());
    }

    #[test]
    fn enter_on_a_task_with_notes_makes_a_first_subtask_or_a_sibling_when_folded() {
        let src = "<taskRef taskId=\"a\"><taskList><taskItem><paragraph>c</paragraph></taskItem></taskList></taskRef><paragraph/>";
        let (mut ed, rec) = editor(src);
        ed.focus = Focus::TaskTitle("a".into());
        assert!(ed.key("Enter"));
        let a = &ed.doc.content[0];
        assert!(
            a.content[0].is(TASK),
            "the new line is a task, first in a's notes"
        );
        assert_eq!(ed.focus, Focus::TaskTitle("new".into()));
        assert_eq!(
            rec.0.lock().unwrap().clone(),
            vec![
                ("copy a".to_string(), Some("new".to_string())),
                ("new".to_string(), Some("a".to_string()))
            ]
        );
        // Shift+Tab takes it out again; Tab puts it back under a.
        assert!(ed.key("Shift+Tab"));
        assert_eq!(task_parents(&ed.doc)["new"], None);
        assert!(ed.key("Tab"));
        assert_eq!(task_parents(&ed.doc)["new"].as_deref(), Some("a"));

        let (mut ed, _) = editor(src);
        ed.folded_tasks = vec!["a".into()];
        ed.focus = Focus::TaskTitle("a".into());
        assert!(ed.key("Enter"));
        assert!(
            ed.doc.content[1].is(TASK),
            "folded: a sibling after the subtree"
        );
        assert_eq!(task_parents(&ed.doc)["new"], None);
    }

    #[test]
    fn enter_on_a_task_copies_its_settings_but_an_empty_one_makes_a_plain_line() {
        let (mut ed, rec) = editor("<taskRef taskId=\"a\"/><paragraph/>");
        ed.focus = Focus::TaskTitle("a".into());
        assert!(ed.key("Enter"));
        assert_eq!(
            rec.0.lock().unwrap().clone(),
            vec![("copy a".to_string(), Some("new".to_string()))]
        );
        assert!(ed.doc.content[1].is(TASK), "a sibling task line");

        // An empty title keeps today's behaviour: no new task, nothing copied.
        struct Empty(Rec);
        impl TaskHost for Empty {
            fn new_id(&mut self) -> String {
                "new".into()
            }
            fn create(&mut self, _: &str, _: &str, _: bool) {}
            fn delete(&mut self, _: &str) {}
            fn restore(&mut self, _: &str) -> bool {
                false
            }
            fn title(&self, _: &str) -> Option<String> {
                Some(String::new())
            }
            fn set_title(&mut self, _: &str, _: &str) {}
            fn copy_settings(&mut self, f: &str, t: &str) {
                self.0.copy_settings(f, t)
            }
        }
        let (mut ed, rec) = editor("<taskRef taskId=\"a\"/><paragraph/>");
        ed.tasks = Box::new(Empty(rec.clone()));
        ed.focus = Focus::TaskTitle("a".into());
        ed.key("Enter");
        assert!(rec.0.lock().unwrap().is_empty());
    }

    fn shape(ed: &Editor) -> String {
        crate::notation::serialize(&ed.doc, None, &|_, v| v.clone())
            .replace('\n', "")
            .trim_end_matches("<paragraph></paragraph>")
            .to_string()
    }

    #[test]
    fn tab_in_a_title_goes_under_a_list_above_and_shift_tab_splits_it_back_out() {
        let src = "<bulletList><listItem><paragraph>x</paragraph></listItem><listItem><paragraph>y</paragraph></listItem></bulletList><taskRef taskId=\"a\"/><paragraph/>";
        let (mut ed, _) = editor(src);
        ed.focus = Focus::TaskTitle("a".into());
        assert!(ed.key("Tab"));
        assert_eq!(
            shape(&ed),
            "<bulletList><listItem><paragraph>x</paragraph></listItem><listItem><paragraph>y</paragraph><taskRef taskId=\"a\"></taskRef></listItem></bulletList>"
        );
        // Out again, with the next item split into a list of its own below it.
        let src = "<bulletList><listItem><paragraph>x</paragraph><taskRef taskId=\"a\"/><paragraph>under</paragraph></listItem><listItem><paragraph>y</paragraph></listItem></bulletList><paragraph/>";
        let (mut ed, rec) = editor(src);
        ed.focus = Focus::TaskTitle("a".into());
        assert!(ed.command("titleBackspaceAtStart", &json!({})).unwrap());
        ed.finish();
        let out = shape(&ed);
        assert!(out.starts_with("<bulletList><listItem><paragraph>x</paragraph></listItem></bulletList><taskRef taskId=\"a\"><paragraph>under</paragraph></taskRef><bulletList><listItem><paragraph>y</paragraph></listItem></bulletList>"), "{out}");
        assert_eq!(ed.focus, Focus::TaskTitle("a".into()));
        assert!(
            rec.0.lock().unwrap().is_empty(),
            "no parent task either side"
        );
        // Top level, named: Backspace at the start leaves it alone (never deleted).
        assert!(!ed.command("titleBackspaceAtStart", &json!({})).unwrap());
        assert!(task_pos(&ed.doc, "a").is_some());
    }

    #[test]
    fn backspace_at_the_start_of_a_subtask_title_outdents_it_and_empty_top_level_becomes_a_line() {
        let (mut ed, rec) =
            editor("<taskRef taskId=\"a\"><taskRef taskId=\"b\"/></taskRef><paragraph/>");
        ed.finish();
        ed.focus = Focus::TaskTitle("b".into());
        assert!(ed.command("titleBackspaceAtStart", &json!({})).unwrap());
        ed.finish();
        assert_eq!(task_parents(&ed.doc)["b"], None);
        assert_eq!(rec.0.lock().unwrap().last().unwrap().1, None);
    }

    #[test]
    fn caret_at_a_task_line_start_tab_shift_tab_and_backspace() {
        let (mut ed, _) = editor("<taskRef taskId=\"a\"/><taskRef taskId=\"b\"/><paragraph/>");
        ed.finish();
        let p = task_pos(&ed.doc, "b").unwrap();
        ed.sel = Selection::caret(p);
        assert!(ed.key("Tab"));
        assert_eq!(task_parents(&ed.doc)["b"].as_deref(), Some("a"));
        assert_eq!(ed.sel, Selection::caret(task_pos(&ed.doc, "b").unwrap()));
        assert!(ed.key("Backspace"));
        assert_eq!(task_parents(&ed.doc)["b"], None);
        assert_eq!(ed.sel, Selection::caret(task_pos(&ed.doc, "b").unwrap()));
        assert!(ed.key("Tab"));
        assert!(ed.key("Shift+Tab"));
        assert_eq!(task_parents(&ed.doc)["b"], None);
        assert!(task_pos(&ed.doc, "b").is_some());
    }

    const T: &str = "<taskRef taskId=\"a\"/><taskRef taskId=\"h\"/><taskRef taskId=\"i\"/>";

    fn hiding(src: &str) -> (Editor, Rec) {
        let (mut ed, rec) = editor(src);
        ed.hidden_tasks = vec!["h".into(), "i".into()];
        (ed, rec)
    }

    #[test]
    fn tab_goes_under_the_task_on_screen_above_never_a_hidden_one() {
        let (mut ed, rec) = hiding(&format!("{T}<taskRef taskId=\"b\"/><paragraph/>"));
        ed.focus = Focus::TaskTitle("b".into());
        assert!(ed.key("Tab"));
        assert_eq!(shape(&ed), "<taskRef taskId=\"a\"><taskRef taskId=\"b\"></taskRef></taskRef><taskRef taskId=\"h\"></taskRef><taskRef taskId=\"i\"></taskRef>");
        assert_eq!(
            rec.0.lock().unwrap().clone(),
            vec![("b".to_string(), Some("a".to_string()))]
        );
        assert_eq!(ed.enclosing_tasks(), ["a"]);
        assert!(ed.key("Shift+Tab"));
        assert_eq!(task_parents(&ed.doc)["b"], None);
        assert!(ed.enclosing_tasks().is_empty());

        // Only hidden tasks above: Tab does nothing.
        let src = "<taskRef taskId=\"h\"/><taskRef taskId=\"b\"/><paragraph/>";
        let (mut ed, rec) = hiding(src);
        let before = shape(&ed);
        ed.focus = Focus::TaskTitle("b".into());
        ed.key("Tab");
        assert_eq!(shape(&ed), before);
        assert!(rec.0.lock().unwrap().is_empty());

        // Under a list above, past the hidden ones.
        let (mut ed, _) = hiding("<bulletList><listItem><paragraph>x</paragraph></listItem></bulletList><taskRef taskId=\"h\"/><taskRef taskId=\"b\"/><paragraph/>");
        ed.focus = Focus::TaskTitle("b".into());
        ed.key("Tab");
        assert_eq!(shape(&ed), "<bulletList><listItem><paragraph>x</paragraph><taskRef taskId=\"b\"></taskRef></listItem></bulletList><taskRef taskId=\"h\"></taskRef>");
    }

    #[test]
    fn tab_on_a_text_line_below_hidden_tasks_goes_into_the_shown_task() {
        let (mut ed, _) = hiding(&format!("{T}<paragraph>note</paragraph>"));
        let p = task_pos(&ed.doc, "i").unwrap() + 2;
        ed.sel = Selection::caret(p + 1 + 2);
        assert!(ed.key("Tab"));
        assert_eq!(shape(&ed), "<taskRef taskId=\"a\"><paragraph>note</paragraph></taskRef><taskRef taskId=\"h\"></taskRef><taskRef taskId=\"i\"></taskRef>");
        assert_eq!(ed.sel, Selection::caret(1 + 1 + 2), "the caret stays in it");
        assert_eq!(ed.enclosing_tasks(), ["a"]);

        let src = "<taskRef taskId=\"h\"/><paragraph>note</paragraph>";
        let (mut ed, _) = hiding(src);
        ed.sel = Selection::caret(3);
        assert!(!ed.key("Tab"));
        assert_eq!(
            shape(&ed),
            "<taskRef taskId=\"h\"></taskRef><paragraph>note</paragraph>"
        );

        // The menu's Indent row says the same: a line in a task's notes, a shown or only a hidden task above it.
        let (ed, _) = hiding("<taskRef taskId=\"o\"><taskRef taskId=\"a\"/><taskRef taskId=\"h\"/><paragraph>note</paragraph></taskRef>");
        assert!(ed.can_indent_at(6));
        let (ed, _) = hiding(
            "<taskRef taskId=\"o\"><taskRef taskId=\"h\"/><paragraph>note</paragraph></taskRef>",
        );
        assert!(!ed.can_indent_at(4));
    }

    #[test]
    fn hidden_tasks_stay_when_a_task_leaves_a_list_line_and_dont_hold_enter_back() {
        let (mut ed, _) = hiding("<bulletList><listItem><paragraph>x</paragraph><taskRef taskId=\"b\"/><taskRef taskId=\"h\"/><paragraph>under</paragraph></listItem></bulletList><paragraph/>");
        ed.focus = Focus::TaskTitle("b".into());
        ed.key("Shift+Tab");
        assert_eq!(shape(&ed), "<bulletList><listItem><paragraph>x</paragraph><taskRef taskId=\"h\"></taskRef></listItem></bulletList><taskRef taskId=\"b\"><paragraph>under</paragraph></taskRef>");

        // Enter on the last note shown, a hidden subtask after it: the line leaves the task.
        let (mut ed, _) = hiding(
            "<taskRef taskId=\"a\"><paragraph/><taskRef taskId=\"h\"/></taskRef><paragraph>z</paragraph>",
        );
        ed.sel = Selection::caret(2);
        assert!(ed.key("Enter"));
        assert_eq!(shape(&ed), "<taskRef taskId=\"a\"><taskRef taskId=\"h\"></taskRef></taskRef><paragraph></paragraph><paragraph>z</paragraph>");
    }
}
