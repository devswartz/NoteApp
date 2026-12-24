//! Dragging a line to another place in its box, the same rules on every app
//! (docs/design/drag-drop-rules.md on main; the web's `src/editor/lineDropCore.ts` and `lineDrop.ts`).
//!
//! Before, the apps dropped a block "before or after the block under the pointer" (`move_block_to`):
//! the line under the pointer was found from its x too (over the gutter, the bullets or a nested
//! indent it was another line or none), and a task or paragraph dropped on a list line went
//! before or after the WHOLE list. So a task could not be dropped midway through a bullet list.
//! Now:
//!   - the box is a column of ROWS (a list line, a task's own line, any other block; the dragged
//!     line and what is under it left out). The pointer's height alone picks the gap between two
//!     rows ([`drop_gap`]);
//!   - at a gap the line can only go to a few SPOTS that keep the outline intact ([`Editor::line_drop_spots`]):
//!     one deeper than the row above (its child: a sub-point, a task's note or subtask), the same
//!     level, or shallower up to the parents that end there, never shallower than the row below;
//!   - the app measures each spot's indent on screen (from its `containers`, as it indents view
//!     lines) and the pointer's x snaps among them ([`drop_pick`]);
//!   - a task is never made a list item: mid-list it goes under the list line above, so the list
//!     stays one list. A task dropped in a task's notes becomes its subtask: `sync_tasks` sends the
//!     new parent to the task store after the edit, exactly as for Tab.

use crate::editor::{near_text, Editor};
use crate::node::Node;
use crate::pos::resolve;
use crate::schema::schema;
use crate::selection::Selection;
use crate::tasks::TASK;
use serde_json::json;

/// How far left of the box the gutter counts as the box (the grips and fold arrows live there), points.
pub const GUTTER: f64 = 64.0;
/// The pointer must be this far into a deeper level's text to drop there.
pub const DEEPER_PAST: f64 = 24.0;
/// Left of the hovered level's text by more than this (the grips sit closer), one level shallower; each further STEP, one more.
pub const SHALLOWER_AT: f64 = 48.0;
pub const STEP: f64 = 24.0;

/// One row of the box: where its node starts and where its own line ends (its children start
/// there, if any).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LineRow {
    pub pos: usize,
    pub line_end: usize,
    /// The containers its own line sits in, from the box down (as `ViewLine::containers`).
    pub containers: Vec<String>,
}

/// The rows of a document, top to bottom (lineDropCore.ts `lineRows`).
pub fn line_rows(doc: &Node) -> Vec<LineRow> {
    shown_rows(doc, &|_| false)
}

/// `line_rows` without the task lines `hidden` says the view hides, and everything under them.
fn shown_rows(doc: &Node, hidden: &dyn Fn(&Node) -> bool) -> Vec<LineRow> {
    fn walk(
        n: &Node,
        start: usize,
        skip_first: bool,
        hidden: &dyn Fn(&Node) -> bool,
        path: &mut Vec<String>,
        out: &mut Vec<LineRow>,
    ) {
        let mut pos = start;
        for (i, c) in n.content.iter().enumerate() {
            let here = pos;
            pos += c.node_size();
            if skip_first && i == 0 || hidden(c) {
                continue;
            }
            if c.is_list() {
                path.push(c.kind.clone());
                let mut at = here + 1;
                for item in &c.content {
                    let item_at = at;
                    at += item.node_size();
                    let Some(first) = item.content.first() else {
                        continue;
                    };
                    if !item.is_list_item() {
                        continue;
                    }
                    path.push(item.kind.clone());
                    out.push(LineRow {
                        pos: item_at,
                        line_end: item_at + 1 + first.node_size(),
                        containers: path.clone(),
                    });
                    walk(item, item_at + 1, true, hidden, path, out);
                    path.pop();
                }
                path.pop();
            } else if c.is(TASK) {
                out.push(LineRow {
                    pos: here,
                    line_end: here + 1,
                    containers: path.clone(),
                });
                path.push(c.kind.clone());
                walk(c, here + 1, false, hidden, path, out);
                path.pop();
            } else {
                out.push(LineRow {
                    pos: here,
                    line_end: here + c.node_size(),
                    containers: path.clone(),
                });
            }
        }
    }
    let mut out = Vec::new();
    walk(doc, 0, false, hidden, &mut Vec::new(), &mut out);
    out
}

/// What is being dragged: its row, the node, the list around it (list lines) and the range that
/// leaves with it (the whole list when it was the list's only line).
#[derive(Debug, Clone)]
pub struct LineSource {
    pub from: usize,
    pub node: Node,
    pub list: Option<Node>,
    pub remove_path: Vec<usize>,
    pub remove_from: usize,
    pub remove_to: usize,
    /// The document without it (spots refer to it).
    pub removed: Node,
}

impl LineSource {
    /// A position of the original document in the document without the line.
    pub fn map(&self, p: usize) -> usize {
        if p <= self.remove_from {
            p
        } else if p >= self.remove_to {
            p - (self.remove_to - self.remove_from)
        } else {
            self.remove_from
        }
    }
}

/// A place the line can go at a gap.
#[derive(Debug, Clone, PartialEq)]
pub struct DropSpot {
    /// Position in the document without the line.
    pub pos: usize,
    /// A list line going where only a list fits: it gets a new list like this one (no items).
    pub wrap: Option<Node>,
    /// The containers the line's text would sit in, from the box down (as `ViewLine::containers`):
    /// the app indents it as it indents a view line with these containers.
    pub containers: Vec<String>,
    /// What the line becomes there, when that isn't obvious (`Subtask of “…”`, `Under “…”`).
    pub hint: Option<String>,
}

fn quote(s: &str) -> String {
    let s = s.trim();
    if s.chars().count() > 40 {
        format!("“{}…”", s.chars().take(39).collect::<String>())
    } else {
        format!("“{s}”")
    }
}

/// The containers of the position `pos` (ancestor kinds, from the box down).
fn containers_at(doc: &Node, pos: usize) -> Vec<String> {
    let r = resolve(doc, pos);
    (1..=r.depth())
        .map(|d| r.node(doc, d).kind.clone())
        .collect()
}

impl Editor {
    /// The rows of the box (top to bottom).
    pub fn line_rows(&self) -> Vec<LineRow> {
        line_rows(&self.doc)
    }

    /// The line a drag from position `pos` takes: the row holding `pos` (a list line, a task's
    /// own line, a note's paragraph, any other block). None when there is none, or it is the
    /// only block of the box.
    pub fn line_source(&self, pos: usize) -> Option<LineSource> {
        if pos > self.doc.content_size() {
            return None;
        }
        let row = line_rows(&self.doc)
            .into_iter()
            .find(|r| r.pos <= pos && pos < r.line_end.max(r.pos + 1))?;
        let r = resolve(&self.doc, row.pos);
        let mut path = r.path.clone();
        path.push(r.index);
        let node = self.doc.at(&path).clone();
        let from = row.pos;
        let to = from + node.node_size();
        let (list, remove_path, remove_from, remove_to) = if node.is_list_item() {
            let lp = r.path.clone();
            let list = self.doc.at(&lp).clone();
            if list.content.len() == 1 {
                let lr = resolve(&self.doc, r.before(r.depth()));
                (
                    Some(list.copy(vec![])),
                    lp.clone(),
                    lr.pos,
                    lr.pos + list.node_size(),
                )
            } else {
                (Some(list.copy(vec![])), path.clone(), from, to)
            }
        } else {
            if path.len() == 1 && self.doc.content.len() == 1 {
                return None;
            }
            (None, path.clone(), from, to)
        };
        let mut removed = self.doc.clone();
        let (pp, i) = (
            &remove_path[..remove_path.len() - 1],
            remove_path[remove_path.len() - 1],
        );
        removed.at_mut(pp).content.remove(i);
        Some(LineSource {
            from,
            node,
            list,
            remove_path,
            remove_from,
            remove_to,
            removed,
        })
    }

    /// The rows a drag of `src` can drop between: every row on screen but the dragged line's own.
    pub fn line_drop_rows(&self, src: &LineSource) -> Vec<LineRow> {
        shown_rows(&self.doc, &|n| self.is_hidden_line(n))
            .into_iter()
            .filter(|r| r.pos < src.remove_from || r.pos >= src.remove_to)
            .collect()
    }

    /// The spots at the gap between rows `above` and `below` (from `line_drop_rows`; either may be
    /// missing: the top or the bottom of the box), in document order (deepest under `above` first).
    /// Spots whose line would sit in the same containers are one choice: the one that needs no new
    /// list wins (it joins the list).
    pub fn line_drop_spots(
        &self,
        src: &LineSource,
        above: Option<&LineRow>,
        below: Option<&LineRow>,
    ) -> Vec<DropSpot> {
        let doc = &src.removed;
        let a = above.map_or(0, |r| src.map(r.line_end));
        let b = below.map_or(doc.content_size(), |r| src.map(r.pos));
        let kind = src.node.kind.as_str();
        let mut out: Vec<DropSpot> = Vec::new();
        for p in a..=b.min(doc.content_size()) {
            let r = resolve(doc, p);
            let parent = r.parent(doc);
            if parent.is_textblock() || parent.is_leaf() || parent.is("codeBlock") {
                continue;
            }
            // Never into a task the view hides: the line would vanish with it.
            if (1..=r.depth()).any(|d| self.is_hidden_line(r.node(doc, d))) {
                continue;
            }
            let fits = |k: &str| {
                let mut kids: Vec<&str> = parent.content.iter().map(|c| c.kind.as_str()).collect();
                kids.insert(r.index, k);
                schema().valid_content(&parent.kind, &kids)
            };
            let wrap = if fits(kind) {
                None
            } else if let Some(list) = src.list.as_ref().filter(|l| fits(&l.kind)) {
                // A new list of the line's own type; a numbered one starts at 1.
                Some(if list.is("orderedList") {
                    list.clone()
                        .with_attr("start", json!(1))
                        .with_attr("continued", json!(false))
                } else {
                    list.clone()
                })
            } else {
                continue;
            };
            let mut containers = containers_at(doc, p);
            if let Some(w) = &wrap {
                containers.push(w.kind.clone());
            }
            if src.node.is_list_item() {
                containers.push(src.node.kind.clone());
            }
            let spot = DropSpot {
                pos: p,
                hint: self.spot_hint(src, p),
                wrap,
                containers,
            };
            match out.iter_mut().find(|s| s.containers == spot.containers) {
                Some(same) => {
                    if same.wrap.is_some() && spot.wrap.is_none() {
                        *same = spot;
                    }
                }
                None => out.push(spot),
            }
        }
        out
    }

    /// The hint for a spot: under a task (a subtask, or a note / a list line's child in its notes),
    /// under a list line, or none (a plain move among siblings or at the top).
    fn spot_hint(&self, src: &LineSource, p: usize) -> Option<String> {
        let doc = &src.removed;
        let r = resolve(doc, p);
        let mut item: Option<String> = None;
        for d in (1..=r.depth()).rev() {
            let n = r.node(doc, d);
            if n.is(TASK) {
                let id = n.attr("taskId").as_str().unwrap_or("");
                let title = self
                    .tasks
                    .title(id)
                    .filter(|t| !t.trim().is_empty())
                    .unwrap_or_else(|| "untitled task".into());
                return Some(if src.node.is(TASK) {
                    format!("Subtask of {}", quote(&title))
                } else {
                    match &item {
                        Some(i) => format!(
                            "Under {} in {}",
                            quote(if i.is_empty() { "list line" } else { i }),
                            quote(&title)
                        ),
                        None => format!("Note of {}", quote(&title)),
                    }
                });
            }
            if item.is_none() && n.is_list_item() {
                item = Some(
                    n.content
                        .first()
                        .map(Node::text_content)
                        .unwrap_or_default(),
                );
            }
        }
        item.map(|i| {
            format!(
                "Under {}",
                quote(if i.is_empty() { "list line" } else { &i })
            )
        })
    }

    /// Move the dragged line to `spot`: one undo step, the caret in the moved line. False when
    /// that leaves the box as it was (dropped where it is) or the spot doesn't fit.
    pub fn line_drop(&mut self, src: &LineSource, spot: &DropSpot) -> bool {
        let mut doc = src.removed.clone();
        if spot.pos > doc.content_size() {
            return false;
        }
        let r = resolve(&doc, spot.pos);
        let content = match &spot.wrap {
            Some(w) => w.copy(vec![src.node.clone()]),
            None => src.node.clone(),
        };
        doc.at_mut(&r.path).content.insert(r.index, content);
        if doc == self.doc {
            return false;
        }
        // The box always ends in a paragraph (`finish` would add it after this step: two undo steps).
        if !doc.content.last().is_some_and(|n| n.is("paragraph")) {
            doc.content.push(Node::el("paragraph", vec![]));
        }
        self.checkpoint();
        self.doc = doc;
        let at = spot.pos + usize::from(spot.wrap.is_some());
        self.sel = Selection::caret(near_text(
            &self.doc,
            (at + 1).min(self.doc.content_size()),
            1,
        ));
        self.checkpoint();
        true
    }
}

/// Which gap the pointer's height picks: the row at `y` (or the nearest), its top half the gap
/// above it, its bottom half the gap below. `tops`/`bottoms` are the rows' own lines on screen, in
/// order. Returns (gap, hovered row): gap `g` lies between rows `g - 1` and `g`.
pub fn drop_gap(tops: &[f64], bottoms: &[f64], y: f64) -> Option<(usize, usize)> {
    let n = tops.len().min(bottoms.len());
    if n == 0 {
        return None;
    }
    let mut hit = 0;
    let mut best = f64::INFINITY;
    for i in 0..n {
        let d = if y < tops[i] {
            tops[i] - y
        } else if y > bottoms[i] {
            y - bottoms[i]
        } else {
            0.0
        };
        if d < best {
            best = d;
            hit = i;
        }
    }
    let mid = (tops[hit] + bottoms[hit]) / 2.0;
    Some((if y >= mid { hit + 1 } else { hit }, hit))
}

/// The spot x picks (index into `xs`): spots are measured on screen (`xs`, where each one's text
/// would start); start at the one nearest the hovered row's text (`hovered_x`); the pointer `x` at
/// least DEEPER_PAST into a deeper level's text goes there; more than SHALLOWER_AT left of the
/// start, one level out, one more for each further STEP. Never outside the spots.
pub fn drop_pick(xs: &[f64], hovered_x: f64, x: f64) -> Option<usize> {
    if xs.is_empty() {
        return None;
    }
    // Levels by indent (spots less than 4 apart are one level: the first one stands for it).
    let mut order: Vec<usize> = Vec::new();
    for (i, &sx) in xs.iter().enumerate() {
        if !order.iter().any(|&j| (xs[j] - sx).abs() < 4.0) {
            order.push(i);
        }
    }
    order.sort_by(|&p, &q| xs[p].total_cmp(&xs[q]));
    let mut anchor = 0;
    for k in 0..order.len() {
        if (xs[order[k]] - hovered_x).abs() < (xs[order[anchor]] - hovered_x).abs() {
            anchor = k;
        }
    }
    let mut pick = anchor;
    for k in anchor + 1..order.len() {
        if x >= xs[order[k]] + DEEPER_PAST {
            pick = k;
        }
    }
    let ax = xs[order[anchor]];
    if pick == anchor && x < ax - SHALLOWER_AT {
        let out = ((ax - SHALLOWER_AT - x) / STEP).floor() as usize + 1;
        pick = anchor.saturating_sub(out);
    }
    Some(order[pick])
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

    /// The gap just under the row whose line holds `word` (in the rows without the source).
    fn spots_under(ed: &Editor, src: &LineSource, word: &str) -> Vec<DropSpot> {
        let rows = ed.line_drop_rows(src);
        let p = at(ed, word);
        let i = rows
            .iter()
            .position(|r| r.pos <= p && p < r.line_end)
            .unwrap();
        ed.line_drop_spots(src, rows.get(i), rows.get(i + 1))
    }

    const LIST: &str = "<bulletList>\
        <listItem><paragraph>one</paragraph></listItem>\
        <listItem><paragraph>two</paragraph></listItem>\
        <listItem><paragraph>three</paragraph></listItem>\
        </bulletList><taskRef taskId=\"t\"></taskRef><paragraph>end</paragraph>";

    #[test]
    fn a_task_dropped_mid_list_goes_under_the_line_above_and_the_list_stays_one() {
        let mut ed = editor(LIST);
        let task = ed.doc.content_size() - "end".len() - 2 - 2; // before the taskRef
        let src = ed.line_source(task).expect("the task's line");
        assert!(src.node.is(TASK));
        let spots = spots_under(&ed, &src, "one");
        // Only one place between "one" and "two": under "one" (a task can't be a list item).
        assert_eq!(spots.len(), 1);
        assert_eq!(spots[0].containers, ["bulletList", "listItem"]);
        assert_eq!(spots[0].hint.as_deref(), Some("Under “one”"));
        assert!(ed.line_drop(&src, &spots[0]));
        assert_eq!(
            show(&ed),
            "<bulletList><listItem><paragraph>one</paragraph><taskRef taskId=\"t\"></taskRef></listItem><listItem><paragraph>two</paragraph></listItem><listItem><paragraph>three</paragraph></listItem></bulletList><paragraph>end</paragraph>"
        );
        assert!(ed.undo());
        assert_eq!(show(&ed), LIST);
    }

    #[test]
    fn at_the_end_of_a_list_a_task_can_go_under_the_last_line_or_after_the_list() {
        let ed = editor(LIST);
        let src = ed.line_source(at(&ed, "end") - 3).unwrap();
        assert!(src.node.is(TASK));
        let rows = ed.line_drop_rows(&src);
        // rows: one, two, three, end (the task left out)
        assert_eq!(rows.len(), 4);
        let spots = ed.line_drop_spots(&src, rows.get(2), rows.get(3));
        let c: Vec<_> = spots.iter().map(|s| s.containers.clone()).collect();
        assert_eq!(
            c,
            vec![
                vec!["bulletList".to_string(), "listItem".to_string()],
                vec![]
            ]
        );
    }

    #[test]
    fn a_list_line_joins_the_list_or_nests_and_never_takes_the_rows_below_away() {
        let ed = editor(
            "<paragraph>top</paragraph><bulletList><listItem><paragraph>a</paragraph><bulletList><listItem><paragraph>a1</paragraph></listItem></bulletList></listItem><listItem><paragraph>b</paragraph></listItem></bulletList><paragraph>end</paragraph>",
        );
        let src = ed.line_source(at(&ed, "b")).unwrap();
        // Between "a" and "a1": only as a1's sibling (not a's sibling: a1 would leave a).
        let s = spots_under(&ed, &src, "a");
        assert_eq!(s.len(), 1);
        assert_eq!(
            s[0].containers,
            ["bulletList", "listItem", "bulletList", "listItem"]
        );
        // Between "a1" and "end": a1's child, a1's sibling, a's sibling (joins), top level (joins too: same indent → one).
        let s = spots_under(&ed, &src, "a1");
        let c: Vec<_> = s.iter().map(|s| s.containers.len()).collect();
        assert_eq!(c, vec![6, 4, 2]);
        assert!(s
            .iter()
            .all(|s| s.wrap.is_none() || s.containers.len() == 6));
    }

    #[test]
    fn a_task_under_a_task_is_its_subtask() {
        let mut ed = editor("<taskRef taskId=\"p\"></taskRef><taskRef taskId=\"c\"></taskRef><paragraph>end</paragraph>");
        let src = ed.line_source(2).unwrap(); // before the second task
        assert_eq!(src.node.attr("taskId"), &json!("c"));
        let rows = ed.line_drop_rows(&src);
        let spots = ed.line_drop_spots(&src, rows.first(), rows.get(1));
        assert_eq!(spots.len(), 2);
        assert_eq!(spots[0].containers, ["taskRef"]);
        assert_eq!(spots[0].hint.as_deref(), Some("Subtask of “untitled task”"));
        assert!(spots[1].hint.is_none());
        // Dropped where it is: nothing.
        assert!(!ed.line_drop(&src, &spots[1]));
        assert!(ed.line_drop(&src, &spots[0]));
        assert_eq!(show(&ed), "<taskRef taskId=\"p\"><taskRef taskId=\"c\"></taskRef></taskRef><paragraph>end</paragraph>");
        assert_eq!(
            crate::tasks::task_parents(&ed.doc)["c"].as_deref(),
            Some("p")
        );
    }

    #[test]
    fn hidden_tasks_are_no_rows_and_nothing_goes_into_them() {
        let mut ed = editor("<taskRef taskId=\"p\"></taskRef><taskRef taskId=\"h\"><paragraph>n</paragraph></taskRef><paragraph>end</paragraph>");
        ed.hidden_tasks = vec!["h".into()];
        let src = ed.line_source(at(&ed, "end")).unwrap();
        let rows = ed.line_drop_rows(&src);
        assert_eq!(rows.len(), 1, "only the shown task");
        let spots = ed.line_drop_spots(&src, rows.first(), rows.get(1));
        assert!(!spots.is_empty());
        for (i, s) in spots.iter().enumerate() {
            let mut ed = editor(&show(&ed));
            ed.hidden_tasks = vec!["h".into()];
            let src = ed.line_source(at(&ed, "end")).unwrap();
            ed.line_drop(&src, s);
            assert!(
                show(&ed).contains("<taskRef taskId=\"h\"><paragraph>n</paragraph></taskRef>"),
                "spot {i}: {}",
                show(&ed)
            );
        }
    }

    #[test]
    fn the_only_line_of_a_list_takes_its_list_and_gets_a_new_one_where_it_lands() {
        let mut ed = editor("<paragraph>x</paragraph><orderedList start=4><listItem><paragraph>n</paragraph></listItem></orderedList><paragraph>y</paragraph>");
        let src = ed.line_source(at(&ed, "n")).unwrap();
        let rows = ed.line_drop_rows(&src);
        assert_eq!(rows.len(), 2);
        let spots = ed.line_drop_spots(&src, None, rows.first());
        assert_eq!(spots.len(), 1);
        assert!(ed.line_drop(&src, &spots[0]));
        assert!(
            show(&ed).starts_with("<orderedList><listItem><paragraph>n<"),
            "{}",
            show(&ed)
        );
    }

    #[test]
    fn the_gap_and_the_snap() {
        let tops = [0.0, 20.0, 40.0];
        let bottoms = [18.0, 38.0, 58.0];
        assert_eq!(drop_gap(&tops, &bottoms, 25.0), Some((1, 1)));
        assert_eq!(drop_gap(&tops, &bottoms, 35.0), Some((2, 1)));
        assert_eq!(drop_gap(&tops, &bottoms, -50.0), Some((0, 0)));
        assert_eq!(drop_gap(&tops, &bottoms, 99.0), Some((3, 2)));
        // Levels at 0, 26, 52; hovering the 26 one.
        let xs = [52.0, 26.0, 0.0];
        assert_eq!(drop_pick(&xs, 26.0, 30.0), Some(1));
        assert_eq!(drop_pick(&xs, 26.0, 80.0), Some(0));
        assert_eq!(drop_pick(&xs, 26.0, -30.0), Some(2));
        assert_eq!(drop_pick(&xs, 26.0, -400.0), Some(2));
        assert_eq!(drop_pick(&xs, 26.0, 900.0), Some(0));
    }
}
