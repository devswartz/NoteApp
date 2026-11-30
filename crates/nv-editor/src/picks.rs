//! Picked text, Word-style multi-selection (`src/editor/linePicksCore.ts` and `linePicks.ts`).
//!
//! The first selection is the editor's own (`sel`). Starting the next one with Ctrl/Cmd held keeps
//! the earlier ones as *picks*: exact ranges of the box's text (engine positions), drawn like a
//! selection. They move with the text through edits (others' too), are merged when they touch,
//! and are dropped when their text is gone. They never touch the document: the operations on
//! them (copy, cut, delete, indent, outdent, move, drag) are the ones below, and the clipboard
//! forms are the same cut-at-both-ends blocks the web prints.
//!
//! Picks are per box, as on the web; the app combines the boxes of a page.

use crate::clipboard::{html_of, Clipboard};
use crate::editor::{near_text, Editor};
use crate::node::{byte_at, u16_len, Node};
use crate::pos::textblocks_between;
use crate::selection::Selection;
use serde_json::json;

/// A picked range of the box (engine positions): `from < to`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RangePick {
    pub from: usize,
    pub to: usize,
}

/// What a position is on, for a right-click menu (`pick_hit`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PickHit {
    None,
    Pick,
    Selection,
}

/// The box's picks, and the document they were last mapped against.
#[derive(Debug, Clone, Default)]
pub struct Picks {
    pub ranges: Vec<RangePick>,
    snapshot: Option<Node>,
}

// ───────────── The pure part (linePicksCore.ts) ─────────────

/// The picks with `range` added: overlapping and touching ranges become one; sorted by position.
pub fn add_range(picks: &[RangePick], range: RangePick) -> Vec<RangePick> {
    let mut out = Vec::new();
    let mut merged = range;
    let mut sorted = picks.to_vec();
    sorted.sort_by_key(|p| p.from);
    for p in sorted {
        if p.to < merged.from || p.from > merged.to {
            out.push(p);
        } else {
            merged = RangePick {
                from: p.from.min(merged.from),
                to: p.to.max(merged.to),
            };
        }
    }
    out.push(merged);
    out.sort_by_key(|p| p.from);
    out
}

/// Is the position inside (or at the edge of) one of the picks?
pub fn touches(picks: &[RangePick], pos: usize) -> bool {
    picks.iter().any(|p| pos >= p.from && pos <= p.to)
}

/// The text of `from..to` the way ProseMirror's `textBetween` gives it: `sep` between blocks,
/// `leaf` for a node without text (an image, a line break).
pub fn plain_between(doc: &Node, from: usize, to: usize, sep: &str, leaf: &str) -> String {
    fn walk(
        n: &Node,
        start: usize,
        (from, to): (usize, usize),
        (sep, leaf): (&str, &str),
        out: &mut String,
        first: &mut bool,
    ) {
        let mut p = start;
        for c in &n.content {
            if p >= to {
                break;
            }
            let end = p + c.node_size();
            if end > from {
                let txt = if c.is_text() {
                    let a = from.max(p) - p;
                    let b = (to - p).min(u16_len(&c.text));
                    if b > a {
                        c.text[byte_at(&c.text, a)..byte_at(&c.text, b)].to_string()
                    } else {
                        String::new()
                    }
                } else if c.is_leaf() {
                    leaf.to_string()
                } else {
                    String::new()
                };
                let separated =
                    c.is_block() && ((c.is_leaf() && !txt.is_empty()) || c.is_textblock());
                if separated && !sep.is_empty() {
                    if *first {
                        *first = false;
                    } else {
                        out.push_str(sep);
                    }
                }
                out.push_str(&txt);
                if !c.is_leaf() {
                    walk(c, p + 1, (from, to), (sep, leaf), out, first);
                }
            }
            p = end;
        }
    }
    let mut out = String::new();
    let mut first = true;
    walk(doc, 0, (from, to), (sep, leaf), &mut out, &mut first);
    out
}

fn text16(n: &Node) -> Vec<u16> {
    n.text.encode_utf16().collect()
}

/// ProseMirror's `Fragment.findDiffStart`: where two child lists first differ.
fn find_diff_start(a: &[Node], b: &[Node], mut pos: usize) -> Option<usize> {
    let mut i = 0;
    loop {
        if i == a.len() || i == b.len() {
            return (a.len() != b.len()).then_some(pos);
        }
        let (ca, cb) = (&a[i], &b[i]);
        if ca == cb {
            pos += ca.node_size();
            i += 1;
            continue;
        }
        if !ca.same_markup(cb) {
            return Some(pos);
        }
        if ca.is_text() {
            let (ta, tb) = (text16(ca), text16(cb));
            let same = ta.iter().zip(&tb).take_while(|(x, y)| x == y).count();
            return Some(pos + same);
        }
        if ca.content_size() > 0 || cb.content_size() > 0 {
            if let Some(inner) = find_diff_start(&ca.content, &cb.content, pos + 1) {
                return Some(inner);
            }
        }
        pos += ca.node_size();
        i += 1;
    }
}

/// ProseMirror's `Fragment.findDiffEnd`: where two child lists last differ, in each.
fn find_diff_end(a: &[Node], b: &[Node], mut pa: usize, mut pb: usize) -> Option<(usize, usize)> {
    let (mut ia, mut ib) = (a.len(), b.len());
    loop {
        if ia == 0 || ib == 0 {
            return (ia != ib).then_some((pa, pb));
        }
        let (ca, cb) = (&a[ia - 1], &b[ib - 1]);
        let size = ca.node_size();
        if ca == cb {
            pa -= size;
            pb -= size;
            ia -= 1;
            ib -= 1;
            continue;
        }
        if !ca.same_markup(cb) {
            return Some((pa, pb));
        }
        if ca.is_text() {
            let (ta, tb) = (text16(ca), text16(cb));
            let same = ta
                .iter()
                .rev()
                .zip(tb.iter().rev())
                .take_while(|(x, y)| x == y)
                .count();
            return Some((pa - same, pb - same));
        }
        if ca.content_size() > 0 || cb.content_size() > 0 {
            if let Some(inner) = find_diff_end(&ca.content, &cb.content, pa - 1, pb - 1) {
                return Some(inner);
            }
        }
        pa -= size;
        pb -= size;
        ia -= 1;
        ib -= 1;
    }
}

/// A change known only as the document before and after: everything unchanged at the start
/// and the end stays put, what is between moved as one replacement `(start, old size, new
/// size)`. None when nothing changed. (`diffMapping`.)
pub fn diff_step(before: &Node, after: &Node) -> Option<(usize, usize, usize)> {
    let start = find_diff_start(&before.content, &after.content, 0)?;
    let (mut ea, mut eb) = find_diff_end(
        &before.content,
        &after.content,
        before.content_size(),
        after.content_size(),
    )?;
    let overlap = start as isize - ea.min(eb) as isize;
    if overlap > 0 {
        ea += overlap as usize;
        eb += overlap as usize;
    }
    Some((start, ea - start, eb - start))
}

/// ProseMirror's `StepMap.map` for one replacement: `assoc` 1 puts a position inside the
/// replaced range after it, -1 before it.
fn map_pos(pos: usize, assoc: i32, (start, old, new): (usize, usize, usize)) -> usize {
    if pos < start {
        return pos;
    }
    let end = start + old;
    if pos > end {
        return pos + new - old;
    }
    let side = if old == 0 {
        assoc
    } else if pos == start {
        -1
    } else if pos == end {
        1
    } else {
        assoc
    };
    start + if side < 0 { 0 } else { new }
}

/// The picks after a change: each moves with its text (typing before it shifts it, inside grows
/// it, at its edges stays outside), one whose text is all gone is dropped. (`mapRanges`.)
pub fn map_ranges(picks: &[RangePick], step: (usize, usize, usize), size: usize) -> Vec<RangePick> {
    let mut mapped = Vec::new();
    for p in picks {
        let from = map_pos(p.from, 1, step);
        let to = map_pos(p.to, -1, step);
        if to > from && to <= size {
            mapped.push(RangePick { from, to });
        }
    }
    mapped
        .into_iter()
        .fold(Vec::new(), |acc, r| add_range(&acc, r))
}

// ───────────── What the picks print and copy as (pickBlocks, selectionContent.ts) ─────────────

fn blank(n: &Node) -> bool {
    n.is("hardBreak")
        || (n.is_text() && n.text.trim().is_empty())
        || (n.is("paragraph") && n.content.iter().all(blank))
}

fn is_plain_list(n: &Node) -> bool {
    n.is("bulletList") || n.is("orderedList")
}

/// A cut of a list keeps the shape around what was picked: the siblings that were not picked
/// come out as empty items, and a picked child of an unpicked parent brings the parent's bullet
/// with it, empty. None of that should print: items with nothing in them are dropped, an item
/// whose own line is empty but which holds picked sub-items hands them up a level, trailing empty
/// paragraphs go, and numbers survive. (`pruneEmptyItems`.)
pub fn prune_empty_items(blocks: Vec<Node>) -> Vec<Node> {
    let mut out = Vec::new();
    for b in blocks {
        if !is_plain_list(&b) {
            out.push(b);
            continue;
        }
        let first = match b.attr("start").as_f64() {
            Some(n) if n != 0.0 => n,
            _ => 1.0,
        };
        let mut start = first;
        let mut items: Vec<Node> = Vec::new();
        let flush = |items: &mut Vec<Node>, out: &mut Vec<Node>, start: f64| {
            if items.is_empty() {
                return;
            }
            let mut list = b.copy(std::mem::take(items));
            if b.is("orderedList") {
                list = list
                    .with_attr("start", json!(start))
                    .with_attr("continued", json!(false));
            }
            out.push(list);
        };
        for (count, item) in b.content.iter().enumerate() {
            let mut kids = item.content.clone();
            while kids.last().is_some_and(|k| k.is("paragraph") && blank(k)) {
                kids.pop();
            }
            let lead_is_para = kids.first().is_some_and(|k| k.is("paragraph"));
            let lines = lead_is_para && !blank(&kids[0]);
            let rest =
                prune_empty_items(kids.iter().skip(lead_is_para as usize).cloned().collect());
            if lines {
                let mut content = vec![kids[0].clone()];
                content.extend(rest);
                items.push(item.copy(content));
                continue;
            }
            flush(&mut items, &mut out, start);
            start = first + (count + 1) as f64;
            out.extend(rest);
        }
        flush(&mut items, &mut out, start);
    }
    out
}

/// The blocks `from..to` covers, cut at both ends, formatting kept and list numbers continued
/// (a list cut at its 3rd item starts at 3), with the empty shell of the cut pruned.
pub fn cut_blocks(doc: &Node, from: usize, to: usize) -> Vec<Node> {
    fn cut(parent: &Node, content_start: usize, from: usize, to: usize) -> Vec<Node> {
        let starts = crate::input::list_starts(&parent.content);
        let mut out = Vec::new();
        let mut p = content_start;
        for (i, c) in parent.content.iter().enumerate() {
            let end = p + c.node_size();
            if end > from && p < to {
                let mut node = if c.is_textblock() {
                    let a = from.max(p + 1) - (p + 1);
                    let b = to.min(end - 1).saturating_sub(p + 1);
                    c.copy(c.inline_slice(a, b.max(a)))
                } else if c.is_leaf() {
                    c.clone()
                } else {
                    c.copy(cut(c, p + 1, from, to))
                };
                if c.is("orderedList") {
                    // The number it started at, plus the items cut off its front.
                    let mut q = p + 1;
                    let skipped = c
                        .content
                        .iter()
                        .take_while(|it| {
                            q += it.node_size();
                            q <= from
                        })
                        .count();
                    let start = starts[i].unwrap_or(1.0) + skipped as f64;
                    node = node
                        .with_attr("start", json!(start))
                        .with_attr("continued", json!(false));
                }
                out.push(node);
            }
            p = end;
        }
        out
    }
    if to <= from {
        return vec![];
    }
    prune_empty_items(cut(doc, 0, from, to))
}

fn collect_lines<'a>(n: &'a Node, out: &mut Vec<&'a Node>) {
    for c in &n.content {
        if c.is_textblock() {
            out.push(c);
        } else if !c.is_leaf() {
            collect_lines(c, out);
        }
    }
}

/// When a change left every line's content as it was (only the structure around the lines
/// changed: indent, outdent, a move, the undo of those), the picks stay on their lines: each end
/// is the same offset in the same line. None when the lines themselves changed.
fn map_by_lines(before: &Node, after: &Node, picks: &[RangePick]) -> Option<Vec<RangePick>> {
    let (mut a, mut b) = (Vec::new(), Vec::new());
    collect_lines(before, &mut a);
    collect_lines(after, &mut b);
    if a != b {
        return None;
    }
    let old = textblocks_between(before, 0, before.content_size());
    let new = textblocks_between(after, 0, after.content_size());
    if old.len() != new.len() {
        return None;
    }
    let map = |p: usize| {
        old.iter().enumerate().find_map(|(i, (at, path))| {
            let size = before.at(path).content_size();
            (p > *at && p <= at + 1 + size).then(|| new[i].0 + 1 + (p - at - 1))
        })
    };
    let mut out = Vec::new();
    for p in picks {
        out = add_range(
            &out,
            RangePick {
                from: map(p.from)?,
                to: map(p.to)?,
            },
        );
    }
    Some(out)
}

// ───────────── The editor's side ─────────────

impl Editor {
    /// A selection as a pick, or None when nothing visible is in it. A selection that ends at
    /// the start of the next block, or starts at the end of one, steps back onto the text it
    /// belongs to; whitespace alone picks nothing; an inline atom (an image) counts as content.
    pub fn range_of(&self, from: usize, to: usize) -> Option<RangePick> {
        let doc = &self.doc;
        let size = doc.content_size();
        let mut a = from.min(to).min(size);
        let mut b = size.min(from.max(to));
        if b <= a {
            return None;
        }
        let in_text = |p: usize| self.resolve(p).parent(doc).is_textblock();
        let rb = self.resolve(b);
        if rb.parent_offset == 0 && !rb.parent(doc).is_textblock() {
            if let Some(p) = (0..b).rev().find(|&p| in_text(p)) {
                if p > a {
                    b = p;
                }
            }
        }
        let ra = self.resolve(a);
        if ra.parent_offset == ra.parent(doc).content_size() && !ra.parent(doc).is_textblock() {
            if let Some(p) = (a + 1..=size).find(|&p| in_text(p)) {
                if p < b {
                    a = p;
                }
            }
        }
        if b <= a {
            return None;
        }
        let text = plain_between(doc, a, b, " ", "\u{fffc}");
        text.chars()
            .any(|c| !c.is_whitespace())
            .then_some(RangePick { from: a, to: b })
    }

    /// Bring the picks along with the document: called after every change, and before any pick
    /// is read, so others' edits are covered too.
    pub(crate) fn sync_picks(&mut self) {
        if self.picks.ranges.is_empty() {
            self.picks.snapshot = None;
            return;
        }
        let Some(snap) = self.picks.snapshot.take() else {
            self.picks.snapshot = Some(self.doc.clone());
            return;
        };
        if snap != self.doc {
            let size = self.doc.content_size();
            self.picks.ranges = match map_by_lines(&snap, &self.doc, &self.picks.ranges) {
                Some(r) => r,
                None => match diff_step(&snap, &self.doc) {
                    Some(step) => map_ranges(&self.picks.ranges, step, size),
                    None => std::mem::take(&mut self.picks.ranges),
                },
            };
        }
        self.picks.snapshot = (!self.picks.ranges.is_empty()).then(|| self.doc.clone());
    }

    fn set_picks(&mut self, ranges: Vec<RangePick>) {
        self.picks.snapshot = (!ranges.is_empty()).then(|| self.doc.clone());
        self.picks.ranges = ranges;
    }

    /// The picks (not counting the live selection), in order.
    pub fn picks(&mut self) -> Vec<RangePick> {
        self.sync_picks();
        self.picks.ranges.clone()
    }

    /// The live selection as a pick, or None when it is just a caret (or a node selection).
    pub fn live_pick(&self) -> Option<RangePick> {
        match self.sel {
            Selection::Text { .. } | Selection::All => {
                let (from, to) = self.range();
                self.range_of(from, to)
            }
            Selection::Node { .. } => None,
        }
    }

    /// The picks plus the live selection, merged: what is highlighted, and what the operations act on.
    pub fn pick_ranges(&mut self) -> Vec<RangePick> {
        let picks = self.picks();
        match self.live_pick() {
            Some(live) => add_range(&picks, live),
            None => picks,
        }
    }

    /// How many ranges are picked (not counting the live selection).
    pub fn pick_count(&mut self) -> usize {
        self.picks().len()
    }

    /// Turn the live selection into a pick and leave a caret at its end. False when there was none.
    pub fn pick_commit_live(&mut self) -> bool {
        let Some(live) = self.live_pick() else {
            return false;
        };
        let picks = add_range(&self.picks(), live);
        self.set_picks(picks);
        self.sel = Selection::caret(live.to);
        self.stored_marks = None;
        true
    }

    /// The first click of a Ctrl/Cmd gesture (a click, or the start of a drag or word or line
    /// selection): the selection made so far becomes a pick, then a caret at `pos`; the new
    /// selection the app makes from there is the live one. A click without a drag adds nothing
    /// new but keeps the earlier selection picked.
    pub fn pick_click(&mut self, pos: usize) {
        self.pick_commit_live();
        let p = near_text(&self.doc, pos.min(self.doc.content_size()), 1);
        self.sel = Selection::caret(p);
        self.stored_marks = None;
    }

    /// Add `from..to` as a pick (Ctrl+drag, Ctrl+double-click on a word). False when nothing
    /// visible is in it.
    pub fn pick_add(&mut self, from: usize, to: usize) -> bool {
        let Some(r) = self.range_of(from, to) else {
            return false;
        };
        let picks = add_range(&self.picks(), r);
        self.set_picks(picks);
        true
    }

    /// The text range of the line (text block) holding `pos`.
    pub fn line_range_at(&self, pos: usize) -> Option<RangePick> {
        let p = near_text(&self.doc, pos.min(self.doc.content_size()), 1);
        let r = self.resolve(p);
        r.parent(&self.doc).is_textblock().then(|| RangePick {
            from: r.start(r.depth()),
            to: r.end(&self.doc, r.depth()),
        })
    }

    /// Ctrl+triple-click: pick the line holding `pos`.
    pub fn pick_line(&mut self, pos: usize) -> bool {
        match self.line_range_at(pos) {
            Some(l) => self.pick_add(l.from, l.to),
            None => false,
        }
    }

    /// Toggle the line holding `pos`: picked text on it is unpicked, else the whole line is
    /// picked. True when the line is picked afterwards.
    pub fn pick_toggle_line(&mut self, pos: usize) -> bool {
        let Some(l) = self.line_range_at(pos) else {
            return false;
        };
        let picks = self.picks();
        if picks
            .iter()
            .any(|p| p.from < l.to.max(l.from + 1) && p.to > l.from)
        {
            let mut out = Vec::new();
            for p in picks {
                if p.to <= l.from || p.from >= l.to {
                    out.push(p);
                    continue;
                }
                if p.from < l.from {
                    out.push(RangePick {
                        from: p.from,
                        to: l.from,
                    });
                }
                if p.to > l.to {
                    out.push(RangePick {
                        from: l.to,
                        to: p.to,
                    });
                }
            }
            self.set_picks(out);
            false
        } else {
            self.pick_add(l.from, l.to)
        }
    }

    /// Drop every pick (a plain click, Escape); `collapse` (Escape) also turns the live
    /// selection into a caret at its end.
    pub fn pick_clear(&mut self, collapse: bool) {
        self.set_picks(vec![]);
        if collapse {
            if let Selection::Text { .. } = self.sel {
                if !self.sel.is_empty() {
                    let (_, to) = self.range();
                    self.sel = Selection::caret(to);
                }
            }
        }
    }

    /// What `pos` is on: a picked range, the live selection, or neither.
    pub fn pick_hit(&mut self, pos: usize) -> PickHit {
        if touches(&self.picks(), pos) {
            return PickHit::Pick;
        }
        match self.live_pick() {
            Some(l) if pos >= l.from && pos <= l.to => PickHit::Selection,
            _ => PickHit::None,
        }
    }

    /// The picks as plain text: one range per line, in document order.
    pub fn pick_text(&mut self) -> String {
        let ranges = self.pick_ranges();
        ranges
            .iter()
            .map(|r| {
                plain_between(&self.doc, r.from, r.to, "\n", " ")
                    .trim()
                    .to_string()
            })
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// What the picks print as: each range as blocks, cut at both ends, formatting kept and
    /// list numbers continued, in document order.
    pub fn pick_blocks(&mut self) -> Vec<Node> {
        let ranges = self.pick_ranges();
        ranges
            .iter()
            .flat_map(|r| cut_blocks(&self.doc, r.from, r.to))
            .collect()
    }

    /// Copy the picks (and the live selection): the text and the blocks as HTML.
    pub fn pick_copy(&mut self) -> Clipboard {
        let text = self.pick_text();
        Clipboard {
            html: html_of(&self.pick_blocks()),
            text,
        }
    }

    /// Copy, then delete the picked text. Task lines cut away keep their tasks.
    pub fn pick_cut(&mut self) -> Clipboard {
        let c = self.pick_copy();
        self.delete_picks(true);
        c
    }

    /// Delete every picked range (and the live selection), last first; the caret lands where
    /// the first one was. One undo step; the picks are cleared. False when nothing is picked.
    pub fn pick_delete(&mut self) -> bool {
        self.delete_picks(false)
    }

    fn delete_picks(&mut self, keep_tasks: bool) -> bool {
        let keep = self.known_tasks.clone();
        let ranges = self.pick_ranges();
        let Some(first) = ranges.first().copied() else {
            return false;
        };
        self.checkpoint();
        for r in ranges.iter().rev() {
            self.sel = Selection::text(r.from, r.to);
            self.delete_selection();
        }
        self.set_picks(vec![]);
        self.sel = Selection::caret(near_text(
            &self.doc,
            first.from.min(self.doc.content_size()),
            1,
        ));
        if keep_tasks {
            self.keep_known_tasks(keep);
        }
        self.end_step();
        true
    }

    /// The text blocks any pick (or the live selection) touches, as paths, in document order.
    pub(crate) fn picked_lines(&mut self) -> Vec<Vec<usize>> {
        let ranges = self.pick_ranges();
        let size = self.doc.content_size();
        textblocks_between(&self.doc, 0, size)
            .into_iter()
            .filter(|(before, path)| {
                let (s, e) = (before + 1, before + 1 + self.doc.at(path).content_size());
                ranges
                    .iter()
                    .any(|r| (r.from < e && r.to > s) || (s == e && r.from <= s && r.to >= s))
            })
            .map(|(_, path)| path)
            .collect()
    }

    /// Tab on every picked line: list items go one level in (tasks nest under the task above),
    /// as the key does on a caret. One undo step; the picks stay on their text.
    pub fn pick_indent(&mut self) -> bool {
        self.pick_each_range(Editor::tab)
    }

    /// Shift+Tab on every picked line. One undo step; the picks stay on their text.
    pub fn pick_outdent(&mut self) -> bool {
        self.pick_each_range(Editor::shift_tab)
    }

    fn pick_each_range(&mut self, f: fn(&mut Editor) -> bool) -> bool {
        let ranges = self.pick_ranges();
        if ranges.is_empty() {
            return false;
        }
        let saved = self.save_anchors(&ranges);
        let sel0 = self.sel.clone();
        let before = self.doc.clone();
        self.checkpoint();
        let mut done = false;
        for r in ranges.iter().rev() {
            self.sel = Selection::text(r.from, r.to);
            done |= f(self);
        }
        if saved.sel.is_none() {
            self.sel = sel0;
        }
        self.restore_anchors(&saved, &|o| o);
        if self.doc == before {
            return false;
        }
        self.end_step();
        done
    }
}

/// A position as (text block ordinal, offset in it): what survives a change of structure.
pub(crate) type Anchor = (usize, usize);

pub(crate) struct Anchors {
    picks: Vec<(Anchor, Anchor)>,
    sel: Option<(Anchor, Anchor)>,
}

impl Editor {
    fn anchor_of(&self, blocks: &[(usize, Vec<usize>)], p: usize) -> Option<Anchor> {
        blocks.iter().enumerate().find_map(|(i, (before, path))| {
            let size = self.doc.at(path).content_size();
            (p > *before && p <= before + 1 + size).then(|| (i, p - before - 1))
        })
    }

    /// The picks (given as `ranges`, which includes the live selection) and the selection as anchors.
    pub(crate) fn save_anchors(&self, ranges: &[RangePick]) -> Anchors {
        let blocks = textblocks_between(&self.doc, 0, self.doc.content_size());
        let picks = ranges
            .iter()
            .filter_map(|r| {
                Some((
                    self.anchor_of(&blocks, r.from)?,
                    self.anchor_of(&blocks, r.to)?,
                ))
            })
            .collect();
        let sel = match self.sel {
            Selection::Text { anchor, head } => self
                .anchor_of(&blocks, anchor)
                .zip(self.anchor_of(&blocks, head)),
            _ => None,
        };
        Anchors { picks, sel }
    }

    /// Put the picks and the selection back from their anchors, `map` renumbering the blocks
    /// that moved. The live selection stays the selection; only the earlier ranges are picks.
    pub(crate) fn restore_anchors(&mut self, a: &Anchors, map: &dyn Fn(usize) -> usize) {
        let blocks = textblocks_between(&self.doc, 0, self.doc.content_size());
        let pos = |(i, off): Anchor| {
            blocks
                .get(map(i))
                .map(|(before, path)| before + 1 + off.min(self.doc.at(path).content_size()))
        };
        let mut ranges = Vec::new();
        for (f, t) in &a.picks {
            if let (Some(from), Some(to)) = (pos(*f), pos(*t)) {
                if to > from {
                    ranges = add_range(&ranges, RangePick { from, to });
                }
            }
        }
        if let Some((x, h)) = a.sel {
            if let (Some(x), Some(h)) = (pos(x), pos(h)) {
                self.sel = Selection::text(x, h);
            }
        }
        // The live selection is among `ranges`; it is the selection now, not a pick.
        if let Some(l) = self.live_pick() {
            ranges.retain(|r| *r != l);
        }
        self.set_picks(ranges);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notation::{parse, serialize};

    fn editor(src: &str) -> Editor {
        let (doc, sel) = parse(src).unwrap();
        Editor::new(doc, sel.unwrap_or(Selection::caret(1)))
    }

    fn show(ed: &Editor) -> String {
        serialize(&ed.doc, None, &|_, v| v.clone())
            .replace('\n', "")
            .trim_end_matches("<paragraph></paragraph>")
            .to_string()
    }

    /// The position of `word` (first occurrence) in the doc: (from, to).
    fn at(doc: &Node, word: &str) -> (usize, usize) {
        let mut out = None;
        doc.descendants(&mut |n, pos| {
            if out.is_none() && n.is_text() {
                if let Some(i) = n.text.find(word) {
                    let i = u16_len(&n.text[..i]);
                    out = Some((pos + i, pos + i + u16_len(word)));
                }
            }
            true
        });
        out.unwrap_or_else(|| panic!("no {word:?}"))
    }

    const DOC: &str = "<paragraph>The quick brown fox</paragraph><paragraph>jumps over</paragraph>\
        <orderedList><listItem><paragraph>First step</paragraph></listItem>\
        <listItem><paragraph>Second step</paragraph></listItem>\
        <listItem><paragraph>Third step</paragraph></listItem></orderedList>\
        <paragraph>Last line</paragraph>";

    fn text_of(doc: &Node, r: RangePick) -> String {
        plain_between(doc, r.from, r.to, "", "")
    }

    #[test]
    fn a_range_is_exactly_what_was_selected_whichever_way_it_was_dragged() {
        let ed = editor(DOC);
        let (from, to) = at(&ed.doc, "quick brown");
        assert_eq!(ed.range_of(from, to), Some(RangePick { from, to }));
        assert_eq!(ed.range_of(to, from), Some(RangePick { from, to }));
        assert_eq!(ed.range_of(from, from), None, "a caret picks nothing");
    }

    #[test]
    fn a_triple_click_picks_just_the_line() {
        let ed = editor(DOC);
        let (line_start, _) = at(&ed.doc, "The quick");
        let (next_start, _) = at(&ed.doc, "jumps over");
        let r = ed.range_of(line_start, next_start).unwrap();
        assert_eq!(text_of(&ed.doc, r), "The quick brown fox");
        // A drag that starts at the very end of a line starts on the next one.
        let (_, end_first) = at(&ed.doc, "brown fox");
        let (_, end_second) = at(&ed.doc, "jumps");
        let s = ed.range_of(end_first, end_second).unwrap();
        assert_eq!(text_of(&ed.doc, s), "jumps");
    }

    #[test]
    fn whitespace_alone_picks_nothing() {
        let ed = editor("<paragraph>a   b</paragraph><paragraph></paragraph>");
        assert_eq!(ed.range_of(2, 5), None, "the spaces between two words");
    }

    #[test]
    fn overlapping_or_touching_ranges_become_one_separate_ones_stay_in_order() {
        let r = |from, to| RangePick { from, to };
        assert_eq!(add_range(&[r(10, 20)], r(15, 30)), [r(10, 30)]);
        assert_eq!(add_range(&[r(10, 20)], r(20, 25)), [r(10, 25)], "touching");
        assert_eq!(
            add_range(&[r(10, 20), r(40, 50)], r(25, 30)),
            [r(10, 20), r(25, 30), r(40, 50)]
        );
        assert_eq!(
            add_range(&[r(10, 20), r(30, 40)], r(15, 35)),
            [r(10, 40)],
            "one range bridging two"
        );
        assert!(touches(&[r(10, 20)], 20) && !touches(&[r(10, 20)], 21));
    }

    #[test]
    fn picks_move_with_the_text_through_edits() {
        let mut ed = editor(DOC);
        let (from, to) = at(&ed.doc, "quick");
        assert!(ed.pick_add(from, to));
        let word = |ed: &mut Editor| {
            let p = ed.picks();
            p.first().map(|r| text_of(&ed.doc, *r))
        };
        // Typing before it shifts it.
        ed.sel = Selection::caret(1);
        ed.insert_text("Well, ");
        assert_eq!(word(&mut ed).as_deref(), Some("quick"));
        // Typing inside makes it longer.
        let (f, _) = at(&ed.doc, "quick");
        ed.sel = Selection::caret(f + 2);
        ed.insert_text("XX");
        assert_eq!(word(&mut ed).as_deref(), Some("quXXick"));
        // Typing at either edge stays outside.
        let r = ed.picks()[0];
        ed.sel = Selection::caret(r.from);
        ed.insert_text("<<");
        assert_eq!(word(&mut ed).as_deref(), Some("quXXick"));
        let r = ed.picks()[0];
        ed.sel = Selection::caret(r.to);
        ed.insert_text(">>");
        assert_eq!(word(&mut ed).as_deref(), Some("quXXick"));
        // Deleting part of it shrinks it; deleting all of it drops it.
        let r = ed.picks()[0];
        ed.delete_range(r.from, r.from + 2);
        ed.finish();
        assert_eq!(word(&mut ed).as_deref(), Some("XXick"));
        let r = ed.picks()[0];
        ed.delete_range(r.from - 1, r.to + 1);
        ed.finish();
        assert!(ed.picks().is_empty());
    }

    #[test]
    fn a_box_changed_without_a_step_keeps_its_picks_by_diff() {
        let mut ed = editor(DOC);
        let (from, to) = at(&ed.doc, "quick");
        ed.pick_add(from, to);
        // Others' edit: a word typed before it, the whole tree replaced.
        let (mut edited, _) = parse(&DOC.replace("The quick", "Well, The quick")).unwrap();
        std::mem::swap(&mut ed.doc, &mut edited);
        let p = ed.picks()[0];
        assert_eq!(text_of(&ed.doc, p), "quick");
        let mut ed = editor(DOC);
        ed.pick_add(from, to);
        let (mut inside, _) = parse(&DOC.replace("quick", "quiXXck")).unwrap();
        std::mem::swap(&mut ed.doc, &mut inside);
        let p = ed.picks()[0];
        assert_eq!(text_of(&ed.doc, p), "quiXXck");
    }

    #[test]
    fn picked_pieces_print_as_they_are_partial_lines_stay_partial_in_order() {
        let mut ed = editor(
            "<paragraph>plain and </paragraph><paragraph><bold>bold</bold> tail</paragraph>",
        );
        let (a, b) = at(&ed.doc, "and");
        let (c, _) = at(&ed.doc, "bold");
        let (_, e) = at(&ed.doc, " tail");
        ed.pick_add(c, e);
        ed.pick_add(a, b);
        let blocks = ed.pick_blocks();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].text_content(), "and");
        assert_eq!(blocks[1].text_content(), "bold tail");
        assert_eq!(blocks[1].content[0].marks.len(), 1, "bold kept");
        assert!(ed.pick_copy().html.contains("<strong>bold</strong> tail"));
    }

    #[test]
    fn a_piece_picked_inside_a_numbered_item_keeps_its_number() {
        let mut ed = editor(DOC);
        let (from, to) = at(&ed.doc, "Second");
        ed.pick_add(from, to);
        let blocks = ed.pick_blocks();
        assert_eq!(blocks[0].kind, "orderedList");
        assert_eq!(blocks[0].attr("start"), &json!(2.0));
        assert_eq!(ed.pick_text(), "Second");
    }

    #[test]
    fn a_range_across_lines_prints_each_cut_at_both_ends_text_is_one_range_per_line() {
        let mut ed = editor(DOC);
        let (from, _) = at(&ed.doc, "brown");
        let (_, to) = at(&ed.doc, "jumps");
        ed.pick_add(from, to);
        let texts: Vec<_> = ed.pick_blocks().iter().map(Node::text_content).collect();
        assert_eq!(texts, ["brown fox", "jumps"]);
        let (lf, lt) = at(&ed.doc, "Last");
        ed.pick_add(lf, lt);
        assert_eq!(ed.pick_text(), "brown fox\njumps\nLast");
    }

    #[test]
    fn the_live_selection_counts_and_a_ctrl_click_commits_it() {
        let mut ed = editor(DOC);
        let (f, t) = at(&ed.doc, "quick");
        ed.sel = Selection::text(f, t);
        assert_eq!(ed.pick_count(), 0);
        assert_eq!(
            ed.pick_ranges().len(),
            1,
            "the live selection is highlighted too"
        );
        let (lf, _) = at(&ed.doc, "Last");
        ed.pick_click(lf);
        assert_eq!(
            ed.pick_count(),
            1,
            "the selection made so far became a pick"
        );
        assert_eq!(ed.sel, Selection::caret(lf));
        // A click without a drag keeps what was picked.
        ed.pick_click(lf + 2);
        assert_eq!(ed.pick_count(), 1);
        assert_eq!(ed.pick_hit(f + 1), PickHit::Pick);
        assert_eq!(ed.pick_hit(lf + 1), PickHit::None);
        ed.sel = Selection::text(lf, lf + 4);
        assert_eq!(ed.pick_hit(lf + 1), PickHit::Selection);
        // Escape-like clear: everything goes, the selection collapses.
        ed.pick_clear(true);
        assert_eq!(ed.pick_count(), 0);
        assert!(ed.sel.is_empty());
    }

    #[test]
    fn toggling_a_line_picks_it_and_unpicks_it() {
        let mut ed = editor(DOC);
        let (f, _) = at(&ed.doc, "jumps");
        assert!(ed.pick_toggle_line(f + 1));
        assert_eq!(ed.pick_text(), "jumps over");
        let (s, _) = at(&ed.doc, "Second");
        assert!(ed.pick_toggle_line(s));
        assert_eq!(ed.pick_text(), "jumps over\nSecond step");
        assert!(!ed.pick_toggle_line(f + 1));
        assert_eq!(ed.pick_text(), "Second step");
    }

    #[test]
    fn delete_removes_every_range_in_one_step() {
        let mut ed = editor(DOC);
        ed.bind(nv_model::new_doc(), "default", crate::bind::Clock::manual());
        let (a, b) = at(&ed.doc, "quick ");
        ed.pick_add(a, b);
        let (c, d) = at(&ed.doc, "Second step");
        ed.pick_add(c, d);
        let (e, f) = at(&ed.doc, "Last");
        ed.sel = Selection::text(e, f);
        assert!(ed.pick_delete());
        let shown = show(&ed);
        assert!(shown.contains("The brown fox"), "{shown}");
        assert!(shown.contains("<paragraph> line</paragraph>"), "{shown}");
        assert!(!shown.contains("Second"), "{shown}");
        assert_eq!(ed.pick_count(), 0);
        assert!(ed.undo());
        assert!(show(&ed).contains("quick") && show(&ed).contains("Second step"));
        assert!(show(&ed).contains("Last line"));
    }

    #[test]
    fn cut_copies_then_deletes() {
        let mut ed = editor(DOC);
        let (a, b) = at(&ed.doc, "jumps over");
        ed.pick_add(a, b);
        let c = ed.pick_cut();
        assert_eq!(c.text, "jumps over");
        assert!(c.html.contains("<p>jumps over</p>"));
        assert!(!show(&ed).contains("jumps over"));
    }

    #[test]
    fn indent_and_outdent_act_on_every_picked_line_and_keep_the_picks() {
        let mut ed = editor(
            "<bulletList><listItem><paragraph>one</paragraph></listItem>\
             <listItem><paragraph>two</paragraph></listItem>\
             <listItem><paragraph>three</paragraph></listItem>\
             <listItem><paragraph>four</paragraph></listItem></bulletList>",
        );
        ed.bind(nv_model::new_doc(), "default", crate::bind::Clock::manual());
        let (a, b) = at(&ed.doc, "two");
        ed.pick_add(a, b);
        let (c, d) = at(&ed.doc, "four");
        ed.pick_add(c, d);
        assert!(ed.pick_indent());
        let s = show(&ed);
        assert_eq!(
            s,
            "<bulletList><listItem><paragraph>one</paragraph><bulletList><listItem><paragraph>two</paragraph></listItem></bulletList></listItem>\
             <listItem><paragraph>three</paragraph><bulletList><listItem><paragraph>four</paragraph></listItem></bulletList></listItem></bulletList>"
        );
        assert_eq!(ed.pick_text(), "two\nfour", "the picks stay on their text");
        assert!(ed.pick_outdent());
        assert_eq!(
            show(&ed),
            "<bulletList><listItem><paragraph>one</paragraph></listItem>\
             <listItem><paragraph>two</paragraph></listItem>\
             <listItem><paragraph>three</paragraph></listItem>\
             <listItem><paragraph>four</paragraph></listItem></bulletList>"
        );
        assert_eq!(ed.pick_text(), "two\nfour");
        // Nothing to indent: the first item has nothing above it.
        ed.pick_clear(false);
        let (a, b) = at(&ed.doc, "one");
        ed.pick_add(a, b);
        let r = ed.pick_indent();
        assert!(!r, "{}", show(&ed));
    }

    #[test]
    fn escape_and_the_commands_reach_the_picks() {
        let mut ed = editor(
            "<bulletList><listItem><paragraph>one</paragraph></listItem>\
             <listItem><paragraph>two</paragraph></listItem></bulletList>",
        );
        let (a, b) = at(&ed.doc, "two");
        ed.pick_add(a, b);
        assert!(ed.command("pickMoveUp", &json!({})).unwrap());
        assert!(ed.doc.at(&[0]).content[0].text_content() == "two");
        assert!(ed.command("pickIndent", &json!({})).unwrap() == false);
        assert!(ed.command("pickClear", &json!({"collapse": true})).unwrap());
        assert_eq!(ed.pick_count(), 0);
        let (a, b) = at(&ed.doc, "one");
        ed.pick_add(a, b);
        assert!(ed.key("Escape"), "Escape drops the picks");
        assert_eq!(ed.pick_count(), 0);
        assert!(!ed.key("Escape"));
        let (a, b) = at(&ed.doc, "two");
        ed.pick_add(a, b);
        assert!(ed.command("pickDelete", &json!({})).unwrap());
        assert!(!show(&ed).contains("two"));
    }
}
