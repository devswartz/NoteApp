//! Moving blocks with their nested lines, within a box and between boxes (the web's block
//! handle: `listDrop.ts`, `blockMove.ts`).
//!
//! A *block* is what the handle drags: the list item holding a position (its nested lists go with
//! it, as they are part of the item), else the top-level block (a task moves with its notes). A
//! [`BlockSlice`] is blocks taken out of a box: a list item travels wrapped in a copy of its
//! list, a top-level block as it is, consecutive items of one list in one wrapper. Putting a
//! slice in a box ([`Editor::insert_blocks`]) follows `listDrop.ts`: an item dropped among items of
//! its own kind joins that list (numbering carries on); next to a list of its own type it joins
//! that list; anywhere else it gets a new list of its own type and attributes (an ordered list
//! starts at 1). Between boxes this is two edits, `take_block` in one and `insert_blocks` in the
//! other, each one undo step in its own box.

use crate::editor::{near_text, Editor};
use crate::node::Node;
use crate::selection::Selection;
use serde_json::{json, Value};

/// Blocks taken out of a box, ready to go into another (or the same) box.
#[derive(Debug, Clone, PartialEq)]
pub struct BlockSlice {
    pub nodes: Vec<Node>,
}

impl BlockSlice {
    /// The nodes as a JSON array of ProseMirror-style nodes (`Node::to_json`).
    pub fn to_json(&self) -> Value {
        Value::Array(self.nodes.iter().map(Node::to_json).collect())
    }

    pub fn from_json(v: &Value) -> Result<BlockSlice, String> {
        let arr = v.as_array().ok_or("a block slice is a JSON array")?;
        let nodes = arr
            .iter()
            .map(Node::from_json)
            .collect::<Result<Vec<_>, _>>()?;
        if nodes.iter().any(|n| !n.is_block()) {
            return Err("a block slice holds blocks".into());
        }
        Ok(BlockSlice { nodes })
    }

    /// The slice's text, a line per text block.
    pub fn text(&self) -> String {
        fn lines(n: &Node, out: &mut Vec<String>) {
            if n.is_textblock() {
                out.push(n.text_content());
            } else if !n.is_leaf() {
                n.content.iter().for_each(|c| lines(c, out));
            }
        }
        let mut out = Vec::new();
        self.nodes.iter().for_each(|n| lines(n, &mut out));
        out.join("\n")
    }

    pub fn html(&self) -> String {
        crate::clipboard::html_of(&self.nodes)
    }
}

fn count_textblocks(n: &Node) -> usize {
    if n.is_textblock() {
        1
    } else if n.is_leaf() {
        0
    } else {
        n.content.iter().map(count_textblocks).sum()
    }
}

impl Editor {
    /// The block holding `pos` as the path of child indices from the doc: the innermost list
    /// item around it, else the top-level block. A position between top-level blocks (an object
    /// line's position) is the block after it.
    pub fn block_path_at(&self, pos: usize) -> Option<Vec<usize>> {
        if pos > self.doc.content_size() {
            return None;
        }
        let r = self.resolve(pos);
        if r.depth() == 0 {
            let i = r.index_at(0);
            return (i < self.doc.content.len()).then(|| vec![i]);
        }
        let d = (1..=r.depth())
            .rev()
            .find(|&d| r.node(&self.doc, d).is_list_item())
            .unwrap_or(1);
        let mut path = r.path_to(d - 1);
        path.push(r.index_at(d - 1));
        Some(path)
    }

    /// Where a path's node starts (the position before it).
    pub(crate) fn path_pos(&self, path: &[usize]) -> usize {
        let (mut at, mut n) = (0usize, &self.doc);
        for (k, &i) in path.iter().enumerate() {
            at += n.content[..i].iter().map(Node::node_size).sum::<usize>();
            n = &n.content[i];
            if k + 1 < path.len() {
                at += 1;
            }
        }
        at
    }

    /// The text the block at `pos` holds: from where its first text block starts to where its
    /// last ends (the block's own bounds when it has no text).
    pub fn block_text_range_at(&self, pos: usize) -> Option<(usize, usize)> {
        let path = self.block_path_at(pos)?;
        let start = self.path_pos(&path);
        let node = self.doc.at(&path);
        let (mut first, mut last) = (None, None);
        node.descendants(&mut |n, p| {
            if n.is_textblock() {
                let from = start + 1 + p + 1;
                first.get_or_insert(from);
                last = Some(from + n.content_size());
            }
            true
        });
        if node.is_textblock() {
            return Some((start + 1, start + 1 + node.content_size()));
        }
        Some(first.zip(last).unwrap_or((start, start + node.node_size())))
    }

    /// The positions `block_path_at(pos)`'s block spans: (start, end) around the whole block.
    pub fn block_extent_at(&self, pos: usize) -> Option<(usize, usize)> {
        let path = self.block_path_at(pos)?;
        let start = self.path_pos(&path);
        Some((start, start + self.doc.at(&path).node_size()))
    }

    /// The movable blocks of the picked lines (and the live selection): the outermost blocks
    /// only (a picked line inside a picked item travels with the item), in document order.
    pub fn pick_block_paths(&mut self) -> Vec<Vec<usize>> {
        let mut paths: Vec<Vec<usize>> = Vec::new();
        for tb in self.picked_lines() {
            let mut block = tb[..1].to_vec();
            for k in (1..tb.len()).rev() {
                if self.doc.at(&tb[..k]).is_list_item() {
                    block = tb[..k].to_vec();
                    break;
                }
            }
            paths.push(block);
        }
        paths.sort();
        paths.dedup();
        let mut out: Vec<Vec<usize>> = Vec::new();
        for p in paths {
            if !out.last().is_some_and(|q| p.starts_with(q)) {
                out.push(p);
            }
        }
        out
    }

    /// The blocks at these paths (document order, none inside another) as a slice.
    fn slice_of_paths(&self, paths: &[Vec<usize>]) -> BlockSlice {
        let mut nodes: Vec<Node> = Vec::new();
        let mut last_list: Option<Vec<usize>> = None;
        for path in paths {
            let node = self.doc.at(path).clone();
            if node.is_list_item() && path.len() >= 2 {
                let list_path = path[..path.len() - 1].to_vec();
                if last_list.as_ref() == Some(&list_path) {
                    nodes.last_mut().unwrap().content.push(node);
                } else {
                    nodes.push(self.doc.at(&list_path).copy(vec![node]));
                }
                last_list = Some(list_path);
            } else {
                nodes.push(node);
                last_list = None;
            }
        }
        BlockSlice { nodes }
    }

    /// A copy of the block holding `pos`, leaving the box as it is (a drag preview, a copy).
    pub fn copy_block(&self, pos: usize) -> Option<BlockSlice> {
        let path = self.block_path_at(pos)?;
        Some(self.slice_of_paths(&[path]))
    }

    /// Remove the nodes at `paths` (document order), last first, taking an emptied list with
    /// its last item. `tgt` is a path kept valid across the removals.
    fn remove_paths(&mut self, paths: &[Vec<usize>], mut tgt: Option<&mut Vec<usize>>) {
        let shift = |tgt: &mut Option<&mut Vec<usize>>, r: &[usize]| {
            let Some(t) = tgt.as_deref_mut() else {
                return;
            };
            let (rp, ri) = (&r[..r.len() - 1], r[r.len() - 1]);
            if t.len() > rp.len() && t.starts_with(rp) && t[rp.len()] > ri {
                t[rp.len()] -= 1;
            }
        };
        for path in paths.iter().rev() {
            let (parent, i) = path.split_at(path.len() - 1);
            self.doc.at_mut(parent).content.remove(i[0]);
            shift(&mut tgt, path);
            let emptied = !parent.is_empty()
                && self.doc.at(parent).is_list()
                && self.doc.at(parent).content.is_empty();
            if emptied {
                let (gp, gi) = parent.split_at(parent.len() - 1);
                self.doc.at_mut(gp).content.remove(gi[0]);
                shift(&mut tgt, parent);
            }
        }
    }

    /// Close an edit made of several parts: the trailing paragraph and the task sync, then the
    /// undo step. (Left to the caller's `finish`, the trailing paragraph would be an undo step
    /// of its own.)
    pub(crate) fn end_step(&mut self) {
        self.finish();
        self.checkpoint();
    }

    /// The tasks of lines that left the box stay (they are on their way to another place).
    pub(crate) fn keep_known_tasks(&mut self, keep: Vec<String>) {
        let now = crate::tasks::task_ids(&self.doc);
        self.known_tasks = keep.into_iter().filter(|id| now.contains(id)).collect();
    }

    /// Take the block holding `pos` out of the box (a list item with its nested lines, or the
    /// top-level block with what belongs to it). One undo step; the caret goes to where it was.
    /// Task lines taken keep their tasks.
    pub fn take_block(&mut self, pos: usize) -> Option<BlockSlice> {
        let path = self.block_path_at(pos)?;
        Some(self.take_paths(&[path]))
    }

    /// Take the blocks of the picked lines (the live selection too) out of the box, as one
    /// slice in document order. One undo step; the picks are cleared. None when nothing is picked.
    pub fn take_picks(&mut self) -> Option<BlockSlice> {
        let paths = self.pick_block_paths();
        if paths.is_empty() {
            return None;
        }
        Some(self.take_paths(&paths))
    }

    fn take_paths(&mut self, paths: &[Vec<usize>]) -> BlockSlice {
        let slice = self.slice_of_paths(paths);
        let keep = self.known_tasks.clone();
        let at = self.path_pos(&paths[0]);
        self.checkpoint();
        self.remove_paths(paths, None);
        self.pick_clear(false);
        if self.doc.content.is_empty() {
            self.doc.content.push(Node::el("paragraph", vec![]));
        }
        self.sel = Selection::caret(near_text(&self.doc, at.min(self.doc.content_size()), 1));
        self.stored_marks = None;
        self.keep_known_tasks(keep);
        self.end_step();
        slice
    }

    /// Put one block (a list wrapper or a plain block) before or after the block at `tgt`.
    /// Returns the path of its first and last inserted blocks (list items for a list).
    fn place_one(&mut self, tgt: &[usize], after: bool, node: Node) -> (Vec<usize>, Vec<usize>) {
        let tgt_is_item = self.doc.at(tgt).is_list_item();
        let (last_i, tgt_parent) = (tgt[tgt.len() - 1], tgt[..tgt.len() - 1].to_vec());
        let ins = last_i + after as usize;
        let item_path = |list: &[usize], i: usize| {
            let mut p = list.to_vec();
            p.push(i);
            p
        };
        if node.is_list() && !node.content.is_empty() {
            let n = node.content.len();
            // Among items of its own kind: into that list.
            if tgt_is_item && self.doc.at(tgt).kind == node.content[0].kind {
                self.doc
                    .at_mut(&tgt_parent)
                    .content
                    .splice(ins..ins, node.content);
                return (
                    item_path(&tgt_parent, ins),
                    item_path(&tgt_parent, ins + n - 1),
                );
            }
            // Next to a list (the target's, for an item), or a block.
            let (pp, idx) = if tgt_is_item {
                let l = &tgt_parent;
                (l[..l.len() - 1].to_vec(), l[l.len() - 1] + after as usize)
            } else {
                (tgt_parent, ins)
            };
            let parent = self.doc.at_mut(&pp);
            if idx > 0 && parent.content[idx - 1].kind == node.kind {
                let list = &mut parent.content[idx - 1];
                let at = list.content.len();
                list.content.extend(node.content);
                let lp = item_path(&pp, idx - 1);
                return (item_path(&lp, at), item_path(&lp, at + n - 1));
            }
            if parent.content.get(idx).is_some_and(|l| l.kind == node.kind) {
                parent.content[idx].content.splice(0..0, node.content);
                let lp = item_path(&pp, idx);
                return (item_path(&lp, 0), item_path(&lp, n - 1));
            }
            let mut list = node;
            if list.is("orderedList") {
                list = list
                    .with_attr("start", json!(1))
                    .with_attr("continued", json!(false));
            }
            parent.content.insert(idx.min(parent.content.len()), list);
            let lp = item_path(&pp, idx.min(parent.content.len() - 1));
            return (item_path(&lp, 0), item_path(&lp, n - 1));
        }
        // A plain block: next to the target (next to its whole list, for an item).
        let (pp, idx) = if tgt_is_item {
            let l = &tgt_parent;
            (l[..l.len() - 1].to_vec(), l[l.len() - 1] + after as usize)
        } else {
            (tgt_parent, ins)
        };
        let parent = self.doc.at_mut(&pp);
        let idx = idx.min(parent.content.len());
        parent.content.insert(idx, node);
        let p = item_path(&pp, idx);
        (p.clone(), p)
    }

    /// Put a slice's blocks before or after `tgt`'s block, one after the other. Returns the
    /// path of the first block inserted.
    fn place_slice(&mut self, tgt: &[usize], after: bool, slice: BlockSlice) -> Option<Vec<usize>> {
        let mut first = None;
        let (mut at, mut after) = (tgt.to_vec(), after);
        for node in slice.nodes {
            let (f, l) = self.place_one(&at, after, node);
            first.get_or_insert(f);
            at = l;
            after = true;
        }
        first
    }

    fn caret_in_block(&mut self, path: &[usize]) {
        let at = self.path_pos(path);
        self.sel = Selection::caret(near_text(
            &self.doc,
            (at + 1).min(self.doc.content_size()),
            1,
        ));
        self.stored_marks = None;
    }

    /// Put a slice (from `take_block` or `copy_block`, of this box or another) before or after the
    /// block holding `pos` (the last block when `pos` is the end of the box). One undo step; the
    /// caret lands in the first block put in. False when the slice is empty or `pos` is in no block.
    pub fn insert_blocks(&mut self, pos: usize, slice: BlockSlice, after: bool) -> bool {
        if slice.nodes.is_empty() {
            return false;
        }
        let (tgt, after) = match self.block_path_at(pos) {
            Some(p) => (p, after),
            None if pos == self.doc.content_size() && !self.doc.content.is_empty() => {
                (vec![self.doc.content.len() - 1], true)
            }
            None => return false,
        };
        self.checkpoint();
        let Some(first) = self.place_slice(&tgt, after, slice) else {
            return false;
        };
        self.caret_in_block(&first);
        self.end_step();
        true
    }

    /// Drag the picked lines' blocks to before or after the block at `to` in this box: the
    /// slice leaves where it was and goes in there, as one undo step; the picks are cleared and
    /// the caret lands in the first block moved. Refused (false): nothing picked, `to` in no
    /// block or inside a picked block, or no change.
    pub fn move_picks_to(&mut self, to: usize, after: bool) -> bool {
        let paths = self.pick_block_paths();
        let Some(mut tgt) = self.block_path_at(to) else {
            return false;
        };
        if paths.is_empty() || paths.iter().any(|p| tgt.starts_with(p)) {
            return false;
        }
        let (doc, sel, picks) = (self.doc.clone(), self.sel.clone(), self.picks.clone());
        let slice = self.slice_of_paths(&paths);
        let keep = self.known_tasks.clone();
        self.checkpoint();
        self.remove_paths(&paths, Some(&mut tgt));
        let Some(first) = self.place_slice(&tgt, after, slice) else {
            self.doc = doc;
            self.sel = sel;
            return false;
        };
        if self.doc == doc {
            self.sel = sel;
            self.picks = picks;
            return false;
        }
        self.pick_clear(false);
        self.caret_in_block(&first);
        self.keep_known_tasks(keep);
        self.end_step();
        true
    }

    /// Alt+Shift+Up/Down for the picks: each picked block moves past its neighbour (past the
    /// unpicked one above or below on screen, and any hidden tasks between; a run of picked blocks
    /// moves together). The blocks must share
    /// a parent (the same list, or the top level). One undo step; the picks and the selection stay
    /// on their text. False when they can't move (at the end, or in different lists).
    pub fn move_picks(&mut self, up: bool) -> bool {
        let paths = self.pick_block_paths();
        let Some(first) = paths.first() else {
            return false;
        };
        let parent: Vec<usize> = first[..first.len() - 1].to_vec();
        if paths.iter().any(|p| p[..p.len() - 1] != parent[..]) {
            return false;
        }
        let n = self.doc.at(&parent).content.len();
        let mut picked = vec![false; n];
        paths.iter().for_each(|p| picked[p[p.len() - 1]] = true);
        let hidden: Vec<bool> = self
            .doc
            .at(&parent)
            .content
            .iter()
            .map(|c| self.is_hidden_line(c))
            .collect();
        let mut order: Vec<usize> = (0..n).collect();
        if !up {
            order.reverse();
        }
        for x in 1..n {
            if !picked[order[x]] {
                continue;
            }
            // The nearest block shown before it; a picked one (it couldn't move) stops it.
            let Some(to) = (0..x).rev().find(|&k| !hidden[order[k]]) else {
                continue;
            };
            if !picked[order[to]] {
                order[to..=x].rotate_right(1);
            }
        }
        if !up {
            order.reverse();
        }
        if order.iter().enumerate().all(|(i, &o)| i == o) {
            return false;
        }
        // The text blocks' numbers: those under the moved children change places.
        let counts: Vec<usize> = self
            .doc
            .at(&parent)
            .content
            .iter()
            .map(count_textblocks)
            .collect();
        let base = crate::pos::textblocks_between(&self.doc, 0, self.doc.content_size())
            .iter()
            .position(|(_, p)| p.starts_with(&parent))
            .unwrap_or(0);
        let old_start: Vec<usize> = counts
            .iter()
            .scan(base, |s, c| {
                let at = *s;
                *s += c;
                Some(at)
            })
            .collect();
        let mut new_start = vec![0; n];
        let mut s = base;
        for &o in &order {
            new_start[o] = s;
            s += counts[o];
        }
        let map = move |ord: usize| {
            (0..n)
                .find(|&c| ord >= old_start[c] && ord < old_start[c] + counts[c])
                .map_or(ord, |c| new_start[c] + ord - old_start[c])
        };
        let ranges = self.pick_ranges();
        let saved = self.save_anchors(&ranges);
        self.checkpoint();
        let p = self.doc.at_mut(&parent);
        let kids = std::mem::take(&mut p.content);
        p.content = order.iter().map(|&o| kids[o].clone()).collect();
        self.restore_anchors(&saved, &map);
        self.end_step();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bind::Clock;
    use crate::notation::{parse, serialize};

    fn editor(src: &str) -> Editor {
        let (doc, sel) = parse(src).unwrap();
        let mut ed = Editor::new(doc, sel.unwrap_or(Selection::caret(1)));
        ed.bind(nv_model::new_doc(), "default", Clock::manual());
        ed
    }

    fn show(ed: &Editor) -> String {
        serialize(&ed.doc, None, &|_, v| v.clone())
            .replace('\n', "")
            .trim_end_matches("<paragraph></paragraph>")
            .to_string()
    }

    /// The position at the start of the text `word` in the doc.
    fn at(ed: &Editor, word: &str) -> usize {
        let mut out = None;
        ed.doc.descendants(&mut |n, pos| {
            if out.is_none() && n.is_text() {
                if let Some(i) = n.text.find(word) {
                    out = Some(pos + n.text[..i].encode_utf16().count());
                }
            }
            true
        });
        out.unwrap_or_else(|| panic!("no {word:?}"))
    }

    const NESTED: &str = "<paragraph>intro</paragraph>\
        <bulletList>\
        <listItem><paragraph>a</paragraph><bulletList><listItem><paragraph>a1</paragraph></listItem><listItem><paragraph>a2</paragraph></listItem></bulletList></listItem>\
        <listItem><paragraph>b</paragraph></listItem>\
        <listItem><paragraph>c</paragraph></listItem>\
        </bulletList>\
        <paragraph>outro</paragraph>";

    #[test]
    fn a_list_item_travels_with_its_nested_lines_to_another_box() {
        let mut a = editor(NESTED);
        let mut b = editor("<paragraph>other</paragraph>");
        // The block under a nested line is that line alone.
        assert_eq!(a.copy_block(at(&a, "a1")).unwrap().text(), "a1");
        // The parent item "a": its two nested lines go with it.
        let pos_a = at(&a, "a");
        let slice = a.take_block(pos_a).unwrap();
        assert_eq!(slice.text(), "a\na1\na2");
        assert!(!show(&a).contains("a1"));
        assert!(show(&a).contains("<paragraph>b</paragraph>"));
        // Dropped after "other" it becomes a list of its own.
        assert!(b.insert_blocks(at(&b, "other"), slice, true));
        assert_eq!(
            show(&b),
            "<paragraph>other</paragraph><bulletList><listItem><paragraph>a</paragraph><bulletList><listItem><paragraph>a1</paragraph></listItem><listItem><paragraph>a2</paragraph></listItem></bulletList></listItem></bulletList>"
        );
        // The caret is in the moved block.
        assert!(b.sel.head().is_some_and(|h| h >= at(&b, "a")));
    }

    #[test]
    fn each_side_is_one_undo_step() {
        let mut a = editor(NESTED);
        let mut b = editor("<paragraph>other</paragraph>");
        let before_a = show(&a);
        let before_b = show(&b);
        let slice = a.take_block(at(&a, "b")).unwrap();
        assert!(b.insert_blocks(at(&b, "other"), slice, false));
        assert_ne!(show(&a), before_a);
        assert!(a.undo());
        assert_eq!(show(&a), before_a);
        assert!(b.undo());
        assert_eq!(show(&b), before_b);
    }

    #[test]
    fn an_item_dropped_among_items_of_its_kind_joins_that_list() {
        let mut ed = editor(
            "<paragraph>x</paragraph>\
             <orderedList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>two</paragraph></listItem></orderedList>",
        );
        let slice = BlockSlice::from_json(
            &json!([{"type":"orderedList","attrs":{"start":7},"content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"new"}]}]}]}]),
        )
        .unwrap();
        assert!(ed.insert_blocks(at(&ed, "one"), slice, true));
        assert_eq!(
            show(&ed),
            "<paragraph>x</paragraph><orderedList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>new</paragraph></listItem><listItem><paragraph>two</paragraph></listItem></orderedList>"
        );
    }

    #[test]
    fn dropped_right_before_or_after_a_list_of_its_type_it_joins_it_numbering_carries_on() {
        let item = |t: &str| {
            BlockSlice::from_json(&json!([{"type":"orderedList","attrs":{"start":5},"content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":t}]}]}]}])).unwrap()
        };
        let src = "<paragraph>x</paragraph>\
             <orderedList><listItem><paragraph>one</paragraph></listItem></orderedList><paragraph>y</paragraph>";
        // After the paragraph "x" (right before the list): joins it at the front.
        let mut ed = editor(src);
        assert!(ed.insert_blocks(at(&ed, "x"), item("new"), true));
        assert!(show(&ed).contains(
            "<orderedList><listItem><paragraph>new</paragraph></listItem><listItem><paragraph>one</paragraph>"
        ));
        // Before the paragraph "y" (right after the list): joins it at the end.
        let mut ed = editor(src);
        assert!(ed.insert_blocks(at(&ed, "y"), item("new"), false));
        assert!(show(&ed).contains(
            "<paragraph>one</paragraph></listItem><listItem><paragraph>new</paragraph></listItem></orderedList>"
        ));
        // Anywhere else: a new ordered list starting at 1 (not at 5).
        let mut ed = editor("<paragraph>x</paragraph><paragraph>y</paragraph>");
        assert!(ed.insert_blocks(at(&ed, "x"), item("new"), true));
        let list = &ed.doc.content[1];
        assert!(list.is("orderedList"));
        assert_eq!(list.attr("start"), &json!(1));
        assert_eq!(list.attr("continued"), &json!(false));
    }

    #[test]
    fn dropped_among_items_of_another_list_type_it_joins_that_list_and_a_plain_block_goes_next_to_it(
    ) {
        let mut ed = editor(
            "<bulletList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>two</paragraph></listItem></bulletList>",
        );
        let slice = BlockSlice::from_json(
            &json!([{"type":"orderedList","content":[{"type":"listItem","content":[{"type":"paragraph","content":[{"type":"text","text":"n"}]}]}]}]),
        )
        .unwrap();
        assert!(ed.insert_blocks(at(&ed, "one"), slice, true));
        assert!(show(&ed).starts_with("<bulletList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>n</paragraph>"));
        let plain = BlockSlice::from_json(
            &json!([{"type":"paragraph","content":[{"type":"text","text":"p"}]}]),
        )
        .unwrap();
        assert!(ed.insert_blocks(at(&ed, "two"), plain, false));
        assert!(show(&ed).starts_with("<paragraph>p</paragraph><bulletList>"));
    }

    #[test]
    fn the_end_of_the_box_is_a_place_to_drop_and_bad_input_is_refused() {
        let mut ed = editor("<paragraph>one</paragraph>");
        let plain = BlockSlice::from_json(
            &json!([{"type":"paragraph","content":[{"type":"text","text":"p"}]}]),
        )
        .unwrap();
        let end = ed.doc.content_size();
        assert!(ed.insert_blocks(end, plain.clone(), false));
        assert!(show(&ed).contains("<paragraph>one</paragraph><paragraph>p</paragraph>"));
        assert!(!ed.insert_blocks(end + 5, plain, true));
        assert!(!ed.insert_blocks(0, BlockSlice { nodes: vec![] }, true));
        assert!(BlockSlice::from_json(&json!({"not": "an array"})).is_err());
        assert!(ed.take_block(500).is_none());
        assert!(ed.copy_block(500).is_none());
    }

    #[test]
    fn taking_the_last_item_takes_its_list_and_a_top_level_block_goes_whole() {
        let mut ed = editor(
            "<paragraph>x</paragraph><bulletList><listItem><paragraph>only</paragraph></listItem></bulletList><paragraph>y</paragraph>",
        );
        let s = ed.take_block(at(&ed, "only")).unwrap();
        assert_eq!(s.nodes[0].kind, "bulletList");
        assert_eq!(
            show(&ed),
            "<paragraph>x</paragraph><paragraph>y</paragraph>"
        );
        let s = ed.take_block(at(&ed, "x")).unwrap();
        assert_eq!(s.nodes[0].kind, "paragraph");
        assert_eq!(s.html(), "<p>x</p>");
        // The last block of a box: the box keeps its trailing paragraph.
        let y = ed.take_block(at(&ed, "y")).unwrap();
        assert_eq!(y.text(), "y");
        ed.finish();
        assert_eq!(ed.doc.content.len(), 1);
    }

    #[test]
    fn copy_block_leaves_the_box_alone() {
        let ed = editor(NESTED);
        let before = show(&ed);
        assert_eq!(ed.copy_block(at(&ed, "a")).unwrap().text(), "a\na1\na2");
        assert_eq!(show(&ed), before);
        let (from, to) = ed.block_extent_at(at(&ed, "a")).unwrap();
        assert_eq!(ed.doc.at(&[1, 0]).node_size(), to - from);
    }

    fn pick(ed: &mut Editor, word: &str) {
        let p = at(ed, word);
        assert!(ed.pick_add(p, p + word.len()));
    }

    #[test]
    fn dragging_the_picks_moves_whole_blocks_within_the_box() {
        let mut ed = editor(NESTED);
        pick(&mut ed, "b");
        pick(&mut ed, "intro");
        // Both go after "outro": the paragraph, then item b as a list of its own... b joins nothing here.
        assert!(ed.move_picks_to(at(&ed, "outro"), true));
        assert_eq!(
            show(&ed),
            "<bulletList><listItem><paragraph>a</paragraph><bulletList><listItem><paragraph>a1</paragraph></listItem><listItem><paragraph>a2</paragraph></listItem></bulletList></listItem>\
             <listItem><paragraph>c</paragraph></listItem></bulletList><paragraph>outro</paragraph><paragraph>intro</paragraph><bulletList><listItem><paragraph>b</paragraph></listItem></bulletList>"
        );
        assert_eq!(ed.pick_count(), 0);
        assert!(ed.undo());
        assert_eq!(show(&ed), show(&editor(NESTED)));
    }

    #[test]
    fn dragging_a_picked_parent_takes_its_nested_lines_and_a_drop_inside_is_refused() {
        let mut ed = editor(NESTED);
        pick(&mut ed, "a");
        // Onto its own child: refused.
        assert!(!ed.move_picks_to(at(&ed, "a2"), true));
        // Before c: the item with its children sits between b and c.
        assert!(ed.move_picks_to(at(&ed, "c"), false));
        let s = show(&ed);
        let (b, a, c) = (
            s.find(">b<").unwrap(),
            s.find(">a<").unwrap(),
            s.find(">c<").unwrap(),
        );
        assert!(b < a && a < c, "{s}");
        assert!(
            s.contains("<paragraph>a</paragraph><bulletList><listItem><paragraph>a1</paragraph>")
        );
        // Dropped where it already is: nothing happens.
        let mut ed = editor(NESTED);
        pick(&mut ed, "b");
        assert!(!ed.move_picks_to(at(&ed, "c"), false));
        assert_eq!(show(&ed), show(&editor(NESTED)));
        assert_eq!(ed.pick_count(), 1, "a refused drag keeps the picks");
    }

    #[test]
    fn take_picks_clears_them_and_goes_into_another_box() {
        let mut a = editor(NESTED);
        pick(&mut a, "b");
        pick(&mut a, "c");
        let slice = a.take_picks().unwrap();
        assert_eq!(slice.nodes.len(), 1, "two items of one list: one wrapper");
        assert_eq!(slice.text(), "b\nc");
        assert_eq!(a.pick_count(), 0);
        let mut b = editor("<paragraph>other</paragraph>");
        assert!(b.insert_blocks(at(&b, "other"), slice, true));
        assert!(show(&b).contains("<listItem><paragraph>b</paragraph></listItem><listItem><paragraph>c</paragraph></listItem>"));
        assert!(a.take_picks().is_none());
    }

    #[test]
    fn move_up_and_down_shift_the_picked_items_together_and_keep_the_picks() {
        let mut ed = editor(
            "<bulletList><listItem><paragraph>1</paragraph></listItem><listItem><paragraph>2</paragraph></listItem>\
             <listItem><paragraph>3</paragraph></listItem><listItem><paragraph>4</paragraph></listItem></bulletList>",
        );
        pick(&mut ed, "2");
        pick(&mut ed, "3");
        assert!(ed.move_picks(true));
        let order = |ed: &Editor| {
            ed.doc
                .at(&[0])
                .content
                .iter()
                .map(|i| i.text_content())
                .collect::<String>()
        };
        assert_eq!(order(&ed), "2314");
        assert_eq!(ed.pick_text(), "2\n3", "the picks followed their text");
        assert!(!ed.move_picks(true), "at the top");
        assert!(ed.move_picks(false));
        assert_eq!(order(&ed), "1234");
        assert!(ed.move_picks(false));
        assert_eq!(order(&ed), "1423");
        assert_eq!(ed.pick_text(), "2\n3");
        assert!(!ed.move_picks(false), "at the bottom");
        // A hidden task beside them is passed in the same step; one at the end is no step at all.
        let mut h = editor(
            "<paragraph>1</paragraph><taskRef taskId=\"h\"/><paragraph>2</paragraph><taskRef taskId=\"i\"/>",
        );
        h.hidden_tasks = vec!["h".into(), "i".into()];
        pick(&mut h, "2");
        assert!(h.move_picks(true));
        assert!(show(&h).starts_with("<paragraph>2</paragraph><paragraph>1</paragraph><taskRef"));
        assert_eq!(h.pick_text(), "2");
        assert!(!h.move_picks(true), "at the top");
        // One undo step each.
        assert!(ed.undo());
        assert_eq!(order(&ed), "1234");
    }

    #[test]
    fn move_up_keeps_a_nested_item_inside_its_list_and_refuses_picks_in_two_lists() {
        let mut ed = editor(NESTED);
        pick(&mut ed, "a2");
        assert!(ed.move_picks(true));
        let s = show(&ed);
        assert!(s.find(">a2<").unwrap() < s.find(">a1<").unwrap(), "{s}");
        pick(&mut ed, "b");
        assert!(!ed.move_picks(true), "a2 and b are in different lists");
        // Top-level blocks move too.
        let mut ed = editor(NESTED);
        pick(&mut ed, "outro");
        assert!(ed.move_picks(true));
        assert!(show(&ed)
            .starts_with("<paragraph>intro</paragraph><paragraph>outro</paragraph><bulletList>"));
    }

    #[test]
    fn the_text_range_of_a_block_spans_its_first_to_its_last_line() {
        let ed = editor(NESTED);
        let (a, b) = ed.block_text_range_at(at(&ed, "a")).unwrap();
        assert_eq!(a, at(&ed, "a"));
        assert_eq!(b, at(&ed, "a2") + 2);
        let (a, b) = ed.block_text_range_at(at(&ed, "outro")).unwrap();
        assert_eq!((a, b), (at(&ed, "outro"), at(&ed, "outro") + 5));
    }

    #[test]
    fn a_dragged_numbered_item_in_a_new_list_starts_at_one() {
        let mut ed = editor(
            "<orderedList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>two</paragraph></listItem>\
             <listItem><paragraph>three</paragraph></listItem></orderedList><paragraph>end</paragraph>",
        );
        assert!(ed.move_block_to(at(&ed, "three"), at(&ed, "end"), true));
        let list = &ed.doc.content[2];
        assert!(list.is("orderedList"));
        assert_eq!(list.attr("start"), &json!(1));
        assert_eq!(list.attr("continued"), &json!(false));
    }
}
