//! One text box's editing state and the commands that change it (EDITOR.md 4).
//!
//! Commands edit the tree directly and set the new selection themselves; the yrs binding
//! (EDITOR.md 3) diffs the tree against the box's fragment afterwards, so no step log is needed.

use crate::node::{add_mark, remove_mark, Mark, Node};
use crate::pos::{resolve, textblocks_between, ResolvedPos};
use crate::schema::{schema, Attrs};
use crate::selection::Selection;
use serde_json::{json, Value};

/// The code block language choices, in the web's order (`CODE_LANGUAGES` in
/// `src/editor/blocks.tsx`): (id stored in the `language` attribute, label). The first, with an
/// empty id, is "Auto-detect" (stored as null).
pub const CODE_LANGUAGES: &[(&str, &str)] = &[
    ("", "Auto-detect"),
    ("plaintext", "Plain text"),
    ("bash", "Bash"),
    ("c", "C"),
    ("cpp", "C++"),
    ("csharp", "C#"),
    ("css", "CSS"),
    ("diff", "Diff"),
    ("go", "Go"),
    ("graphql", "GraphQL"),
    ("xml", "HTML / XML"),
    ("java", "Java"),
    ("javascript", "JavaScript"),
    ("json", "JSON"),
    ("kotlin", "Kotlin"),
    ("markdown", "Markdown"),
    ("php", "PHP"),
    ("python", "Python"),
    ("ruby", "Ruby"),
    ("rust", "Rust"),
    ("sql", "SQL"),
    ("swift", "Swift"),
    ("typescript", "TypeScript"),
    ("yaml", "YAML"),
];

/// Where the keyboard is: in the box's text, or in a task line's title (EDITOR.md 5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Focus {
    Doc,
    TaskTitle(String),
}

pub struct Editor {
    pub doc: Node,
    pub sel: Selection,
    /// Marks the next typed text gets (Mod+B with an empty selection), when set.
    pub stored_marks: Option<Vec<Mark>>,
    pub focus: Focus,
    /// The suggestion menu closed with Escape (its trigger's position).
    pub dismissed: Option<usize>,
    /// The highlighted slash item: (the menu's trigger position, its query, the index). It
    /// goes back to the first item when the query changes.
    pub highlight: Option<(usize, String, usize)>,
    /// The task store behind the box's task lines.
    pub tasks: Box<dyn crate::tasks::TaskHost>,
    /// Task ids in the doc after the last change (to see which lines went or came back).
    pub known_tasks: Vec<String>,
    /// Each task line's parent task after the last change (to see what Tab or Shift+Tab moved).
    pub known_parents: std::collections::HashMap<String, Option<String>>,
    /// Task lines the view shows folded (`setFoldedTasks`): Enter in one's title adds the new
    /// task after its subtree, not as its first subtask.
    pub folded_tasks: Vec<String>,
    /// Task lines the view hides ("Show completed tasks" off, `EditorSession::set_hidden_tasks`),
    /// with everything under them. Keys and drags that act on "the line above" or "the next line"
    /// mean the one on screen, so they pass over these.
    pub hidden_tasks: Vec<String>,
    /// The box's fragment in the page doc, with its undo history (none for a detached editor).
    pub binding: Option<crate::bind::Binding>,
    /// IME composition in progress (provisional text, not written to yrs until commit).
    pub composition: Option<crate::compose::Composition>,
    /// Other people's carets in this box (kept across remote changes, `remote.rs`).
    pub remote_cursors: Vec<crate::remote::RemoteCursor>,
    /// The selection before the next change (after the last change, or where the caret was moved
    /// to since, `note_selection`): what undo of that change puts back.
    pub(crate) last_sel: Selection,
    /// The input rule that just ran, so Backspace right after it can take it back (TipTap's
    /// undoInputRule): the state before it and the state it left.
    pub(crate) rule_undo: Option<RuleUndo>,
    /// The marks of the text just deleted, and where: the browser keeps typing in the deleted
    /// run's format (Backspace over bold, then typing, is bold), so typing at that caret takes them.
    pub(crate) deleted_marks: Option<(usize, Vec<Mark>)>,
    /// Word-style picked ranges (`picks.rs`).
    pub picks: crate::picks::Picks,
}

/// What an input rule changed: (doc, selection, stored marks) before it, and (doc, selection) after.
pub(crate) type RuleUndo = ((Node, Selection, Option<Vec<Mark>>), (Node, Selection));

impl Editor {
    /// An editor on a box's content. Opening it adds the trailing paragraph when the content
    /// doesn't end with one, as today's editor does when the fragment loads.
    pub fn new(doc: Node, sel: Selection) -> Editor {
        let mut ed = Editor {
            doc,
            sel,
            stored_marks: None,
            focus: Focus::Doc,
            dismissed: None,
            highlight: None,
            tasks: Box::new(crate::tasks::NoTasks::default()),
            known_tasks: Vec::new(),
            known_parents: Default::default(),
            folded_tasks: Vec::new(),
            hidden_tasks: Vec::new(),
            binding: None,
            composition: None,
            remote_cursors: Vec::new(),
            last_sel: Selection::All,
            rule_undo: None,
            deleted_marks: None,
            picks: Default::default(),
        };
        ed.last_sel = ed.sel.clone();
        ed.known_tasks = crate::tasks::task_ids(&ed.doc);
        ed.known_parents = crate::tasks::task_parents(&ed.doc);
        ed.finish();
        ed
    }

    // ───────────── Queries ─────────────

    pub fn resolve(&self, pos: usize) -> ResolvedPos {
        resolve(&self.doc, pos)
    }

    /// (from, to) of the selection.
    pub fn range(&self) -> (usize, usize) {
        let doc = &self.doc;
        self.sel.range(doc.content_size(), |p| {
            node_after(doc, p).map_or(0, Node::node_size)
        })
    }

    /// The marks text typed at `pos` gets (ProseMirror's `$pos.marks()`).
    pub fn marks_at(&self, pos: usize) -> Vec<Mark> {
        let r = self.resolve(pos);
        let parent = r.parent(&self.doc);
        if parent.content.is_empty() {
            return vec![];
        }
        // Inside a text node: its marks.
        let mut p = 0;
        for c in &parent.content {
            let size = c.node_size();
            if r.parent_offset > p && r.parent_offset < p + size {
                return c.marks.clone();
            }
            p += size;
        }
        let (before, after) = (
            if r.index > 0 {
                parent.content.get(r.index - 1)
            } else {
                None
            },
            parent.content.get(r.index),
        );
        let (main, other) = match before {
            Some(b) => (b, after),
            None => (after.unwrap(), None),
        };
        main.marks
            .iter()
            .filter(|m| {
                schema().mark(&m.kind).inclusive || other.is_some_and(|o| o.marks.contains(m))
            })
            .cloned()
            .collect()
    }

    // ───────────── Low-level edits ─────────────

    /// Replace `from..to` (offsets in the text block at `path`) with inline nodes.
    pub(crate) fn splice(&mut self, path: &[usize], from: usize, to: usize, insert: Vec<Node>) {
        let block = self.doc.at_mut(path);
        let size = block.content_size();
        let mut content = block.inline_slice(0, from);
        content.extend(insert);
        content.extend(block.inline_slice(to, size));
        block.content = content;
        block.normalize();
    }

    /// Delete `from..to` (any positions), joining the text blocks at the ends. Returns the caret position.
    pub fn delete_range(&mut self, from: usize, to: usize) -> usize {
        if from >= to {
            return from;
        }
        let rf = self.resolve(from);
        let rt = self.resolve(to);
        let f_tb = rf.parent(&self.doc).is_textblock();
        let t_tb = rt.parent(&self.doc).is_textblock();
        if f_tb && rf.path == rt.path {
            self.splice(&rf.path.clone(), rf.parent_offset, rt.parent_offset, vec![]);
            return from;
        }
        let tail = if t_tb {
            let tb = rt.parent(&self.doc);
            tb.inline_slice(rt.parent_offset, tb.content_size())
        } else {
            vec![]
        };
        let a = if f_tb {
            rf.after(&self.doc, rf.depth())
        } else {
            from
        };
        let b = if t_tb {
            rt.after(&self.doc, rt.depth())
        } else {
            to
        };
        remove_between(&mut self.doc, 0, a, b);
        if f_tb {
            let path = rf.path.clone();
            let size = self.doc.at(&path).content_size();
            self.splice(&path, rf.parent_offset, size, tail);
        }
        if self.doc.content.is_empty() {
            self.doc.content.push(Node::el("paragraph", vec![]));
            return 1;
        }
        from.min(self.doc.content_size())
    }

    /// Delete the selection, if any. Returns whether there was one.
    pub fn delete_selection(&mut self) -> bool {
        let (from, to) = self.range();
        if from == to {
            return false;
        }
        if self.sel == Selection::All {
            self.doc.content = vec![Node::el("paragraph", vec![])];
            self.sel = Selection::caret(1);
            return true;
        }
        if let Selection::Node { pos } = self.sel {
            // A selected block goes; the selection moves to what took its place (ProseMirror's
            // Selection.near, forward first): a line, or the next image or card selected.
            self.delete_range(pos, to);
            self.sel = near_sel(&self.doc, pos.min(self.doc.content_size()), 1);
            return true;
        }
        let kept = self.deleted_marks_in(from, to);
        let at = self.delete_range(from, to);
        self.sel = Selection::caret(near_text(&self.doc, at, -1));
        self.keep_deleted_marks(kept);
        true
    }

    /// The inclusive marks of the first inline content in `from..to`, when it's in one text block.
    pub(crate) fn deleted_marks_in(&self, from: usize, to: usize) -> Vec<Mark> {
        if self.resolve(from).path != self.resolve(to).path {
            return vec![];
        }
        let mut found: Option<Vec<Mark>> = None;
        for_inline_in(&self.doc, from, to, &mut |n| {
            found.get_or_insert_with(|| n.marks.clone());
        });
        found
            .unwrap_or_default()
            .into_iter()
            .filter(|m| schema().mark(&m.kind).inclusive)
            .collect()
    }

    pub(crate) fn keep_deleted_marks(&mut self, marks: Vec<Mark>) {
        self.deleted_marks = match (marks.is_empty(), self.sel.head()) {
            (false, Some(at)) => Some((at, marks)),
            _ => None,
        };
    }

    /// A selected block (an image, a file card, a rule) under typing or a paste of text is
    /// replaced by an empty line to type in, ProseMirror's replace-with-inline-content.
    pub(crate) fn node_selection_to_line(&mut self) {
        let Selection::Node { pos } = self.sel else {
            return;
        };
        let Some(n) = node_after(&self.doc, pos) else {
            return;
        };
        if !(n.is_leaf() && !n.is_inline()) || n.is(crate::tasks::TASK) {
            return;
        }
        let r = self.resolve(pos);
        let parent = r.path.clone();
        self.doc.at_mut(&parent).content[r.index] = Node::el("paragraph", vec![]);
        self.sel = Selection::caret(pos + 1);
    }

    /// Whether `pos` is a caret spot between blocks next to an image, a rule or a file card. The
    /// views put the caret there for a click right of a picture (the end of its object line in
    /// `text_for_view`), or left of it; typing and Enter there make a line (`gap_to_line`).
    pub fn at_leaf_gap(&self, pos: usize) -> bool {
        if pos > self.doc.content_size() || self.resolve(pos).parent(&self.doc).is_textblock() {
            return false;
        }
        node_before(&self.doc, pos).is_some_and(is_block_leaf)
            || node_after(&self.doc, pos).is_some_and(is_block_leaf)
    }

    /// A caret between blocks next to a leaf (`at_leaf_gap`): an empty paragraph at that spot
    /// takes it, so what is typed lands after the picture (or before it, from its left). True
    /// when a line was made.
    pub(crate) fn gap_to_line(&mut self) -> bool {
        let Selection::Text { anchor, head } = self.sel else {
            return false;
        };
        if anchor != head || self.focus != Focus::Doc || !self.at_leaf_gap(head) {
            return false;
        }
        let r = self.resolve(head);
        let parent = r.path.clone();
        self.doc
            .at_mut(&parent)
            .content
            .insert(r.index, Node::el("paragraph", vec![]));
        self.sel = Selection::caret(head + 1);
        true
    }

    // ───────────── Typing ─────────────

    /// Typed text: replaces the selection, takes the stored or surrounding marks, runs input rules.
    pub fn insert_text(&mut self, text: &str) {
        if matches!(self.focus, Focus::TaskTitle(_)) {
            self.title_input(text);
            return;
        }
        self.node_selection_to_line();
        let had_range = !self.sel.is_empty();
        self.delete_selection();
        self.gap_to_line();
        let Some(pos) = self.sel.head() else { return };
        let r = self.resolve(pos);
        if !r.parent(&self.doc).is_textblock() {
            return;
        }
        let deleted = match self.deleted_marks.take() {
            Some((at, m)) if at == pos => Some(m),
            _ => None,
        };
        let marks = if had_range {
            self.stored_marks
                .take()
                .or(deleted)
                .unwrap_or_else(|| self.marks_at(pos))
        } else {
            self.stored_marks
                .clone()
                .or(deleted)
                .unwrap_or_else(|| self.marks_at(pos))
        };
        let marks = if r.parent(&self.doc).is("codeBlock") {
            vec![]
        } else {
            marks
        };
        self.splice(
            &r.path,
            r.parent_offset,
            r.parent_offset,
            vec![Node::text(text, marks)],
        );
        self.sel = Selection::caret(pos + crate::node::u16_len(text));
        crate::rules::after_text_input(self, text);
    }

    pub fn insert_inline(&mut self, node: Node) {
        self.delete_selection();
        self.gap_to_line();
        let Some(pos) = self.sel.head() else { return };
        let r = self.resolve(pos);
        if !r.parent(&self.doc).is_textblock() {
            return;
        }
        let mut node = node;
        node.marks = self.marks_at(pos);
        self.splice(&r.path, r.parent_offset, r.parent_offset, vec![node]);
        self.sel = Selection::caret(pos + 1);
    }

    pub fn hard_break(&mut self) -> bool {
        if let Some(pos) = self.sel.head() {
            if self.resolve(pos).parent(&self.doc).is("codeBlock") {
                return false;
            }
        }
        self.insert_inline(Node::el("hardBreak", vec![]));
        true
    }

    // ───────────── Enter ─────────────

    /// Split the text block at the caret. A heading split at its end continues as a paragraph.
    pub fn split_block(&mut self) -> bool {
        self.delete_selection();
        let Some(pos) = self.sel.head() else {
            return false;
        };
        let r = self.resolve(pos);
        let block = r.parent(&self.doc).clone();
        if !block.is_textblock() {
            return false;
        }
        let at_end = r.at_end(&self.doc);
        let size = block.content_size();
        let left = block.copy(block.inline_slice(0, r.parent_offset));
        let mut right = block.copy(block.inline_slice(r.parent_offset, size));
        if at_end && block.is("heading") {
            right = Node::el("paragraph", vec![]);
        }
        let (parent_path, index) = (r.path_to(r.depth() - 1), r.index_at(r.depth() - 1));
        let parent = self.doc.at_mut(&parent_path);
        parent.content[index] = left;
        let left_size = parent.content[index].node_size();
        parent.content.insert(index + 1, right);
        self.sel = Selection::caret(r.before(r.depth()) + left_size + 1);
        true
    }

    /// Split the list item at the caret (Enter in a list): the rest of the line and the item's
    /// other children go to a new item after it. A checklist item starts unchecked.
    pub fn split_list_item(&mut self) -> bool {
        let Some(pos) = self.sel.head() else {
            return false;
        };
        let r = self.resolve(pos);
        let d = r.depth();
        if d < 2 || !r.parent(&self.doc).is_textblock() {
            return false;
        }
        let item_d = d - 1;
        let item = r.node(&self.doc, item_d).clone();
        if !item.is_list_item() || r.index_at(item_d) != 0 {
            return false;
        }
        let block = r.parent(&self.doc).clone();
        let size = block.content_size();
        let left_block = block.copy(block.inline_slice(0, r.parent_offset));
        let right_block = Node::el("paragraph", block.inline_slice(r.parent_offset, size));
        let mut left = item.copy(vec![left_block]);
        left.content.extend(vec![]);
        let mut right_kids = vec![right_block];
        right_kids.extend(item.content[1..].iter().cloned());
        let mut right = item.copy(right_kids);
        if right.is("taskItem") {
            right = right.with_attr("checked", json!(false));
        }
        let list_path = r.path_to(item_d - 1);
        let idx = r.index_at(item_d - 1);
        let list = self.doc.at_mut(&list_path);
        list.content[idx] = left;
        let left_size = list.content[idx].node_size();
        list.content.insert(idx + 1, right);
        // Caret: start of the new item's paragraph.
        self.sel = Selection::caret(r.before(item_d) + left_size + 2);
        true
    }

    /// Enter on an empty line in a quote or callout: the line leaves the container
    /// (ProseMirror's liftEmptyBlock), after it when it's the last line, before it when the first.
    pub fn lift_empty_block(&mut self) -> bool {
        let Some(pos) = self.sel.head() else {
            return false;
        };
        let r = self.resolve(pos);
        let d = r.depth();
        if d < 2 || !r.parent(&self.doc).content.is_empty() || !r.parent(&self.doc).is_textblock() {
            return false;
        }
        let container = r.node(&self.doc, d - 1);
        if !matches!(
            container.kind.as_str(),
            "blockquote" | "callout" | "detailsContent"
        ) {
            return false;
        }
        let idx = r.index_at(d - 1);
        let n = container.content.len();
        if container.is("detailsContent") && n == 1 {
            return self.leave_empty_toggle_content(&r);
        }
        if idx == n - 1 && n > 1 {
            return self.move_line_out(&r, true);
        }
        if idx == 0 && n > 1 {
            return self.move_line_out(&r, false);
        }
        false
    }

    /// Move the text block at `r` out of its container, to just after (or before) the container.
    fn move_line_out(&mut self, r: &ResolvedPos, after: bool) -> bool {
        let d = r.depth();
        let mut container_d = d - 1;
        // A toggle's content leaves its whole toggle.
        if r.node(&self.doc, container_d).is("detailsContent") {
            container_d -= 1;
        }
        let line_path = r.path.clone();
        let line = self.doc.at(&line_path).clone();
        let cpath = r.path_to(container_d);
        let outer_path = r.path_to(container_d - 1);
        let cidx = r.index_at(container_d - 1);
        let c_before = r.before(container_d);
        // Remove the line.
        let lp = &line_path[..line_path.len() - 1];
        self.doc
            .at_mut(lp)
            .content
            .remove(*line_path.last().unwrap());
        let csize = self.doc.at(&cpath).node_size();
        let emptied = self.doc.at(&cpath).content.is_empty();
        let outer = self.doc.at_mut(&outer_path);
        if emptied {
            // Its only line: the container goes (unwrapped).
            outer.content[cidx] = line;
            self.sel = Selection::caret(c_before + 1);
        } else if after {
            outer.content.insert(cidx + 1, line);
            self.sel = Selection::caret(c_before + csize + 1);
        } else {
            outer.content.insert(cidx, line);
            self.sel = Selection::caret(c_before + 1);
        }
        true
    }

    /// Enter in a closed toggle's summary: a new line after the toggle.
    fn enter_in_summary(&mut self) -> bool {
        let Some(pos) = self.sel.head() else {
            return false;
        };
        let r = self.resolve(pos);
        if !r.parent(&self.doc).is("detailsSummary") {
            return false;
        }
        let d = r.depth() - 1;
        let after = r.after(&self.doc, d);
        let outer = r.path_to(d - 1);
        let idx = r.index_at(d - 1);
        self.doc
            .at_mut(&outer)
            .content
            .insert(idx + 1, Node::el("paragraph", vec![]));
        self.sel = Selection::caret(after + 1);
        true
    }

    pub fn enter(&mut self) -> bool {
        if let Selection::Node { pos } = self.sel {
            // ProseMirror's createParagraphNear: an empty line after the selected block (before
            // it when it is the first block of its parent).
            let r = self.resolve(pos);
            if node_after(&self.doc, pos).is_some_and(|n| n.is_leaf() && !n.is_inline()) {
                let size = node_after(&self.doc, pos).map_or(0, Node::node_size);
                let parent = r.path.clone();
                let at = if r.parent_offset == 0 {
                    self.doc
                        .at_mut(&parent)
                        .content
                        .insert(r.index, Node::el("paragraph", vec![]));
                    pos
                } else {
                    self.doc
                        .at_mut(&parent)
                        .content
                        .insert(r.index + 1, Node::el("paragraph", vec![]));
                    pos + size
                };
                self.sel = Selection::caret(at + 1);
                return true;
            }
        }
        // The caret right of a picture, a rule or a file card (between blocks): a new line under
        // it takes the caret; left of it, a new line above it and the caret stays by the leaf.
        if let Selection::Text { anchor, head } = self.sel {
            if anchor == head && self.focus == Focus::Doc && self.at_leaf_gap(head) {
                let after_leaf = node_before(&self.doc, head).is_some_and(is_block_leaf);
                let r = self.resolve(head);
                let parent = r.path.clone();
                self.doc
                    .at_mut(&parent)
                    .content
                    .insert(r.index, Node::el("paragraph", vec![]));
                self.sel = Selection::caret(if after_leaf { head + 1 } else { head + 2 });
                return true;
            }
        }
        let Some(pos) = self.sel.head() else {
            return self.split_block();
        };
        let r = self.resolve(pos);
        if r.parent(&self.doc).is("codeBlock") {
            // A third Enter at the end of a code block (after two empty lines) leaves it:
            // the empty lines go and a paragraph follows (TipTap's exitOnTripleEnter).
            let code = r.parent(&self.doc);
            if self.sel.is_empty() && r.at_end(&self.doc) && code.text_content().ends_with("\n\n") {
                let off = r.parent_offset;
                self.splice(&r.path.clone(), off - 2, off, vec![]);
                let after = self.resolve(pos - 2).after(&self.doc, r.depth());
                let parent = r.path[..r.path.len() - 1].to_vec();
                let i = r.path[r.path.len() - 1];
                self.doc
                    .at_mut(&parent)
                    .content
                    .insert(i + 1, Node::el("paragraph", vec![]));
                self.sel = Selection::caret(after + 1);
                return true;
            }
            self.insert_text_raw("\n");
            return true;
        }
        if self.sel.is_empty() {
            if crate::tasks::exit_empty_last_child(self) {
                return true;
            }
            // Empty list item: one level out (smart lists), then out of the list.
            if r.parent(&self.doc).content.is_empty() && r.depth() >= 2 {
                let item = r.node(&self.doc, r.depth() - 1);
                if item.is_list_item() && item.content.len() == 1 {
                    return self.outdent();
                }
            }
            if self.enter_in_summary() {
                return true;
            }
            if self.lift_empty_block() {
                return true;
            }
        }
        if r.depth() >= 2 && r.node(&self.doc, r.depth() - 1).is_list_item() {
            self.delete_selection();
            return self.split_list_item();
        }
        self.split_block()
    }

    /// Insert text without input rules or marks (a line break in code).
    pub(crate) fn insert_text_raw(&mut self, text: &str) {
        self.delete_selection();
        let Some(pos) = self.sel.head() else { return };
        let r = self.resolve(pos);
        self.splice(
            &r.path,
            r.parent_offset,
            r.parent_offset,
            vec![Node::text(text, vec![])],
        );
        self.sel = Selection::caret(pos + crate::node::u16_len(text));
    }

    // ───────────── Backspace / Delete ─────────────

    pub fn backspace(&mut self) -> bool {
        // Right after an input rule: take the rule back, leaving what was typed.
        if let Some((before, after)) = self.rule_undo.take() {
            if self.doc == after.0 && self.sel == after.1 {
                (self.doc, self.sel, self.stored_marks) = before;
                return true;
            }
        }
        if self.delete_selection() {
            return true;
        }
        let Some(pos) = self.sel.head() else {
            return false;
        };
        // The caret right of a picture, a rule or a file card: it goes (as a character would);
        // left of one, the caret goes to the end of the line above.
        if self.at_leaf_gap(pos) {
            return self.backspace_at_gap(pos);
        }
        let r = self.resolve(pos);
        let parent = r.parent(&self.doc);
        // At the start of a toggle's summary the toggle comes apart: the summary becomes a line
        // and the content's lines follow it.
        if parent.is("detailsSummary") && r.at_start() {
            return self.unwrap_toggle(&r);
        }
        // A code block at the very start of the box, or an empty one, becomes a paragraph
        // (TipTap's code block Backspace); so does any other empty non-paragraph line at the
        // start (TipTap's base keymap: clearNodes).
        let at_doc_start = near_text(&self.doc, 0, 1) == pos;
        if (parent.is("codeBlock") && (pos == 1 || parent.content.is_empty()))
            || (at_doc_start
                && parent.is_textblock()
                && !parent.is("paragraph")
                && parent.content.is_empty())
        {
            return self.set_block_type("paragraph", Attrs::new());
        }
        if !r.at_start() {
            // One character (or inline node) back; a surrogate pair counts as one.
            let back = char_before_len(&self.doc, &r);
            let kept = self.deleted_marks_in(pos - back, pos);
            self.delete_range(pos - back, pos);
            self.sel = Selection::caret(pos - back);
            self.keep_deleted_marks(kept);
            return true;
        }
        if crate::tasks::backspace_at_note_start(self) {
            return true;
        }
        let d = r.depth();
        // At the start of a list item's first line: lift the item.
        if d >= 2 && r.node(&self.doc, d - 1).is_list_item() && r.index_at(d - 1) == 0 {
            return self.outdent();
        }
        // An empty last line of a quote, callout or toggle moves out first (blockExit.ts).
        if d >= 2 && r.parent(&self.doc).content.is_empty() {
            let c = r.node(&self.doc, d - 1);
            if matches!(c.kind.as_str(), "blockquote" | "callout" | "detailsContent")
                && r.index_at(d - 1) == c.content.len() - 1
                && c.content.len() > 1
            {
                return self.move_line_out(&r, true);
            }
            if c.is("detailsContent") && c.content.len() == 1 {
                return self.leave_empty_toggle_content(&r);
            }
        }
        self.join_backward(&r)
    }

    fn join_backward(&mut self, r: &ResolvedPos) -> bool {
        let d = r.depth();
        // Find the nearest ancestor (or the block itself) with a sibling before it.
        let mut level = d;
        while level >= 1 && r.index_at(level - 1) == 0 {
            level -= 1;
        }
        if level == 0 {
            // Nothing before at any level: the first line of a quote or callout lifts out of it
            // (ProseMirror's joinBackward falls back to lift; the callout's own Backspace).
            if d >= 2
                && matches!(
                    r.node(&self.doc, d - 1).kind.as_str(),
                    "blockquote" | "callout"
                )
            {
                return self.move_line_out(r, false);
            }
            return false;
        }
        if level < d {
            // First line of a container (a quote, a callout): lift it out of it.
            let c = r.node(&self.doc, d - 1);
            if matches!(c.kind.as_str(), "blockquote" | "callout") {
                return self.move_line_out(r, false);
            }
            return false;
        }
        let parent_path = r.path_to(d - 1);
        let idx = r.index_at(d - 1);
        // An empty line goes and the caret goes to the end of the line drawn above it: a text
        // line's end, a task's title (its own field), or right of a picture, rule or file card.
        let line = r.parent(&self.doc);
        if line.is_textblock() && line.content.is_empty() {
            // The line above on screen: hidden tasks just before are passed over.
            let above = self.shown_sibling(&parent_path, idx, true);
            let end = above.and_then(|a| {
                let hidden = &self.doc.at(&parent_path).content[a + 1..idx];
                let end = r.before(d) - hidden.iter().map(Node::node_size).sum::<usize>();
                self.line_end_before(&parent_path, a, end)
            });
            if let Some(end) = end {
                self.doc.at_mut(&parent_path).content.remove(idx);
                match end {
                    LineEnd::Text(p) | LineEnd::Gap(p) => self.sel = Selection::caret(p),
                    LineEnd::Title(id) => {
                        self.sel = Selection::caret(r.before(d));
                        self.focus = Focus::TaskTitle(id);
                    }
                }
                return true;
            }
        }
        // Just below a hidden task: nothing on screen to join or select there, and text joined into
        // its notes would vanish with it.
        if self.in_hidden_task(near_text(&self.doc, r.before(d), -1))
            || self.is_hidden_line(&self.doc.at(&parent_path).content[idx - 1])
        {
            return true;
        }
        let prev = &self.doc.at(&parent_path).content[idx - 1];
        if prev.is(crate::tasks::TASK) && prev.content.is_empty()
            || prev.is_leaf() && !prev.is_inline()
        {
            // A leaf block (rule, image, task line) before: an empty line goes and the leaf is
            // selected; after a rule or image a line with text deletes the leaf (ProseMirror's
            // joinBackward), after a task line it selects it.
            let prev_size = prev.node_size();
            let prev_pos = r.before(d) - prev_size;
            let empty = r.parent(&self.doc).content.is_empty();
            if !empty && !prev.is(crate::tasks::TASK) {
                self.doc.at_mut(&parent_path).content.remove(idx - 1);
                self.sel = Selection::caret(r.pos - prev_size);
                return true;
            }
            if empty {
                self.doc.at_mut(&parent_path).content.remove(idx);
            }
            self.sel = Selection::Node { pos: prev_pos };
            return true;
        }
        // Join into the deepest last text block before.
        let Some((tb_path, tb_end)) = last_textblock(&self.doc, &parent_path, idx - 1, r.before(d))
        else {
            return false;
        };
        if self.doc.at(&tb_path).is(crate::tasks::TASK) {
            return false;
        }
        let content = r.parent(&self.doc).content.clone();
        self.doc.at_mut(&parent_path).content.remove(idx);
        let tb = self.doc.at_mut(&tb_path);
        tb.content.extend(content);
        tb.normalize();
        // Drop containers emptied on the way (none in practice: the block was a direct sibling).
        self.sel = Selection::caret(tb_end);
        true
    }

    pub fn delete_forward(&mut self) -> bool {
        if self.delete_selection() {
            return true;
        }
        let Some(pos) = self.sel.head() else {
            return false;
        };
        if self.at_leaf_gap(pos) {
            return self.delete_at_gap(pos);
        }
        let r = self.resolve(pos);
        if !r.at_end(&self.doc) {
            let fwd = char_after_len(&self.doc, &r);
            let kept = self.deleted_marks_in(pos, pos + fwd);
            self.delete_range(pos, pos + fwd);
            self.keep_deleted_marks(kept);
            return true;
        }
        // The end of a toggle's summary: nothing joins it to the content.
        if r.parent(&self.doc).is("detailsSummary") {
            return true;
        }
        // A leaf block next (an image, a file card, a rule): a line with text deletes it, an
        // empty line goes and the leaf is selected (ProseMirror's joinForward on an atom).
        let after = r.after(&self.doc, r.depth());
        if node_after(&self.doc, after)
            .is_some_and(|n| n.is_leaf() && !n.is_inline() && !n.is(crate::tasks::TASK))
        {
            let d = r.depth();
            let (parent, idx) = (r.path_to(d - 1), r.index_at(d - 1));
            if r.parent(&self.doc).content.is_empty() {
                self.doc.at_mut(&parent).content.remove(idx);
                self.sel = Selection::Node { pos: r.before(d) };
            } else {
                self.doc.at_mut(&parent).content.remove(idx + 1);
            }
            return true;
        }
        // Join the next text block into this one.
        let after = r.after(&self.doc, r.depth());
        if after >= self.doc.content_size() {
            return false;
        }
        let next = near_text(&self.doc, after, 1);
        let rn = self.resolve(next);
        if self.in_hidden_task(next) {
            return true;
        }
        if !rn.parent(&self.doc).is_textblock() || rn.parent_offset != 0 {
            return false;
        }
        let content = rn.parent(&self.doc).content.clone();
        let size = rn.parent(&self.doc).node_size();
        remove_between(
            &mut self.doc,
            0,
            rn.before(rn.depth()),
            rn.before(rn.depth()) + size,
        );
        let tb = self.doc.at_mut(&r.path);
        tb.content.extend(content);
        tb.normalize();
        self.sel = Selection::caret(pos);
        true
    }

    // ───────────── Marks ─────────────

    pub fn toggle_mark(&mut self, kind: &str) -> bool {
        let (from, to) = self.range();
        let mark = Mark::simple(kind);
        if from == to {
            let current = self
                .stored_marks
                .clone()
                .unwrap_or_else(|| self.marks_at(from));
            let next = if current.iter().any(|m| m.kind == kind) {
                remove_mark(&current, kind)
            } else {
                add_mark(&current, &mark)
            };
            self.stored_marks = Some(next);
            return true;
        }
        let all = self.range_has_mark(from, to, kind);
        if all {
            self.remove_mark_range(from, to, kind);
        } else {
            self.add_mark_range(from, to, &mark);
        }
        true
    }

    /// Whether every bit of text in `from..to` has a mark of `kind`.
    pub fn range_has_mark(&self, from: usize, to: usize, kind: &str) -> bool {
        let mut any = false;
        let mut all = true;
        for_inline_in(&self.doc, from, to, &mut |n| {
            if n.is_text() {
                any = true;
                if !n.marks.iter().any(|m| m.kind == kind) {
                    all = false;
                }
            }
        });
        any && all
    }

    /// The marks every text node in `from..to` has (the marks at `from` when it holds no text).
    pub fn range_marks(&self, from: usize, to: usize) -> Vec<Mark> {
        let mut common: Option<Vec<Mark>> = None;
        for_inline_in(&self.doc, from, to, &mut |n| {
            if n.is_text() {
                match &mut common {
                    None => common = Some(n.marks.clone()),
                    Some(c) => c.retain(|m| n.marks.contains(m)),
                }
            }
        });
        common.unwrap_or_else(|| self.marks_at(from))
    }

    pub fn add_mark_range(&mut self, from: usize, to: usize, mark: &Mark) {
        self.map_inline(from, to, &|n| {
            let mut n = n;
            if n.is_text() || n.is_inline() {
                n.marks = add_mark(&n.marks, mark);
            }
            n
        });
    }

    pub fn remove_mark_range(&mut self, from: usize, to: usize, kind: &str) {
        self.map_inline(from, to, &|n| {
            let mut n = n;
            n.marks = remove_mark(&n.marks, kind);
            n
        });
    }

    /// Remove the marks of `kind` whose attribute `attr` is `value` from `from..to`.
    pub fn remove_mark_where(
        &mut self,
        from: usize,
        to: usize,
        kind: &str,
        attr: &str,
        value: &serde_json::Value,
    ) {
        self.map_inline(from, to, &|n| {
            let mut n = n;
            n.marks
                .retain(|m| !(m.kind == kind && m.attrs.get(attr) == Some(value)));
            n
        });
    }

    /// The web's "Clear formatting" (`unsetAllMarks().clearNodes()`): every mark off the selection
    /// (a caret: nothing typed next is marked), and headings and code blocks in it become
    /// paragraphs, and the blocks come out of lists and quotes (callouts too).
    pub fn clear_formatting(&mut self) -> bool {
        let (from, to) = self.range();
        if from == to {
            self.stored_marks = Some(Vec::new());
        } else {
            self.map_inline(from, to, &|n| {
                let mut n = n;
                n.marks.clear();
                n
            });
        }
        let plain_needed = textblocks_between(&self.doc, from, to)
            .iter()
            .any(|(_, path)| {
                let b = self.doc.at(path);
                b.is("heading") || b.is("codeBlock")
            });
        if plain_needed {
            self.set_block_type("paragraph", Attrs::new());
        }
        // clearNodes also lifts the blocks out of lists and quotes (callouts too).
        let mut guard = 0;
        while guard < 20 {
            guard += 1;
            if let Some(d) = self.list_item_depth() {
                if self.lift_items(d) || self.outdent() {
                    continue;
                }
                break;
            }
            let (f, _) = self.range();
            let r = self.resolve(f);
            let Some(d) = r.find(&self.doc, |n| n.is("blockquote") || n.is("callout")) else {
                break;
            };
            let kind = r.node(&self.doc, d).kind.clone();
            if !self.toggle_wrap(&kind) {
                break;
            }
        }
        true
    }

    /// Apply `f` to the inline content in `from..to`, splitting text at the ends.
    fn map_inline(&mut self, from: usize, to: usize, f: &dyn Fn(Node) -> Node) {
        for (p, path) in textblocks_between(&self.doc, from, to) {
            let block = self.doc.at(&path);
            if block.is("codeBlock") {
                continue;
            }
            let size = block.content_size();
            let a = from.saturating_sub(p + 1).min(size);
            let b = to.saturating_sub(p + 1).min(size);
            if a >= b {
                continue;
            }
            let mid: Vec<Node> = block.inline_slice(a, b).into_iter().map(f).collect();
            self.splice(&path, a, b, mid);
        }
    }

    // ───────────── Block types ─────────────

    /// Set every text block in the selection to `kind` (paragraph, heading, codeBlock).
    pub fn set_block_type(&mut self, kind: &str, attrs: Attrs) -> bool {
        let (from, to) = self.range();
        let blocks = textblocks_between(&self.doc, from, to);
        if blocks.is_empty() {
            return false;
        }
        for (_, path) in blocks {
            let b = self.doc.at_mut(&path);
            let mut n = Node::new(kind, attrs.clone(), std::mem::take(&mut b.content));
            if kind == "codeBlock" {
                let text = n.text_content();
                n.content = if text.is_empty() {
                    vec![]
                } else {
                    vec![Node::text(&text, vec![])]
                };
            }
            *b = n;
        }
        true
    }

    pub fn toggle_heading(&mut self, level: u64) -> bool {
        let (from, _) = self.range();
        let r = self.resolve(from);
        let b = r.parent(&self.doc);
        if b.is("heading") && b.attr("level") == &json!(level) {
            self.set_block_type("paragraph", Attrs::new())
        } else {
            let mut a = Attrs::new();
            a.insert("level".into(), json!(level));
            self.set_block_type("heading", a)
        }
    }

    /// The `language` of the code block around the caret: none outside code blocks, `Some("")`
    /// in one with no language (the web's "Auto-detect").
    pub fn code_language(&self) -> Option<String> {
        let (from, _) = self.range();
        let r = self.resolve(from);
        let b = r.parent(&self.doc);
        b.is("codeBlock")
            .then(|| b.attr("language").as_str().unwrap_or("").to_string())
    }

    /// Set the `language` of every code block in the selection (the web's language select:
    /// an empty name is auto-detect, stored as null). False when no code block is selected or
    /// nothing changes.
    pub fn set_code_language(&mut self, language: &str) -> bool {
        let (from, to) = self.range();
        let want = match language.trim() {
            "" => Value::Null,
            l => json!(l),
        };
        let mut changed = false;
        for (_, path) in textblocks_between(&self.doc, from, to) {
            let b = self.doc.at_mut(&path);
            if b.is("codeBlock") && b.attr("language") != &want {
                b.attrs.insert("language".into(), want.clone());
                changed = true;
            }
        }
        changed
    }

    /// Set the `emoji` of the callout around the caret (the web's icon picker). False outside
    /// callouts, for an empty emoji, or when nothing changes.
    pub fn set_callout_emoji(&mut self, emoji: &str) -> bool {
        let emoji = emoji.trim();
        if emoji.is_empty() {
            return false;
        }
        let (from, _) = self.range();
        let r = self.resolve(from);
        let Some(d) = r.find(&self.doc, |n| n.is("callout")) else {
            return false;
        };
        let path = r.path_to(d);
        let n = self.doc.at_mut(&path);
        let want = json!(emoji);
        if n.attrs.get("emoji") == Some(&want) {
            return false;
        }
        n.attrs.insert("emoji".into(), want);
        true
    }

    /// Tick or untick the checklist item (`taskItem`) around `pos` (the innermost one; the web's
    /// TaskItem checkbox, which sets the item's `checked` attribute). `checked` None flips it.
    /// The caret stays where it is. False outside checklist items or when nothing changes.
    pub fn set_checked(&mut self, pos: usize, checked: Option<bool>) -> bool {
        if pos > self.doc.content_size() {
            return false;
        }
        let r = self.resolve(pos);
        let Some(d) = r.find(&self.doc, |n| n.is("taskItem")) else {
            return false;
        };
        let path = r.path_to(d);
        let n = self.doc.at_mut(&path);
        let now = n.attrs.get("checked") == Some(&json!(true));
        let want = checked.unwrap_or(!now);
        if want == now && n.attrs.contains_key("checked") {
            return false;
        }
        n.attrs.insert("checked".into(), json!(want));
        true
    }

    pub fn toggle_code_block(&mut self) -> bool {
        let (from, _) = self.range();
        if self.resolve(from).parent(&self.doc).is("codeBlock") {
            self.set_block_type("paragraph", Attrs::new())
        } else {
            self.set_block_type("codeBlock", Attrs::new())
        }
    }

    /// Wrap the blocks of the selection in a container (a quote, a callout), or unwrap them.
    pub fn toggle_wrap(&mut self, kind: &str) -> bool {
        let (from, to) = self.range();
        let r = self.resolve(from);
        if let Some(d) = r.find(&self.doc, |n| n.is(kind)) {
            // Unwrap: the container's children take its place.
            let path = r.path_to(d);
            let kids = self.doc.at(&path).content.clone();
            let parent = &path[..path.len() - 1];
            let i = path[path.len() - 1];
            self.doc.at_mut(parent).content.splice(i..=i, kids);
            self.sel = shift_sel(&self.sel, -1);
            return true;
        }
        self.wrap_range(from, to, kind)
    }

    /// The (parent path, first index, last index) of the sibling blocks covering `from..to`.
    pub fn block_range(&self, from: usize, to: usize) -> Option<(Vec<usize>, usize, usize)> {
        let rf = self.resolve(from);
        let rt = self.resolve(to);
        let mut d = rf.shared_depth(&self.doc, to);
        // The range's parent holds blocks: step out of text blocks.
        if rf.node(&self.doc, d).is_textblock() {
            d -= 1;
        }
        if d > rt.depth() || d >= rf.depth() {
            return None;
        }
        Some((rf.path_to(d), rf.index_at(d), rt.index_at(d)))
    }

    pub fn wrap_range(&mut self, from: usize, to: usize, kind: &str) -> bool {
        let Some((path, a, b)) = self.block_range(from, to) else {
            return false;
        };
        let parent = self.doc.at_mut(&path);
        let kids: Vec<Node> = parent.content.drain(a..=b).collect();
        parent.content.insert(a, Node::el(kind, kids));
        self.sel = shift_sel(&self.sel, 1);
        true
    }

    // ───────────── Lists ─────────────

    /// The innermost list item around the selection's start: (depth of the item).
    pub fn list_item_depth(&self) -> Option<usize> {
        let (from, _) = self.range();
        let r = self.resolve(from);
        for d in (1..=r.depth()).rev() {
            let n = r.node(&self.doc, d);
            if n.is_list_item() {
                return Some(d);
            }
            if matches!(
                n.kind.as_str(),
                "codeBlock" | "tableCell" | "tableHeader" | "taskRef"
            ) {
                return None;
            }
        }
        None
    }

    pub fn toggle_list(&mut self, list: &str) -> bool {
        let item = if list == "taskList" {
            "taskItem"
        } else {
            "listItem"
        };
        let (from, to) = self.range();
        let r = self.resolve(from);
        if let Some(d) = self.list_item_depth() {
            let list_d = d - 1;
            let current = r.node(&self.doc, list_d);
            if current.is(list) {
                // Same list: lift the items out of it.
                if self.lift_items(d) {
                    return true;
                }
                let mut guard = 0;
                while self.list_item_depth().is_some() && guard < 10 {
                    if !self.outdent() {
                        break;
                    }
                    guard += 1;
                }
                return true;
            }
            // Another kind of list: change its type (and its items' type).
            let path = r.path_to(list_d);
            let old = self.doc.at(&path).clone();
            let items = old
                .content
                .into_iter()
                .map(|it| {
                    let mut n = Node::new(item, Attrs::new(), it.content);
                    n.marks = vec![];
                    n
                })
                .collect();
            *self.doc.at_mut(&path) = Node::new(list, Attrs::new(), items);
            return true;
        }
        // Wrap each block of the selection in its own item.
        let Some((path, a, b)) = self.block_range(from, to) else {
            return false;
        };
        let coords = self.text_coords();
        let parent = self.doc.at_mut(&path);
        let kids: Vec<Node> = parent.content.drain(a..=b).collect();
        let items = kids.into_iter().map(|k| Node::el(item, vec![k])).collect();
        parent.content.insert(a, Node::el(list, items));
        match coords {
            Some(c) => self.restore_text_coords(c),
            None => self.sel = shift_sel(&self.sel, 2),
        }
        true
    }

    /// The list items of one list that the selection covers: (the list's path, first, last).
    fn selected_items(&self, item_d: usize) -> Option<(Vec<usize>, usize, usize)> {
        let (from, to) = self.range();
        let rf = self.resolve(from);
        let rt = self.resolve(to);
        let list_path = rf.path_to(item_d - 1);
        if rt.depth() < item_d || rt.path_to(item_d - 1) != list_path {
            return None;
        }
        Some((list_path, rf.index_at(item_d - 1), rt.index_at(item_d - 1)))
    }

    /// Lift several selected top-level items of a list out of it at once (their blocks take
    /// their place, splitting the list), as TipTap's liftListItem does over a range.
    fn lift_items(&mut self, item_d: usize) -> bool {
        let Some((list_path, a, b)) = self.selected_items(item_d) else {
            return false;
        };
        if a == b
            || item_d < 2
            || self
                .resolve(self.range().0)
                .node(&self.doc, item_d - 2)
                .is_list_item()
        {
            return false;
        }
        let coords = self.text_coords();
        let list = self.doc.at(&list_path).clone();
        let mut out = Vec::new();
        if a > 0 {
            out.push(list.copy(list.content[..a].to_vec()));
        }
        for it in &list.content[a..=b] {
            out.extend(it.content.iter().cloned());
        }
        if b + 1 < list.content.len() {
            out.push(list.copy(list.content[b + 1..].to_vec()));
        }
        let (parent, i) = list_path.split_at(list_path.len() - 1);
        self.doc.at_mut(parent).content.splice(i[0]..=i[0], out);
        if let Some(c) = coords {
            self.restore_text_coords(c);
        }
        true
    }

    /// Tab in a list: nest the item under the one before it. Nothing before it: nothing happens.
    pub fn indent(&mut self) -> bool {
        let Some(d) = self.list_item_depth() else {
            return false;
        };
        let (from, _) = self.range();
        let r = self.resolve(from);
        let idx = r.index_at(d - 1);
        if idx == 0 {
            return false;
        }
        let list_path = r.path_to(d - 1);
        let list_kind = self.doc.at(&list_path).kind.clone();
        // Several items of the list selected: they all go under the item before the first.
        if let Some((_, a, b)) = self.selected_items(d).filter(|(_, a, b)| b > a) {
            let coords = self.text_coords();
            let list = self.doc.at_mut(&list_path);
            let items: Vec<Node> = list.content.drain(a..=b).collect();
            let prev = &mut list.content[a - 1];
            match prev.content.last_mut() {
                Some(last) if last.is(&list_kind) => last.content.extend(items),
                _ => prev.content.push(Node::el(&list_kind, items)),
            }
            if let Some(c) = coords {
                self.restore_text_coords(c);
            }
            return true;
        }
        let list = self.doc.at_mut(&list_path);
        let item = list.content.remove(idx);
        let prev = &mut list.content[idx - 1];
        match prev.content.last_mut() {
            Some(last) if last.is(&list_kind) => last.content.push(item),
            _ => prev.content.push(Node::el(&list_kind, vec![item])),
        }
        // The item now ends a list inside the item before it. A new list (open token where the
        // item before used to close) keeps the item's position; joining an existing nested list
        // moves it back over that list's and the item's closing tokens.
        let joined = self.doc.at(&list_path).content[idx - 1]
            .content
            .last()
            .is_some_and(|l| l.content.len() > 1);
        let shift: isize = if joined { -2 } else { 0 };
        self.sel = shift_sel(&self.sel, shift);
        true
    }

    /// Shift+Tab in a list (and Enter on an empty item): the item goes one level out; at the top
    /// level it leaves the list. A top-level item lifted out of the middle of a numbered list
    /// splits it, and the part after is marked `continued` (smartLists.ts).
    pub fn outdent(&mut self) -> bool {
        let Some(d) = self.list_item_depth() else {
            return false;
        };
        let (from, _) = self.range();
        let r = self.resolve(from);
        let list_d = d - 1;
        let list_path = r.path_to(list_d);
        let idx = r.index_at(list_d);
        let list = self.doc.at(&list_path).clone();
        let item_start = r.before(d);
        let caret_offset = from - item_start; // within the item
        let nested = list_d >= 1 && r.node(&self.doc, list_d - 1).is_list_item();
        if nested {
            // Into the parent list, after the parent item; following siblings become the item's children.
            let pitem_path = r.path_to(list_d - 1);
            let plist_path = r.path_to(list_d - 2);
            let pidx = r.index_at(list_d - 2);
            let mut item = list.content[idx].clone();
            let following: Vec<Node> = list.content[idx + 1..].to_vec();
            if !following.is_empty() {
                match item.content.last_mut() {
                    Some(l) if l.is(&list.kind) => l.content.extend(following),
                    _ => item.content.push(list.copy(following)),
                }
            }
            let pitem = self.doc.at_mut(&pitem_path);
            let li = pitem.content.len() - 1;
            pitem.content[li].content.truncate(idx);
            if pitem.content[li].content.is_empty() {
                pitem.content.pop();
            }
            let pitem_size = pitem.node_size();
            let plist = self.doc.at_mut(&plist_path);
            plist.content.insert(pidx + 1, item);
            let pitem_before = r.before(list_d - 1);
            self.sel = Selection::caret(pitem_before + pitem_size + caret_offset);
            return true;
        }
        // Top level: the item's blocks replace it, splitting the list.
        let parent_path = r.path_to(list_d - 1);
        let lidx = r.index_at(list_d - 1);
        let before_items: Vec<Node> = list.content[..idx].to_vec();
        let after_items: Vec<Node> = list.content[idx + 1..].to_vec();
        let item = &list.content[idx];
        let mut replacement = Vec::new();
        if !before_items.is_empty() {
            replacement.push(list.copy(before_items.clone()));
        }
        let lead = if before_items.is_empty() {
            0
        } else {
            replacement[0].node_size()
        };
        replacement.extend(item.content.iter().cloned());
        if !after_items.is_empty() {
            let mut rest = list.copy(after_items);
            if list.is("orderedList") && !before_items.is_empty() {
                rest = rest
                    .with_attr("start", json!(1))
                    .with_attr("continued", json!(true));
            }
            replacement.push(rest);
        }
        let parent = self.doc.at_mut(&parent_path);
        parent.content.splice(lidx..=lidx, replacement);
        let list_before = r.before(list_d);
        // The item's first block now starts at list_before + lead.
        self.sel = Selection::caret(list_before + lead + caret_offset - 1);
        true
    }

    // ───────────── Moving blocks ─────────────

    /// Alt+Shift+↑/↓: swap the block at the caret (its top-level-most simple container) with its
    /// neighbour on screen (hidden tasks in between are passed too: one step is one step on screen).
    pub fn move_block(&mut self, up: bool) -> bool {
        let Some(pos) = self.sel.head() else {
            return false;
        };
        let r = self.resolve(pos);
        // The block: the list item when in a list, else the top-level block.
        let d = (1..=r.depth())
            .find(|&d| r.node(&self.doc, d).is_list_item())
            .unwrap_or(1);
        let parent_path = r.path_to(d - 1);
        let idx = r.index_at(d - 1);
        let Some(other) = self.shown_sibling(&parent_path, idx, up) else {
            return false;
        };
        let kids = &mut self.doc.at_mut(&parent_path).content;
        let block = kids.remove(idx);
        kids.insert(other, block);
        let passed = if up {
            &kids[other + 1..=idx]
        } else {
            &kids[idx..other]
        };
        let by = passed.iter().map(Node::node_size).sum::<usize>() as isize;
        self.sel = shift_sel(&self.sel, if up { -by } else { by });
        true
    }

    /// Drag a block to another place in the box: the block at engine position `from` (its list
    /// item when in a list, else its top-level block) goes before or after the block at `to`.
    /// A list item dropped on a list item joins that list when both are the same kind of item,
    /// else it becomes a one-item list of its own kind next to the target's list. A list item
    /// dropped on another block gets wrapped in a copy of its list; a plain block dropped on a
    /// list item goes before or after the target's whole list. Refused (false): either position
    /// outside a block, `to` inside the moved block, or no change. One undo step; the caret
    /// lands in the moved block.
    pub fn move_block_to(&mut self, from: usize, to: usize, after: bool) -> bool {
        let size = self.doc.content_size();
        if from > size || to > size {
            return false;
        }
        let (Some(src), Some(tgt)) = (self.block_path_at(from), self.block_path_at(to)) else {
            return false;
        };
        if tgt.starts_with(&src) {
            return false;
        }
        let src_is_item = self.doc.at(&src).is_list_item();
        let tgt_is_item = self.doc.at(&tgt).is_list_item();
        // Where the block goes, as the path of its new parent and the index among its children.
        // Worked out against the tree before the removal, then adjusted for it.
        let (mut dest_parent, mut dest_idx, wrap) = if src_is_item && tgt_is_item {
            if self.doc.at(&src).kind == self.doc.at(&tgt).kind {
                (
                    tgt[..tgt.len() - 1].to_vec(),
                    tgt[tgt.len() - 1] + after as usize,
                    false,
                )
            } else {
                let list = &tgt[..tgt.len() - 1];
                (
                    list[..list.len() - 1].to_vec(),
                    list[list.len() - 1] + after as usize,
                    true,
                )
            }
        } else if src_is_item {
            (
                tgt[..tgt.len() - 1].to_vec(),
                tgt[tgt.len() - 1] + after as usize,
                true,
            )
        } else if tgt_is_item {
            let list = &tgt[..tgt.len() - 1];
            (
                list[..list.len() - 1].to_vec(),
                list[list.len() - 1] + after as usize,
                false,
            )
        } else {
            (
                tgt[..tgt.len() - 1].to_vec(),
                tgt[tgt.len() - 1] + after as usize,
                false,
            )
        };
        // Dropping a block next to itself changes nothing.
        if dest_parent == src[..src.len() - 1]
            && (dest_idx == src[src.len() - 1] || dest_idx == src[src.len() - 1] + 1)
            && !wrap
        {
            return false;
        }
        self.checkpoint();
        // Take the block out (and its list when that leaves it empty).
        let (sp, si) = (src[..src.len() - 1].to_vec(), src[src.len() - 1]);
        let node = self.doc.at_mut(&sp).content.remove(si);
        let mut removed: Vec<Vec<usize>> = vec![src.clone()];
        let mut list_copy: Option<Node> = None;
        if src_is_item {
            let list = self.doc.at(&sp);
            list_copy = Some(list.copy(vec![]));
            if list.content.is_empty() {
                let (lp, li) = (sp[..sp.len() - 1].to_vec(), sp[sp.len() - 1]);
                self.doc.at_mut(&lp).content.remove(li);
                removed.push(sp.clone());
            }
        }
        // A removal before the destination (among its ancestors' children) shifts it up.
        for r in &removed {
            let (rp, ri) = (&r[..r.len() - 1], r[r.len() - 1]);
            if dest_parent.len() > rp.len()
                && dest_parent.starts_with(rp)
                && dest_parent[rp.len()] > ri
            {
                dest_parent[rp.len()] -= 1;
            } else if dest_parent == rp && dest_idx > ri {
                dest_idx -= 1;
            }
        }
        let node = match (wrap, list_copy) {
            // A new list of its own type: an ordered one starts at 1 (listDrop.ts).
            (true, Some(l)) if l.is("orderedList") => l
                .copy(vec![node])
                .with_attr("start", json!(1))
                .with_attr("continued", json!(false)),
            (true, Some(l)) => l.copy(vec![node]),
            _ => node,
        };
        let parent = self.doc.at_mut(&dest_parent);
        let dest_idx = dest_idx.min(parent.content.len());
        parent.content.insert(dest_idx, node);
        // Before the moved block: the sum of what precedes it on its way down.
        let mut path = dest_parent.clone();
        path.push(dest_idx);
        let (mut at, mut n) = (0usize, &self.doc);
        for (k, &i) in path.iter().enumerate() {
            at += n.content[..i].iter().map(Node::node_size).sum::<usize>();
            n = &n.content[i];
            if k + 1 < path.len() {
                at += 1;
            }
        }
        self.sel = Selection::caret(near_text(&self.doc, at + 1, 1));
        self.checkpoint();
        true
    }

    // ───────────── After every change ─────────────

    /// What runs after every input (TipTap's appendTransaction plugins): the trailing paragraph.
    pub fn finish(&mut self) {
        // Composition text is provisional: nothing is written (or task-synced) until commit.
        if self.composition.is_some() {
            return;
        }
        fill_toggles(&mut self.doc);
        self.sync_picks();
        let last_is_para = self.doc.content.last().is_some_and(|n| n.is("paragraph"));
        if !last_is_para {
            self.doc.content.push(Node::el("paragraph", vec![]));
            // TipTap's trailing paragraph is a transaction of its own, after which undoInputRule
            // has nothing to take back (README Quirks).
            self.rule_undo = None;
        }
        self.sync_tasks();
        if let Some(b) = &mut self.binding {
            b.write(&self.doc, &self.last_sel, &self.sel);
        }
        self.last_sel = self.sel.clone();
    }

    /// An editor on what `field` of `doc` holds now, bound to it, with the caret at the start
    /// of the first text block. Opening writes the trailing paragraph when it's missing.
    pub fn open(
        doc: nv_model::yrs::Doc,
        field: &str,
        tasks: Box<dyn crate::tasks::TaskHost>,
        clock: crate::bind::Clock,
    ) -> Editor {
        let mut tree = crate::bind::read_tree(&doc, field);
        if !tree.content.last().is_some_and(|n| n.is("paragraph")) {
            tree.content.push(Node::el("paragraph", vec![]));
        }
        let caret = Selection::caret(near_text(&tree, 0, 1));
        let mut ed = Editor::new(tree, caret);
        ed.tasks = tasks;
        // The trailing paragraph lives in the editor's tree only: opening writes nothing, and the
        // first real edit writes it (`Binding::write`).
        ed.binding = Some(crate::bind::Binding::new_lazy(doc, field, clock));
        ed
    }

    /// Bind the editor to `field` of a page doc: the tree is written there, and undo starts.
    pub fn bind(&mut self, doc: nv_model::yrs::Doc, field: &str, clock: crate::bind::Clock) {
        self.binding = Some(crate::bind::Binding::new(doc, field, &self.doc, clock));
    }

    /// The selection now is where the next change starts: its undo puts the caret back here. Call
    /// before each change (`EditorSession` does on every call): the caret may have moved since
    /// the last change (a click, an arrow key, the platform's own moves), and without this undo
    /// would put it back where the last change left it, or at the box's start after opening.
    /// Not during a composition (its text began where the composition started).
    pub fn note_selection(&mut self) {
        if self.composition.is_none() {
            self.last_sel = self.sel.clone();
        }
    }

    /// Record the current state as its own undo step: what comes next starts a new one.
    pub fn checkpoint(&mut self) {
        if self.composition.is_some() {
            return;
        }
        if let Some(b) = &mut self.binding {
            b.write(&self.doc, &self.last_sel, &self.sel);
            b.stop_capturing();
        }
        self.last_sel = self.sel.clone();
    }

    /// Whether `undo` would change something (an open composition counts: undo commits it
    /// first, then undoes that).
    pub fn can_undo(&self) -> bool {
        self.composition.is_some() || self.binding.as_ref().is_some_and(|b| b.can_undo())
    }

    pub fn can_redo(&self) -> bool {
        self.composition.is_none() && self.binding.as_ref().is_some_and(|b| b.can_redo())
    }

    /// Join a page's undo (`bind::PageSeq`): this editor's undo steps are stamped from it.
    pub fn set_page_seq(&mut self, seq: std::sync::Arc<crate::bind::PageSeq>) {
        if let Some(b) = &mut self.binding {
            b.set_page_seq(seq);
        }
    }

    /// The page stamps of every undo (or redo) step, oldest first (see `Binding::page_stamps`).
    pub fn page_stamps(&self, undo: bool) -> Vec<u64> {
        self.binding
            .as_ref()
            .map_or_else(Vec::new, |b| b.page_stamps(undo))
    }

    /// The page stamp of the newest undo step (see `Binding::top_undo_seq`). An open composition
    /// counts as newest.
    pub fn top_undo_seq(&self) -> Option<u64> {
        self.binding.as_ref()?.top_undo_seq()
    }

    pub fn top_redo_seq(&self) -> Option<u64> {
        self.binding.as_ref()?.top_redo_seq()
    }

    pub fn undo(&mut self) -> bool {
        self.end_composition();
        let Some(b) = &mut self.binding else {
            return false;
        };
        let Some((doc, sel)) = b.undo() else {
            return true;
        };
        let sel = collapse_into_restored(&self.doc, &doc, sel);
        self.apply_history(doc, sel);
        true
    }

    pub fn redo(&mut self) -> bool {
        self.end_composition();
        let Some(b) = &mut self.binding else {
            return false;
        };
        let Some((doc, sel)) = b.redo() else {
            return true;
        };
        self.apply_history(doc, sel);
        true
    }

    fn apply_history(&mut self, doc: Node, sel: Selection) {
        self.doc = doc;
        let size = self.doc.content_size();
        self.sel = match sel {
            Selection::Text { anchor, head } => Selection::Text {
                anchor: anchor.min(size),
                head: head.min(size),
            },
            other => other,
        };
        self.stored_marks = None;
        self.deleted_marks = None;
        self.focus = Focus::Doc;
        self.sync_tasks();
        self.last_sel = self.sel.clone();
    }

    pub fn select_all(&mut self) -> bool {
        self.sel = Selection::All;
        true
    }
}

// ───────────── Helpers ─────────────

pub fn node_after(doc: &Node, pos: usize) -> Option<&Node> {
    let r = resolve(doc, pos);
    r.parent(doc).content.get(r.index).filter(|_| {
        // Only when pos is at the child's start.
        let mut p = 0;
        for c in &r.parent(doc).content[..r.index] {
            p += c.node_size();
        }
        p == r.parent_offset
    })
}

fn is_block_leaf(n: &Node) -> bool {
    n.is_leaf() && !n.is_inline()
}

/// The node ending at `pos`, when `pos` is at a child boundary.
fn node_before(doc: &Node, pos: usize) -> Option<&Node> {
    let r = resolve(doc, pos);
    let p = r.parent(doc);
    let sum: usize = p.content[..r.index.min(p.content.len())]
        .iter()
        .map(Node::node_size)
        .sum();
    (r.index > 0 && sum == r.parent_offset).then(|| &p.content[r.index - 1])
}

/// ProseMirror's `Selection.near`: the nearest valid selection from `pos`, looking in `dir`
/// (1 forward, -1 back) first: a caret in a text block, or a block leaf (an image, a file card)
/// selected.
pub fn near_sel(doc: &Node, pos: usize, dir: i32) -> Selection {
    let size = doc.content_size();
    for d in [dir, -dir] {
        let mut p = pos as i64;
        while p >= 0 && p as usize <= size {
            let q = p as usize;
            if resolve(doc, q).parent(doc).is_textblock() {
                return Selection::caret(q);
            }
            if d > 0 {
                if node_after(doc, q).is_some_and(is_block_leaf) {
                    return Selection::Node { pos: q };
                }
            } else if let Some(n) = node_before(doc, q).filter(|n| is_block_leaf(n)) {
                return Selection::Node {
                    pos: q - n.node_size(),
                };
            }
            p += d as i64;
        }
    }
    Selection::caret(near_text(doc, pos, dir))
}

/// What opening a box adds to its tree: a toggle's missing parts and the trailing paragraph.
pub(crate) fn normalize_loaded(doc: &mut Node) {
    fill_toggles(doc);
    if !doc.content.last().is_some_and(|n| n.is("paragraph")) {
        doc.content.push(Node::el("paragraph", vec![]));
    }
}

/// A toggle always has its summary and a content with a line in it (the schema's fill).
fn fill_toggles(n: &mut Node) {
    for c in &mut n.content {
        if c.is("details") {
            if c.content.len() == 1 {
                c.content.push(Node::el("detailsContent", vec![]));
            }
            if let Some(body) = c.content.get_mut(1).filter(|b| b.content.is_empty()) {
                body.content.push(Node::el("paragraph", vec![]));
            }
        }
        if !c.is_textblock() && !c.is_leaf() {
            fill_toggles(c);
        }
    }
}

impl Editor {
    /// Backspace at the start of a toggle's summary: the toggle is gone, its summary a line and
    /// its content's lines after it.
    fn unwrap_toggle(&mut self, r: &ResolvedPos) -> bool {
        let d = r.depth();
        let (outer, idx) = (r.path_to(d - 2), r.index_at(d - 2));
        let details = r.node(&self.doc, d - 1).clone();
        let mut lines = vec![Node::el("paragraph", details.content[0].content.clone())];
        if let Some(body) = details.content.get(1) {
            lines.extend(body.content.iter().cloned());
        }
        let before = r.before(d - 1);
        self.doc.at_mut(&outer).content.splice(idx..=idx, lines);
        self.sel = Selection::caret(before + 1);
        true
    }

    /// Enter or Backspace on the only, empty line of a toggle's content: a line after the
    /// toggle takes the caret (the content keeps its empty line, as the schema needs one).
    pub(crate) fn leave_empty_toggle_content(&mut self, r: &ResolvedPos) -> bool {
        let d = r.depth();
        let (outer, idx) = (r.path_to(d - 3), r.index_at(d - 3));
        let after = r.after(&self.doc, d - 2);
        self.doc
            .at_mut(&outer)
            .content
            .insert(idx + 1, Node::el("paragraph", vec![]));
        self.sel = Selection::caret(after + 1);
        true
    }
}

/// The nearest position in a text block from `pos`, searching in `dir` (-1 back, 1 forward) first.
pub fn near_text(doc: &Node, pos: usize, dir: i32) -> usize {
    let size = doc.content_size();
    let ok = |p: usize| resolve(doc, p).parent(doc).is_textblock();
    if ok(pos) {
        return pos;
    }
    let mut order: Vec<i32> = vec![dir, -dir];
    order.dedup();
    for d in order {
        let mut p = pos as i64;
        loop {
            p += d as i64;
            if p < 0 || p as usize > size {
                break;
            }
            if ok(p as usize) {
                return p as usize;
            }
        }
    }
    pos
}

fn char_before_len(doc: &Node, r: &ResolvedPos) -> usize {
    let parent = r.parent(doc);
    let mut p = 0;
    for c in &parent.content {
        let size = c.node_size();
        if r.parent_offset <= p + size && r.parent_offset > p {
            if c.is_text() {
                let off = r.parent_offset - p;
                let b = crate::node::byte_at(&c.text, off);
                return c.text[..b].chars().last().map_or(1, char::len_utf16);
            }
            return 1;
        }
        p += size;
    }
    1
}

fn char_after_len(doc: &Node, r: &ResolvedPos) -> usize {
    let parent = r.parent(doc);
    let mut p = 0;
    for c in &parent.content {
        let size = c.node_size();
        if r.parent_offset >= p && r.parent_offset < p + size {
            if c.is_text() {
                let b = crate::node::byte_at(&c.text, r.parent_offset - p);
                return c.text[b..].chars().next().map_or(1, char::len_utf16);
            }
            return 1;
        }
        p += size;
    }
    1
}

/// Remove every node lying wholly in `a..b` (positions), recursing into partly covered ones.
/// Containers left empty and invalid go too.
pub fn remove_between(node: &mut Node, start: usize, a: usize, b: usize) {
    let mut p = start;
    let mut i = 0;
    while i < node.content.len() {
        let size = node.content[i].node_size();
        let (s, e) = (p, p + size);
        if s >= a && e <= b {
            node.content.remove(i);
            p = e;
            continue;
        }
        if e > a && s < b && !node.content[i].is_leaf() && !node.content[i].is_textblock() {
            remove_between(&mut node.content[i], s + 1, a, b);
            let c = &node.content[i];
            let kinds: Vec<&str> = c.content.iter().map(|n| n.kind.as_str()).collect();
            if c.content.is_empty() && !schema().valid_content(&c.kind, &kinds) {
                node.content.remove(i);
                p = e;
                continue;
            }
        }
        p = e;
        i += 1;
    }
}

/// The end of the line drawn last in a block (`Editor::line_end_before`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LineEnd {
    /// The end of a text line.
    Text(usize),
    /// A task line's title (its notes folded or none).
    Title(String),
    /// Right of a picture, a rule or a file card (between blocks).
    Gap(usize),
}

impl Editor {
    /// Is this a task line the view hides now (`hidden_tasks`)?
    pub(crate) fn is_hidden_line(&self, n: &Node) -> bool {
        n.is(crate::tasks::TASK)
            && n.attr("taskId")
                .as_str()
                .is_some_and(|id| self.hidden_tasks.iter().any(|h| h == id))
    }

    /// Is `pos` in the notes of a task the view hides?
    pub(crate) fn in_hidden_task(&self, pos: usize) -> bool {
        let r = self.resolve(pos);
        (1..=r.depth()).any(|d| self.is_hidden_line(r.node(&self.doc, d)))
    }

    /// The nearest shown block before (`up`) or after the one at `parent[i]`, among its siblings.
    pub(crate) fn shown_sibling(&self, parent: &[usize], i: usize, up: bool) -> Option<usize> {
        let kids = &self.doc.at(parent).content;
        if up {
            (0..i).rev().find(|&k| !self.is_hidden_line(&kids[k]))
        } else {
            (i + 1..kids.len()).find(|&k| !self.is_hidden_line(&kids[k]))
        }
    }

    /// The end of the last line drawn for the block at `parent[idx]`, which ends at `end_of_node`:
    /// the deepest last text line, a task line whose notes aren't shown, or a leaf block.
    pub(crate) fn line_end_before(
        &self,
        parent: &[usize],
        idx: usize,
        end_of_node: usize,
    ) -> Option<LineEnd> {
        let mut path = parent.to_vec();
        path.push(idx);
        let mut end = end_of_node;
        loop {
            let n = self.doc.at(&path);
            if n.is_textblock() {
                return Some(LineEnd::Text(end - 1));
            }
            if n.is(crate::tasks::TASK) {
                let id = n.attr("taskId").as_str().unwrap_or("").to_string();
                if n.content.is_empty() || self.folded_tasks.contains(&id) {
                    return Some(LineEnd::Title(id));
                }
            } else if n.is_leaf() {
                return (!n.is_inline()).then_some(LineEnd::Gap(end));
            }
            if n.content.is_empty() {
                return None;
            }
            // A task whose notes are all hidden shows only its own line.
            let Some(last) = self.shown_sibling(&path, n.content.len(), true) else {
                return n
                    .is(crate::tasks::TASK)
                    .then(|| LineEnd::Title(n.attr("taskId").as_str().unwrap_or("").to_string()));
            };
            let after = &n.content[last + 1..];
            end -= 1 + after.iter().map(Node::node_size).sum::<usize>();
            path.push(last);
        }
    }

    /// Backspace with the caret between blocks next to a leaf (`at_leaf_gap`): right of a leaf,
    /// the leaf goes (right of the leaf before it, if any, the caret stays; else it goes to the
    /// end of the text above); left of one, the caret goes to the end of the text above.
    fn backspace_at_gap(&mut self, pos: usize) -> bool {
        let Some(size) = node_before(&self.doc, pos)
            .filter(|n| is_block_leaf(n))
            .map(Node::node_size)
        else {
            let to = near_text(&self.doc, pos, -1);
            self.sel = Selection::caret(to);
            return to != pos;
        };
        let r = self.resolve(pos);
        let parent = r.path.clone();
        self.doc.at_mut(&parent).content.remove(r.index - 1);
        let at = pos - size;
        self.sel = if node_before(&self.doc, at).is_some_and(is_block_leaf) {
            Selection::caret(at)
        } else {
            Selection::caret(near_text(&self.doc, at, -1))
        };
        true
    }

    /// Delete with the caret between blocks next to a leaf: a leaf right of the caret goes (the
    /// caret stays); otherwise the caret goes to the start of the text below.
    fn delete_at_gap(&mut self, pos: usize) -> bool {
        if node_after(&self.doc, pos).is_some_and(is_block_leaf) {
            let r = self.resolve(pos);
            let parent = r.path.clone();
            self.doc.at_mut(&parent).content.remove(r.index);
            if !self.at_leaf_gap(pos) {
                self.sel = Selection::caret(near_text(&self.doc, pos, 1));
            }
            return true;
        }
        let to = near_text(&self.doc, pos, 1);
        self.sel = Selection::caret(to);
        to != pos
    }
}

/// The deepest last text block inside `parent.content[idx]` (path, and the position at its content's end).
fn last_textblock(
    doc: &Node,
    parent: &[usize],
    idx: usize,
    end_of_node: usize,
) -> Option<(Vec<usize>, usize)> {
    let mut path = parent.to_vec();
    path.push(idx);
    let mut end = end_of_node; // position after the node
    loop {
        let n = doc.at(&path);
        if n.is_textblock() {
            return Some((path, end - 1));
        }
        if n.is_leaf() || n.content.is_empty() || n.is(crate::tasks::TASK) {
            return if n.is(crate::tasks::TASK) {
                Some((path, end))
            } else {
                None
            };
        }
        end -= 1;
        path.push(n.content.len() - 1);
    }
}

fn for_inline_in(doc: &Node, from: usize, to: usize, f: &mut dyn FnMut(&Node)) {
    doc.descendants(&mut |n, p| {
        if p + n.node_size() <= from || p >= to {
            return !n.is_inline() && p < to;
        }
        if n.is_inline() {
            f(n);
            return false;
        }
        true
    });
}

/// A text selection as (text block index, offset in it) for anchor and head: for edits that move
/// blocks around without adding or removing text blocks (list nesting, wrapping), which then put
/// the selection back with `restore_text_coords`.
pub(crate) type TextCoords = ((usize, usize), (usize, usize));

impl Editor {
    pub(crate) fn text_coords(&self) -> Option<TextCoords> {
        let Selection::Text { anchor, head } = self.sel else {
            return None;
        };
        let blocks = textblocks_between(&self.doc, 0, self.doc.content_size());
        let at = |p: usize| {
            blocks.iter().enumerate().find_map(|(i, (before, path))| {
                let size = self.doc.at(path).content_size();
                (p > *before && p <= before + 1 + size).then(|| (i, p - before - 1))
            })
        };
        Some((at(anchor)?, at(head)?))
    }

    pub(crate) fn restore_text_coords(&mut self, c: TextCoords) {
        let blocks = textblocks_between(&self.doc, 0, self.doc.content_size());
        let pos = |(i, off): (usize, usize)| blocks.get(i).map(|(before, _)| before + 1 + off);
        if let (Some(a), Some(h)) = (pos(c.0), pos(c.1)) {
            self.sel = Selection::text(a, h);
        }
    }
}

/// Shift a selection's positions (after wrapping or unwrapping around it).
pub fn shift_sel(sel: &Selection, by: isize) -> Selection {
    let m = |p: usize| (p as isize + by).max(0) as usize;
    match *sel {
        Selection::Text { anchor, head } => Selection::Text {
            anchor: m(anchor),
            head: m(head),
        },
        Selection::Node { pos } => Selection::Node { pos: m(pos) },
        Selection::All => Selection::All,
    }
}

pub fn attrs(v: Value) -> Attrs {
    v.as_object().cloned().unwrap_or_default()
}

/// The doc as a flat token list (one per position), to find what an undo re-inserted.
fn tokens(n: &Node, out: &mut Vec<String>) {
    for c in &n.content {
        if c.is_text() {
            for u in c.text.encode_utf16() {
                out.push(format!("{u}{:?}", c.marks));
            }
        } else if c.is_leaf() {
            out.push(format!("<{} {:?}/>", c.kind, c.attrs));
        } else {
            out.push(format!("<{} {:?}>", c.kind, c.attrs));
            tokens(c, out);
            out.push(format!("</{}>", c.kind));
        }
    }
}

/// A selection restored by undo whose ends fall inside content the undo put back resolves to the
/// start of that content, as yrs relative positions on deleted items do in today's editor. A caret
/// right after it stays there: undoing a Backspace puts the caret back at the end of the text it
/// brings back, where it was (a range still collapses to the start, as today's editor does).
fn collapse_into_restored(before: &Node, after: &Node, sel: Selection) -> Selection {
    let (mut a, mut b) = (Vec::new(), Vec::new());
    tokens(before, &mut a);
    tokens(after, &mut b);
    if b.len() <= a.len() {
        return sel;
    }
    let mut pre = 0;
    while pre < a.len() && a[pre] == b[pre] {
        pre += 1;
    }
    let mut suf = 0;
    while suf < a.len() - pre && a[a.len() - 1 - suf] == b[b.len() - 1 - suf] {
        suf += 1;
    }
    let end = b.len() - suf;
    let m = |p: usize| if p >= pre && p <= end { pre } else { p };
    match sel {
        Selection::Text { anchor, head } if anchor == head && head == end && end > pre => sel,
        Selection::Text { anchor, head } => Selection::Text {
            anchor: m(anchor),
            head: m(head),
        },
        other => other,
    }
}

#[cfg(test)]
mod clear_formatting_tests {
    use super::*;
    use crate::bind::Clock;
    use crate::notation::{parse, serialize};

    fn run(src: &str) -> (String, Editor) {
        let (doc, sel) = parse(src).unwrap();
        let mut ed = Editor::new(doc, sel.unwrap_or(Selection::caret(1)));
        ed.bind(nv_model::new_doc(), "default", Clock::manual());
        assert_eq!(ed.command("clearFormatting", &json!({})), Ok(true));
        (serialize(&ed.doc, Some(&ed.sel), &|_, v| v.clone()), ed)
    }

    #[test]
    fn marks_come_off_the_selection() {
        let (out, _) = run("<paragraph>a [<bold>b</bold><italic>c</italic>] d</paragraph>");
        assert!(
            !out.contains("<bold>") && !out.contains("<italic>"),
            "{out}"
        );
        assert!(out.contains("bc"), "{out}");
        // Marks outside the selection stay.
        let (out, _) = run("<paragraph><bold>x</bold> [<italic>y</italic>]</paragraph>");
        assert!(
            out.contains("<bold>x</bold>") && !out.contains("<italic>"),
            "{out}"
        );
    }

    #[test]
    fn a_caret_clears_the_typing_marks() {
        let (_, ed) = run("<paragraph><bold>ab|</bold></paragraph>");
        assert_eq!(ed.stored_marks, Some(Vec::new()));
    }

    #[test]
    fn headings_and_code_blocks_become_paragraphs() {
        let (out, _) = run("<heading level=2>[<bold>Title</bold>]</heading>");
        assert!(
            out.starts_with("<paragraph>") && !out.contains("heading"),
            "{out}"
        );
        let (out, _) = run("<codeBlock>co|de</codeBlock>");
        assert!(
            out.contains("<paragraph>") && !out.contains("codeBlock"),
            "{out}"
        );
    }

    #[test]
    fn lists_and_quotes_are_lifted() {
        let (out, _) =
            run("<bulletList><listItem><paragraph>it|em</paragraph></listItem></bulletList>");
        assert!(
            !out.contains("bulletList") && !out.contains("listItem"),
            "{out}"
        );
        assert!(out.contains("<paragraph>"), "{out}");
        let (out, _) = run("<orderedList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>tw|o</paragraph></listItem></orderedList>");
        assert!(
            out.contains("<orderedList>")
                && out.contains("one")
                && !out.contains("<listItem><paragraph>two"),
            "{out}"
        );
        let (out, _) = run("<blockquote><paragraph>quo|ted</paragraph></blockquote>");
        assert!(
            !out.contains("blockquote") && out.contains("quo|ted"),
            "{out}"
        );
        // A heading in a quote in a list: everything comes off.
        let (out, _) = run("<bulletList><listItem><paragraph>x</paragraph></listItem></bulletList><blockquote><heading level=1>h|i</heading></blockquote>");
        assert!(
            !out.contains("blockquote") && !out.contains("heading") && out.contains("h|i"),
            "{out}"
        );
    }
}

#[cfg(test)]
mod gap_and_blank_line_tests {
    //! The caret right of a picture (typing and Enter there) and Backspace on an empty line
    //! (Devon's Mac reports, TestFlight 1.99.615).
    use super::*;
    use crate::notation::{canonical, parse, serialize};

    const IMG: &str = "<image src=\"/u/x.png\"/>";

    fn editor(src: &str) -> Editor {
        let (doc, sel) = parse(src).unwrap();
        Editor::new(doc, sel.unwrap_or(Selection::caret(1)))
    }

    fn at(src: &str, caret: usize) -> Editor {
        let mut ed = editor(src);
        ed.sel = Selection::caret(caret);
        ed
    }

    fn doc_is(ed: &Editor, want: &str) {
        assert_eq!(
            serialize(&ed.doc, None, &|_, v| v.clone()),
            canonical(want, false).unwrap()
        );
    }

    #[test]
    fn a_click_right_of_a_picture_is_the_spot_after_it() {
        let ed = editor(&format!(
            "<paragraph>a</paragraph>{IMG}<paragraph>b</paragraph>"
        ));
        // "a\n\u{fffc}\nb": the end of the picture's line is offset 3, the position after it 4.
        assert_eq!(ed.view_offset_to_pos(3), 4);
        assert_eq!(ed.pos_to_view_offset(4), 3);
        assert!(ed.at_leaf_gap(4));
        assert!(ed.at_leaf_gap(3));
        assert!(!ed.at_leaf_gap(2));
    }

    #[test]
    fn typing_right_of_a_picture_makes_a_line_after_it() {
        let mut ed = at(
            &format!("<paragraph>a</paragraph>{IMG}<paragraph>b</paragraph>"),
            4,
        );
        ed.insert_text("x");
        ed.insert_text("y");
        ed.finish();
        doc_is(
            &ed,
            &format!(
                "<paragraph>a</paragraph>{IMG}<paragraph>xy</paragraph><paragraph>b</paragraph>"
            ),
        );
        assert_eq!(ed.sel, Selection::caret(7));
    }

    #[test]
    fn typing_right_of_the_last_picture() {
        let mut ed = at(
            &format!("<paragraph>a</paragraph>{IMG}<paragraph></paragraph>"),
            4,
        );
        ed.insert_text("x");
        ed.finish();
        doc_is(
            &ed,
            &format!(
                "<paragraph>a</paragraph>{IMG}<paragraph>x</paragraph><paragraph></paragraph>"
            ),
        );
    }

    #[test]
    fn composing_right_of_a_picture_makes_a_line_after_it() {
        let mut ed = at(
            &format!("<paragraph>a</paragraph>{IMG}<paragraph>b</paragraph>"),
            4,
        );
        ed.set_composition("k", None);
        ed.commit_composition("k");
        ed.finish();
        doc_is(
            &ed,
            &format!(
                "<paragraph>a</paragraph>{IMG}<paragraph>k</paragraph><paragraph>b</paragraph>"
            ),
        );
    }

    #[test]
    fn enter_right_of_a_picture_makes_a_line_below_it() {
        let mut ed = at(
            &format!("<paragraph>a</paragraph>{IMG}<paragraph>b</paragraph>"),
            4,
        );
        assert!(ed.key("Enter"));
        doc_is(
            &ed,
            &format!(
                "<paragraph>a</paragraph>{IMG}<paragraph></paragraph><paragraph>b</paragraph>"
            ),
        );
        assert_eq!(ed.sel, Selection::caret(5));
        ed.insert_text("z");
        doc_is(
            &ed,
            &format!(
                "<paragraph>a</paragraph>{IMG}<paragraph>z</paragraph><paragraph>b</paragraph>"
            ),
        );
    }

    #[test]
    fn enter_left_of_a_picture_makes_a_line_above_it() {
        let mut ed = at(
            &format!("<paragraph>a</paragraph>{IMG}<paragraph>b</paragraph>"),
            3,
        );
        assert!(ed.key("Enter"));
        doc_is(
            &ed,
            &format!(
                "<paragraph>a</paragraph><paragraph></paragraph>{IMG}<paragraph>b</paragraph>"
            ),
        );
        assert_eq!(ed.sel, Selection::caret(5));
        assert!(node_after(&ed.doc, 5).is_some_and(|n| n.is("image")));
    }

    #[test]
    fn backspace_right_of_a_picture_deletes_it() {
        let mut ed = at(
            &format!("<paragraph>a</paragraph>{IMG}<paragraph>b</paragraph>"),
            4,
        );
        assert!(ed.key("Backspace"));
        doc_is(&ed, "<paragraph>a</paragraph><paragraph>b</paragraph>");
        assert_eq!(ed.sel, Selection::caret(2));
    }

    #[test]
    fn backspace_on_an_empty_line_after_a_picture_leaves_the_caret_right_of_it() {
        let mut ed = at(
            &format!("{IMG}<paragraph></paragraph><paragraph>b</paragraph>"),
            2,
        );
        assert!(ed.key("Backspace"));
        doc_is(&ed, &format!("{IMG}<paragraph>b</paragraph>"));
        assert_eq!(ed.sel, Selection::caret(1));
        // And typing there makes a line after the picture again.
        ed.insert_text("x");
        doc_is(
            &ed,
            &format!("{IMG}<paragraph>x</paragraph><paragraph>b</paragraph>"),
        );
    }

    #[test]
    fn backspace_on_an_empty_line_joins_up_to_the_line_above() {
        let mut ed = at(
            "<heading level=1>h</heading><paragraph></paragraph><paragraph>b</paragraph>",
            4,
        );
        assert!(ed.key("Backspace"));
        doc_is(&ed, "<heading level=1>h</heading><paragraph>b</paragraph>");
        assert_eq!(ed.sel, Selection::caret(2));

        let mut ed = at("<bulletList><listItem><paragraph>x</paragraph></listItem></bulletList><paragraph></paragraph><paragraph>b</paragraph>", 8);
        assert!(ed.key("Backspace"));
        doc_is(&ed, "<bulletList><listItem><paragraph>x</paragraph></listItem></bulletList><paragraph>b</paragraph>");
        assert_eq!(ed.sel, Selection::caret(4));

        let mut ed = at(
            "<paragraph>a</paragraph><paragraph></paragraph><paragraph>b</paragraph>",
            4,
        );
        assert!(ed.key("Backspace"));
        doc_is(&ed, "<paragraph>a</paragraph><paragraph>b</paragraph>");
        assert_eq!(ed.sel, Selection::caret(2));
    }

    #[test]
    fn backspace_on_an_empty_line_after_a_task_goes_to_its_title() {
        let mut ed = at("<paragraph>a</paragraph><taskRef taskId=\"t1\"/><paragraph></paragraph><paragraph>b</paragraph>", 6);
        assert!(ed.key("Backspace"));
        doc_is(
            &ed,
            "<paragraph>a</paragraph><taskRef taskId=\"t1\"/><paragraph>b</paragraph>",
        );
        assert_eq!(ed.focus, Focus::TaskTitle("t1".into()));
    }

    #[test]
    fn backspace_on_an_empty_line_after_a_task_with_notes_goes_to_its_last_note() {
        let src = "<taskRef taskId=\"t1\"><paragraph>n</paragraph></taskRef><paragraph></paragraph><paragraph>b</paragraph>";
        let mut ed = at(src, 6);
        assert!(ed.key("Backspace"));
        doc_is(
            &ed,
            "<taskRef taskId=\"t1\"><paragraph>n</paragraph></taskRef><paragraph>b</paragraph>",
        );
        assert_eq!(ed.sel, Selection::caret(3));
        assert_eq!(ed.focus, Focus::Doc);
        // Folded, its notes aren't shown: the title.
        let mut ed = at(src, 6);
        ed.folded_tasks = vec!["t1".into()];
        assert!(ed.key("Backspace"));
        doc_is(
            &ed,
            "<taskRef taskId=\"t1\"><paragraph>n</paragraph></taskRef><paragraph>b</paragraph>",
        );
        assert_eq!(ed.focus, Focus::TaskTitle("t1".into()));
    }

    #[test]
    fn backspace_and_delete_pass_over_hidden_tasks() {
        let src = "<taskRef taskId=\"t1\"/><taskRef taskId=\"h\"><paragraph>n</paragraph></taskRef><paragraph></paragraph><paragraph>b</paragraph>";
        // An empty line below a hidden task: the caret goes to the end of the line on screen above.
        let mut ed = at(src, 8);
        ed.hidden_tasks = vec!["h".into()];
        assert!(ed.key("Backspace"));
        doc_is(&ed, "<taskRef taskId=\"t1\"/><taskRef taskId=\"h\"><paragraph>n</paragraph></taskRef><paragraph>b</paragraph>");
        assert_eq!(ed.focus, Focus::TaskTitle("t1".into()));
        // A task whose notes are all hidden ends in its own title.
        let src = "<taskRef taskId=\"t1\"><taskRef taskId=\"h\"/></taskRef><paragraph></paragraph><paragraph>b</paragraph>";
        let mut ed = at(src, 5);
        ed.hidden_tasks = vec!["h".into()];
        assert!(ed.key("Backspace"));
        assert_eq!(ed.focus, Focus::TaskTitle("t1".into()));
        // Text below a hidden task doesn't join its notes, and Delete doesn't pull them out.
        let src = "<paragraph>a</paragraph><taskRef taskId=\"h\"><paragraph>n</paragraph></taskRef><paragraph>b</paragraph>";
        let mut ed = at(src, 9);
        ed.hidden_tasks = vec!["h".into()];
        ed.key("Backspace");
        doc_is(&ed, src);
        ed.sel = Selection::caret(2);
        ed.key("Delete");
        doc_is(&ed, src);
    }

    #[test]
    fn moving_a_line_passes_hidden_tasks_in_one_step() {
        let src = "<paragraph>a</paragraph><taskRef taskId=\"h\"/><paragraph>b</paragraph>";
        let mut ed = at(src, 6);
        ed.hidden_tasks = vec!["h".into()];
        assert!(ed.key("Alt+Shift+ArrowUp"));
        doc_is(
            &ed,
            "<paragraph>b</paragraph><paragraph>a</paragraph><taskRef taskId=\"h\"/><paragraph></paragraph>",
        );
        assert_eq!(ed.sel, Selection::caret(1));
        // Down again: past the text line only (the hidden one was behind it).
        assert!(ed.key("Alt+Shift+ArrowDown"));
        doc_is(
            &ed,
            "<paragraph>a</paragraph><paragraph>b</paragraph><taskRef taskId=\"h\"/><paragraph></paragraph>",
        );
        assert_eq!(ed.sel, Selection::caret(4));
        // Down past a hidden one and the next line shown.
        assert!(ed.key("Alt+Shift+ArrowDown"));
        doc_is(
            &ed,
            "<paragraph>a</paragraph><taskRef taskId=\"h\"/><paragraph></paragraph><paragraph>b</paragraph>",
        );
        // Only hidden ones above: nothing.
        let mut ed = at("<taskRef taskId=\"h\"/><paragraph>b</paragraph>", 3);
        ed.hidden_tasks = vec!["h".into()];
        ed.key("Alt+Shift+ArrowUp");
        doc_is(&ed, "<taskRef taskId=\"h\"/><paragraph>b</paragraph>");
    }

    #[test]
    fn backspace_on_an_empty_first_note_line_goes_to_the_title() {
        let mut ed = at("<taskRef taskId=\"t1\"><paragraph></paragraph><paragraph>m</paragraph></taskRef><paragraph></paragraph>", 2);
        assert!(ed.key("Backspace"));
        doc_is(
            &ed,
            "<taskRef taskId=\"t1\"><paragraph>m</paragraph></taskRef><paragraph></paragraph>",
        );
        assert_eq!(ed.focus, Focus::TaskTitle("t1".into()));
        // The first line shown: hidden subtasks above it are not on screen.
        let mut ed = at("<taskRef taskId=\"t1\"><taskRef taskId=\"h\"/><paragraph></paragraph></taskRef><paragraph></paragraph>", 4);
        ed.hidden_tasks = vec!["h".into()];
        assert!(ed.key("Backspace"));
        doc_is(
            &ed,
            "<taskRef taskId=\"t1\"><taskRef taskId=\"h\"/></taskRef><paragraph></paragraph>",
        );
        assert_eq!(ed.focus, Focus::TaskTitle("t1".into()));
        // A first note line with text stays.
        let mut ed = at(
            "<taskRef taskId=\"t1\"><paragraph>m</paragraph></taskRef><paragraph></paragraph>",
            2,
        );
        ed.key("Backspace");
        doc_is(
            &ed,
            "<taskRef taskId=\"t1\"><paragraph>m</paragraph></taskRef><paragraph></paragraph>",
        );
        assert_eq!(ed.focus, Focus::Doc);
    }
}
