//! Markdown to editor blocks: the web's "Import Markdown" (`exportPage.ts` `importMarkdownFiles`,
//! TipTap's markdown parser, then `sanitizeContent` and `liftInlineImages`). CommonMark with the
//! GitHub extras the web reads: ATX and setext headings (levels above 3 become 3, the editor has
//! three), paragraphs (a line break inside one is a hard break, as the web shows it), bullet,
//! ordered (`1.` and `1)`, any start number) and task (`- [ ]`, `- [x]`) lists with nesting,
//! block quotes, fenced and indented code (the info string's first word is the language), tables
//! (header row, alignment), thematic breaks, images, links (also `<url>` and bare http(s) URLs),
//! `**bold**`, `*italic*`, `***both***`, `~~strike~~` and `` `code` ``. Links and images the editor
//! does not allow (`nv_model::urls`) are dropped: an unsafe link keeps its text, an unsafe image
//! (including a relative path) disappears. Images are blocks in the editor, so a line with images
//! is split around them (empty pieces dropped). The reverse is `nv_model::to_markdown`.

use crate::node::{add_mark, Mark, Node};
use crate::schema::Attrs;
use nv_model::urls::{safe_image_url, safe_link_url};
use serde_json::{json, Value};

/// A leading `# Title` line split from the rest, as the web's `splitTitle`.
pub fn split_title(md: &str) -> (Option<String>, String) {
    let text = md.strip_prefix('\u{feff}').unwrap_or(md);
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let rest = text.trim_start();
    if let Some(after) = rest.strip_prefix('#') {
        if after.starts_with(|c: char| c.is_whitespace() && c != '\n') {
            let (line, tail) = after.split_once('\n').unwrap_or((after, ""));
            let title = line.trim().trim_end_matches('#').trim_end();
            if !title.is_empty() {
                return (
                    Some(title.to_string()),
                    tail.trim_start_matches('\n').to_string(),
                );
            }
        }
    }
    (None, text)
}

/// Markdown to the blocks of a box (never empty: a document with no text is one empty paragraph).
pub fn parse(md: &str) -> Vec<Node> {
    let text = md.strip_prefix('\u{feff}').unwrap_or(md);
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    // Tabs in leading space and after markers become spaces, except inside a fenced code block.
    let mut lines: Vec<String> = Vec::new();
    let mut open: Option<(char, usize)> = None;
    for raw in text.split('\n') {
        let e = expand_tabs(raw);
        match open {
            None => {
                open = fence(&e).map(|(c, n, _)| (c, n));
                lines.push(e);
            }
            Some((c, n)) => {
                let t = e.trim();
                if indent(&e) <= 3 && t.len() >= n && t.chars().all(|x| x == c) {
                    open = None;
                    lines.push(e);
                } else {
                    lines.push(raw.to_string());
                }
            }
        }
    }
    let mut blocks = blocks(&lines);
    if blocks.is_empty() {
        blocks.push(Node::el("paragraph", vec![]));
    }
    for b in &mut blocks {
        b.normalize();
    }
    blocks
}

/// The blocks as ProseMirror JSON (what a box's content is stored and exchanged as).
pub fn parse_to_json(md: &str) -> Vec<Value> {
    parse(md).iter().map(Node::to_json).collect()
}

fn expand_tabs(l: &str) -> String {
    let n = l.len() - l.trim_start_matches([' ', '\t']).len();
    let mut out = if l[..n].contains('\t') {
        let mut col = 0;
        for c in l[..n].chars() {
            col += if c == '\t' { 4 - col % 4 } else { 1 };
        }
        format!("{}{}", " ".repeat(col), &l[n..])
    } else {
        l.to_string()
    };
    // A tab right after a marker (`-`, `1.`, `#`, `>`) is a space.
    let ind = out.len() - out.trim_start_matches(' ').len();
    let t = &out[ind..];
    let mlen = match t.chars().next() {
        Some('-' | '*' | '+' | '>') => 1,
        Some('#') => t.chars().take_while(|c| *c == '#').count(),
        Some(c) if c.is_ascii_digit() => {
            let d = t.chars().take_while(char::is_ascii_digit).count();
            if matches!(t[d..].chars().next(), Some('.' | ')')) {
                d + 1
            } else {
                0
            }
        }
        _ => 0,
    };
    if mlen > 0 && t[mlen..].starts_with('\t') {
        out.replace_range(ind + mlen..ind + mlen + 1, " ");
    }
    out
}

fn indent(l: &str) -> usize {
    l.len() - l.trim_start_matches(' ').len()
}
fn blank(l: &str) -> bool {
    l.trim().is_empty()
}
fn strip_indent(l: &str, n: usize) -> String {
    l[indent(l).min(n)..].to_string()
}

// ───────────── block starts ─────────────

fn fence(l: &str) -> Option<(char, usize, String)> {
    if indent(l) > 3 {
        return None;
    }
    let t = l.trim_start();
    let c = t.chars().next().filter(|c| *c == '`' || *c == '~')?;
    let n = t.chars().take_while(|x| *x == c).count();
    let info = t[n..].trim();
    if n < 3 || (c == '`' && info.contains('`')) {
        return None;
    }
    Some((c, n, info.to_string()))
}

fn atx(l: &str) -> Option<(usize, String)> {
    if indent(l) > 3 {
        return None;
    }
    let t = l.trim_start();
    let n = t.chars().take_while(|c| *c == '#').count();
    if n == 0 || n > 6 {
        return None;
    }
    let rest = &t[n..];
    if !rest.is_empty() && !rest.starts_with(' ') {
        return None;
    }
    let rest = rest.trim();
    let stripped = rest.trim_end_matches('#');
    let text = if stripped.is_empty() {
        ""
    } else if stripped.ends_with(' ') || stripped.len() == rest.len() {
        stripped.trim_end()
    } else {
        rest
    };
    Some((n, text.to_string()))
}

fn hr(l: &str) -> bool {
    if indent(l) > 3 {
        return false;
    }
    let t: String = l.chars().filter(|c| *c != ' ').collect();
    let Some(c) = t.chars().next().filter(|c| matches!(c, '-' | '*' | '_')) else {
        return false;
    };
    t.len() >= 3 && t.chars().all(|x| x == c) && l.trim().chars().all(|x| x == c || x == ' ')
}

fn quote(l: &str) -> bool {
    indent(l) <= 3 && l.trim_start().starts_with('>')
}

#[derive(Clone, PartialEq)]
enum Kind {
    Bullet(char),
    Ordered(char),
}

struct Marker {
    kind: Kind,
    number: u64,
    /// Column where the item's content starts.
    content: usize,
    rest: String,
}

fn marker(l: &str) -> Option<Marker> {
    let ind = indent(l);
    if ind > 3 {
        return None;
    }
    let t = &l[ind..];
    let (kind, number, len) = match t.chars().next()? {
        c @ ('-' | '*' | '+') => (Kind::Bullet(c), 0, 1),
        c if c.is_ascii_digit() => {
            let d = t.chars().take_while(char::is_ascii_digit).count();
            let delim = t[d..].chars().next().filter(|x| *x == '.' || *x == ')')?;
            if d > 9 {
                return None;
            }
            (Kind::Ordered(delim), t[..d].parse().ok()?, d + 1)
        }
        _ => return None,
    };
    let after = &t[len..];
    if !after.is_empty() && !after.starts_with(' ') {
        return None;
    }
    let spaces = after.len() - after.trim_start_matches(' ').len();
    let rest = after.trim_start_matches(' ');
    let pad = if rest.is_empty() || spaces > 4 {
        1
    } else {
        spaces
    };
    Some(Marker {
        kind,
        number,
        content: ind + len + pad,
        rest: after[pad.min(after.len())..].to_string(),
    })
}

fn delimiter_row(l: &str) -> Option<Vec<Option<&'static str>>> {
    let t = l.trim();
    if !t.contains('-') || indent(l) > 3 {
        return None;
    }
    let cells = split_row(t);
    let mut out = Vec::new();
    for c in &cells {
        let c = c.trim();
        let core = c.trim_start_matches(':').trim_end_matches(':');
        if core.is_empty() || !core.chars().all(|x| x == '-') {
            return None;
        }
        out.push(match (c.starts_with(':'), c.ends_with(':')) {
            (true, true) => Some("center"),
            (true, false) => Some("left"),
            (false, true) => Some("right"),
            _ => None,
        });
    }
    (!out.is_empty()).then_some(out)
}

fn table_start(lines: &[String], i: usize) -> bool {
    lines[i].contains('|')
        && lines.get(i + 1).is_some_and(|n| {
            delimiter_row(n).is_some_and(|d| d.len() == split_row(&lines[i]).len())
        })
}

fn split_row(l: &str) -> Vec<String> {
    let t = l.trim();
    let t = t.strip_prefix('|').unwrap_or(t);
    let chars: Vec<char> = t.chars().collect();
    let mut cells = vec![String::new()];
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\\' && chars.get(i + 1) == Some(&'|') {
            cells.last_mut().unwrap().push('|');
            i += 2;
            continue;
        }
        if chars[i] == '|' {
            cells.push(String::new());
        } else {
            cells.last_mut().unwrap().push(chars[i]);
        }
        i += 1;
    }
    // A trailing `|` leaves an empty last cell.
    if cells.len() > 1 && cells.last().is_some_and(|c| c.trim().is_empty()) && t.ends_with('|') {
        cells.pop();
    }
    cells.into_iter().map(|c| c.trim().to_string()).collect()
}

/// Whether `lines[i]` starts something that ends a paragraph.
fn interrupts(lines: &[String], i: usize) -> bool {
    let l = &lines[i];
    blank(l)
        || fence(l).is_some()
        || atx(l).is_some()
        || hr(l)
        || quote(l)
        || marker(l).is_some_and(|m| {
            !m.rest.trim().is_empty() && (matches!(m.kind, Kind::Bullet(_)) || m.number == 1)
        })
        || table_start(lines, i)
}

// ───────────── blocks ─────────────

thread_local! {
    static DEPTH: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}
/// Containers and inline spans nest at most this deep; deeper text stays plain (a stack guard).
const MAX_DEPTH: usize = 32;

struct Deep;
impl Deep {
    fn enter() -> Option<Deep> {
        DEPTH.with(|d| {
            if d.get() >= MAX_DEPTH {
                None
            } else {
                d.set(d.get() + 1);
                Some(Deep)
            }
        })
    }
}
impl Drop for Deep {
    fn drop(&mut self) {
        DEPTH.with(|d| d.set(d.get() - 1));
    }
}

fn blocks(lines: &[String]) -> Vec<Node> {
    let Some(_guard) = Deep::enter() else {
        return text_blocks("paragraph", 0, &lines.join("\n"));
    };
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let l = &lines[i];
        if blank(l) {
            i += 1;
        } else if indent(l) >= 4 {
            let mut code = Vec::new();
            while i < lines.len() && (blank(&lines[i]) || indent(&lines[i]) >= 4) {
                code.push(strip_indent(&lines[i], 4));
                i += 1;
            }
            while code.last().is_some_and(|c| blank(c)) {
                code.pop();
            }
            out.push(code_block(None, &code.join("\n")));
        } else if let Some((c, n, info)) = fence(l) {
            let ind = indent(l);
            let mut code = Vec::new();
            i += 1;
            while i < lines.len() {
                let t = lines[i].trim();
                let closes = indent(&lines[i]) <= 3 && t.len() >= n && t.chars().all(|x| x == c);
                if closes {
                    i += 1;
                    break;
                }
                code.push(strip_indent(&lines[i], ind));
                i += 1;
            }
            let lang = info.split_whitespace().next().map(str::to_string);
            out.push(code_block(lang, &code.join("\n")));
        } else if let Some((level, text)) = atx(l) {
            out.extend(text_blocks("heading", level.min(3), &text));
            i += 1;
        } else if hr(l) {
            out.push(Node::el("horizontalRule", vec![]));
            i += 1;
        } else if quote(l) {
            let mut inner = Vec::new();
            while i < lines.len() {
                let l = &lines[i];
                if quote(l) {
                    let t = l.trim_start().strip_prefix('>').unwrap();
                    inner.push(t.strip_prefix(' ').unwrap_or(t).to_string());
                } else if !blank(l)
                    && !inner.last().is_none_or(|p: &String| blank(p))
                    && !interrupts(lines, i)
                {
                    inner.push(l.trim_start().to_string());
                } else {
                    break;
                }
                i += 1;
            }
            let mut kids = blocks(&inner);
            if kids.is_empty() {
                kids.push(Node::el("paragraph", vec![]));
            }
            out.push(Node::el("blockquote", kids));
        } else if marker(l).is_some() {
            i = list(lines, i, &mut out);
        } else if table_start(lines, i) {
            i = table(lines, i, &mut out);
        } else {
            i = paragraph(lines, i, &mut out);
        }
    }
    out
}

fn code_block(lang: Option<String>, text: &str) -> Node {
    let content = if text.is_empty() {
        vec![]
    } else {
        vec![Node::text(text, vec![])]
    };
    let mut a = Attrs::new();
    a.insert("language".into(), lang.map_or(Value::Null, Value::String));
    Node::new("codeBlock", a, content)
}

fn paragraph(lines: &[String], mut i: usize, out: &mut Vec<Node>) -> usize {
    let mut text: Vec<&str> = Vec::new();
    while i < lines.len() {
        if !text.is_empty() {
            let t = lines[i].trim();
            let setext = indent(&lines[i]) <= 3
                && !t.is_empty()
                && (t.chars().all(|c| c == '=') || t.chars().all(|c| c == '-'));
            if setext {
                let level = if t.starts_with('=') { 1 } else { 2 };
                out.extend(text_blocks("heading", level, &text.join("\n")));
                return i + 1;
            }
            if interrupts(lines, i) {
                break;
            }
        }
        text.push(lines[i].trim_start());
        i += 1;
    }
    out.extend(text_blocks("paragraph", 0, &text.join("\n")));
    i
}

fn list(lines: &[String], mut i: usize, out: &mut Vec<Node>) -> usize {
    let first = marker(&lines[i]).unwrap();
    let ordered = matches!(first.kind, Kind::Ordered(_));
    // (is a task, checked, the item's blocks)
    let mut items: Vec<(bool, bool, Vec<Node>)> = Vec::new();
    loop {
        let m = marker(&lines[i]).unwrap();
        let mut body = vec![m.rest.clone()];
        let mut j = i + 1;
        while j < lines.len() {
            let l = &lines[j];
            if blank(l) {
                let next = (j..lines.len()).find(|k| !blank(&lines[*k]));
                if next.is_some_and(|k| indent(&lines[k]) >= m.content) {
                    body.push(String::new());
                    j += 1;
                    continue;
                }
                break;
            } else if indent(l) >= m.content {
                body.push(strip_indent(l, m.content));
            } else if !body.last().is_none_or(|p| blank(p))
                && marker(l).is_none()
                && !hr(l)
                && !interrupts(lines, j)
            {
                body.push(l.trim_start().to_string());
            } else {
                break;
            }
            j += 1;
        }
        let (mut task, mut checked) = (false, false);
        if !ordered {
            let t = body[0].trim_end();
            for (p, c) in [("[ ]", false), ("[x]", true), ("[X]", true)] {
                if t == p || t.starts_with(&format!("{p} ")) {
                    (task, checked) = (true, c);
                    body[0] = t[3..].trim_start().to_string();
                    break;
                }
            }
        }
        let mut kids = blocks(&body);
        if kids.first().is_none_or(|k| !k.is("paragraph")) {
            kids.insert(0, Node::el("paragraph", vec![]));
        }
        items.push((task, checked, kids));
        // The next item of the same list (blank lines between make it loose, which we don't keep).
        let next = (j..lines.len()).find(|k| !blank(&lines[*k]));
        match next.and_then(|k| marker(&lines[k]).map(|n| (k, n))) {
            Some((k, n)) if n.kind == first.kind && !hr(&lines[k]) => i = k,
            _ => {
                i = j;
                break;
            }
        }
    }
    let mut run: Vec<Node> = Vec::new();
    let mut run_task = false;
    let flush = |run: &mut Vec<Node>, task: bool, out: &mut Vec<Node>, first_run: bool| {
        if run.is_empty() {
            return;
        }
        let kids = std::mem::take(run);
        let mut a = Attrs::new();
        let kind = if task {
            "taskList"
        } else if ordered {
            if first_run {
                a.insert("start".into(), json!(first.number));
            }
            if first.kind == Kind::Ordered(')') {
                a.insert("paren".into(), json!(true));
            }
            "orderedList"
        } else {
            "bulletList"
        };
        out.push(Node::new(kind, a, kids));
    };
    let mut first_run = true;
    for (task, checked, kids) in items {
        if !run.is_empty() && task != run_task {
            flush(&mut run, run_task, out, first_run);
            first_run = false;
        }
        run_task = task;
        run.push(if task {
            let mut a = Attrs::new();
            a.insert("checked".into(), json!(checked));
            Node::new("taskItem", a, kids)
        } else {
            Node::el("listItem", kids)
        });
    }
    flush(&mut run, run_task, out, first_run);
    i
}

fn table(lines: &[String], mut i: usize, out: &mut Vec<Node>) -> usize {
    let head = split_row(&lines[i]);
    let align = delimiter_row(&lines[i + 1]).unwrap();
    let cols = head.len();
    let mut rows = vec![head];
    i += 2;
    while i < lines.len() && !blank(&lines[i]) && !interrupts_row(lines, i) {
        rows.push(split_row(&lines[i]));
        i += 1;
    }
    let trs = rows
        .into_iter()
        .enumerate()
        .map(|(r, mut cells)| {
            cells.resize(cols, String::new());
            let tds = cells
                .iter()
                .enumerate()
                .map(|(c, text)| {
                    let mut a = Attrs::new();
                    a.insert("align".into(), align[c].map_or(Value::Null, |s| json!(s)));
                    let mut kids = text_blocks("paragraph", 0, text);
                    if kids.is_empty() {
                        kids.push(Node::el("paragraph", vec![]));
                    }
                    Node::new(if r == 0 { "tableHeader" } else { "tableCell" }, a, kids)
                })
                .collect();
            Node::el("tableRow", tds)
        })
        .collect();
    out.push(Node::el("table", trs));
    i
}

fn interrupts_row(lines: &[String], i: usize) -> bool {
    let l = &lines[i];
    fence(l).is_some() || atx(l).is_some() || quote(l) || hr(l) || marker(l).is_some()
}

// ───────────── inline ─────────────

/// A block of `kind` with the inline Markdown `text`, split around images (empty pieces dropped).
fn text_blocks(kind: &str, level: usize, text: &str) -> Vec<Node> {
    let inline = inlines(text.trim());
    let make = |run: Vec<Node>| {
        let mut a = Attrs::new();
        if kind == "heading" {
            a.insert("level".into(), json!(level));
        }
        Node::new(kind, a, run)
    };
    let mut out = Vec::new();
    let mut run: Vec<Node> = Vec::new();
    let keep = |run: &Vec<Node>| {
        run.iter()
            .any(|n| !n.is_text() || !n.text.trim().is_empty())
    };
    for n in inline {
        if n.is("image") {
            if keep(&run) {
                out.push(make(std::mem::take(&mut run)));
            }
            run.clear();
            out.push(n);
        } else {
            run.push(n);
        }
    }
    if keep(&run) || (out.is_empty() && kind == "paragraph") {
        out.push(make(run));
    }
    out
}

fn inlines(text: &str) -> Vec<Node> {
    let chars: Vec<char> = text.chars().collect();
    let mut out = Vec::new();
    inl(&chars, &[], &mut out);
    out
}

fn is_punct(c: char) -> bool {
    c.is_ascii_punctuation() || (!c.is_alphanumeric() && !c.is_whitespace() && !c.is_control())
}

fn push_text(out: &mut Vec<Node>, s: &mut String, marks: &[Mark]) {
    if !s.is_empty() {
        out.push(Node::text(&std::mem::take(s), marks.to_vec()));
    }
}

fn hard_break(out: &mut Vec<Node>, plain: &mut String, marks: &[Mark]) {
    let t = plain.trim_end_matches(' ').len();
    plain.truncate(t);
    push_text(out, plain, marks);
    out.push(Node::el("hardBreak", vec![]));
}

/// The end (exclusive) of a code span starting at `i` (a run of backticks), if it closes.
fn code_span(chars: &[char], i: usize) -> Option<(usize, usize, usize)> {
    let n = chars[i..].iter().take_while(|c| **c == '`').count();
    let mut j = i + n;
    while j < chars.len() {
        if chars[j] == '`' {
            let m = chars[j..].iter().take_while(|c| **c == '`').count();
            if m == n {
                return Some((i + n, j, j + n));
            }
            j += m;
        } else {
            j += 1;
        }
    }
    None
}

fn flanks(chars: &[char], a: usize, b: usize) -> (bool, bool) {
    let c = chars[a];
    let prev = if a == 0 { ' ' } else { chars[a - 1] };
    let next = chars.get(b).copied().unwrap_or(' ');
    let left = !next.is_whitespace() && (!is_punct(next) || prev.is_whitespace() || is_punct(prev));
    let right =
        !prev.is_whitespace() && (!is_punct(prev) || next.is_whitespace() || is_punct(next));
    if c == '_' {
        (
            left && (!right || is_punct(prev)),
            right && (!left || is_punct(next)),
        )
    } else {
        (left, right)
    }
}

/// Find the closer of an emphasis opener whose content starts at `from`: (start of closer, length used).
/// The closer's start, and whether the scan pushed an inner opener (only a scan that did not is
/// safe to remember as failed).
fn closer(chars: &[char], from: usize, c: char, k: usize) -> (Option<usize>, bool) {
    let mut stack: Vec<usize> = Vec::new();
    let mut pushed = false;
    let mut j = from;
    while j < chars.len() {
        match chars[j] {
            '\\' => j += 2,
            '`' => match code_span(chars, j) {
                Some((_, _, end)) => j = end,
                None => j += chars[j..].iter().take_while(|x| **x == '`').count(),
            },
            x if x == c => {
                let len = chars[j..].iter().take_while(|y| **y == c).count();
                let (open, close) = flanks(chars, j, j + len);
                let mut used = 0;
                if close {
                    let mut left = len;
                    while left > 0 && !stack.is_empty() {
                        let top = stack.last_mut().unwrap();
                        let take = left.min(*top);
                        *top -= take;
                        left -= take;
                        used += take;
                        if *top == 0 {
                            stack.pop();
                        }
                    }
                    if left >= k {
                        return (Some(j + used), pushed);
                    }
                    if left > 0 && open {
                        stack.push(left);
                        pushed = true;
                    }
                } else if open {
                    stack.push(len);
                    pushed = true;
                }
                j += len;
            }
            _ => j += 1,
        }
    }
    (None, pushed)
}

/// The matching `]` of the `[` at `i`.
fn bracket_end(chars: &[char], i: usize) -> Option<usize> {
    let mut depth = 0;
    let mut j = i;
    while j < chars.len() {
        match chars[j] {
            '\\' => j += 1,
            '`' => {
                if let Some((_, _, end)) = code_span(chars, j) {
                    j = end - 1;
                }
            }
            '[' => depth += 1,
            ']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(j);
                }
            }
            _ => {}
        }
        j += 1;
    }
    None
}

/// `(url "title")` at `i` (the `(`): (url, title, index after `)`).
fn destination(chars: &[char], i: usize) -> Option<(String, Option<String>, usize)> {
    let skip = |mut j: usize| {
        while chars.get(j).is_some_and(|c| c.is_whitespace()) {
            j += 1;
        }
        j
    };
    let mut j = skip(i + 1);
    let mut url = String::new();
    if chars.get(j) == Some(&'<') {
        j += 1;
        while *chars.get(j)? != '>' {
            url.push(chars[j]);
            j += 1;
        }
        j += 1;
    } else {
        let mut depth = 0;
        while let Some(&c) = chars.get(j) {
            if c.is_whitespace() {
                break;
            }
            if c == '\\' && chars.get(j + 1).is_some_and(|n| n.is_ascii_punctuation()) {
                url.push(chars[j + 1]);
                j += 2;
                continue;
            }
            if c == '(' {
                depth += 1;
            } else if c == ')' {
                if depth == 0 {
                    break;
                }
                depth -= 1;
            }
            url.push(c);
            j += 1;
        }
    }
    j = skip(j);
    let mut title = None;
    if let Some(&q) = chars.get(j).filter(|c| matches!(c, '"' | '\'' | '(')) {
        let close = if q == '(' { ')' } else { q };
        let mut t = String::new();
        j += 1;
        loop {
            let c = *chars.get(j)?;
            if c == '\\' && chars.get(j + 1).is_some_and(|n| n.is_ascii_punctuation()) {
                t.push(chars[j + 1]);
                j += 2;
                continue;
            }
            if c == close {
                break;
            }
            t.push(c);
            j += 1;
        }
        title = Some(t);
        j = skip(j + 1);
    }
    (chars.get(j) == Some(&')')).then_some((url, title, j + 1))
}

fn plain_label(chars: &[char]) -> String {
    let mut s = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '\\' && chars.get(i + 1).is_some_and(|c| c.is_ascii_punctuation()) {
            i += 1;
        }
        s.push(chars[i]);
        i += 1;
    }
    s
}

fn inl(chars: &[char], marks: &[Mark], out: &mut Vec<Node>) {
    let Some(_guard) = Deep::enter() else {
        out.push(Node::text(
            &chars.iter().collect::<String>(),
            marks.to_vec(),
        ));
        return;
    };
    // Delimiters (char, length) that found no closer: later ones of the same kind won't either.
    let mut no_closer: Vec<(char, usize)> = Vec::new();
    let mut spent = 0usize;
    // No `]` after a `[` that found none, and no `>` after a `<` that found none, means none later.
    let mut no_bracket = false;
    let mut no_gt = false;
    let in_link = marks.iter().any(|m| m.kind == "link");
    let mut plain = String::new();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        match c {
            '\\' => match chars.get(i + 1) {
                Some('\n') => {
                    hard_break(out, &mut plain, marks);
                    i += 2;
                }
                Some(n) if n.is_ascii_punctuation() => {
                    plain.push(*n);
                    i += 2;
                }
                _ => {
                    plain.push('\\');
                    i += 1;
                }
            },
            '\n' => {
                hard_break(out, &mut plain, marks);
                i += 1;
                while chars.get(i) == Some(&' ') {
                    i += 1;
                }
            }
            '`' => match code_span(chars, i) {
                Some((a, b, end)) => {
                    push_text(out, &mut plain, marks);
                    let mut s: String = chars[a..b].iter().collect::<String>().replace('\n', " ");
                    if s.len() > 1 && s.starts_with(' ') && s.ends_with(' ') && !s.trim().is_empty()
                    {
                        s = s[1..s.len() - 1].to_string();
                    }
                    if !s.is_empty() {
                        out.push(Node::text(&s, add_mark(marks, &Mark::simple("code"))));
                    }
                    i = end;
                }
                None => {
                    let n = chars[i..].iter().take_while(|x| **x == '`').count();
                    plain.extend(std::iter::repeat_n('`', n));
                    i += n;
                }
            },
            '!' | '[' => {
                let image = c == '!' && chars.get(i + 1) == Some(&'[');
                let open = if image { i + 1 } else { i };
                if c == '[' || image {
                    let close_at = if no_bracket {
                        None
                    } else {
                        bracket_end(chars, open)
                    };
                    no_bracket |= close_at.is_none();
                    if let Some(close) = close_at {
                        if chars.get(close + 1) == Some(&'(') {
                            if let Some((url, title, end)) = destination(chars, close + 1) {
                                let label = &chars[open + 1..close];
                                push_text(out, &mut plain, marks);
                                if image {
                                    let src = safe_image_url(Some(&url));
                                    if !src.is_empty() {
                                        let mut a = Attrs::new();
                                        a.insert("src".into(), json!(src));
                                        a.insert("alt".into(), json!(plain_label(label)));
                                        if let Some(t) = title.filter(|t| !t.is_empty()) {
                                            a.insert("title".into(), json!(t));
                                        }
                                        out.push(Node::new("image", a, vec![]));
                                    }
                                } else {
                                    let href = safe_link_url(Some(&url));
                                    if href.is_empty() || in_link {
                                        inl(label, marks, out);
                                    } else {
                                        let mut a = Attrs::new();
                                        a.insert("href".into(), json!(href));
                                        if let Some(t) = title.filter(|t| !t.is_empty()) {
                                            a.insert("title".into(), json!(t));
                                        }
                                        inl(label, &add_mark(marks, &Mark::new("link", a)), out);
                                    }
                                }
                                i = end;
                                continue;
                            }
                        }
                    }
                }
                plain.push(c);
                i += 1;
            }
            '<' => {
                let end = if no_gt {
                    None
                } else {
                    chars[i..].iter().position(|x| *x == '>').map(|p| i + p)
                };
                no_gt |= end.is_none();
                let inner: Option<String> = end.map(|e| chars[i + 1..e].iter().collect());
                let url = inner.as_deref().filter(|s| {
                    !s.is_empty()
                        && !s.contains(char::is_whitespace)
                        && !s.contains('<')
                        && (s.split_once(':').is_some_and(|(scheme, _)| {
                            scheme.len() > 1
                                && scheme
                                    .chars()
                                    .all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c))
                        }) || (s.contains('@') && !s.starts_with('@')))
                });
                match (url, end) {
                    (Some(u), Some(e)) if !in_link => {
                        let href = if u.contains(':') {
                            u.to_string()
                        } else {
                            format!("mailto:{u}")
                        };
                        let href = safe_link_url(Some(&href));
                        push_text(out, &mut plain, marks);
                        if href.is_empty() {
                            out.push(Node::text(u, marks.to_vec()));
                        } else {
                            let mut a = Attrs::new();
                            a.insert("href".into(), json!(href));
                            out.push(Node::text(u, add_mark(marks, &Mark::new("link", a))));
                        }
                        i = e + 1;
                    }
                    _ => {
                        plain.push('<');
                        i += 1;
                    }
                }
            }
            '*' | '_' | '~' => {
                let n = chars[i..].iter().take_while(|x| **x == c).count();
                let (open, _) = flanks(chars, i, i + n);
                let k = if c == '~' {
                    if n >= 2 {
                        2
                    } else {
                        0
                    }
                } else {
                    n.min(3)
                };
                if open && k > 0 {
                    let start = i + n;
                    // A scan costs the rest of the text; past a budget, stop looking (plain text).
                    let found = if no_closer.contains(&(c, k)) || spent > 64 * chars.len() + 4096 {
                        None
                    } else {
                        spent += chars.len() - start;
                        let (f, pushed) = closer(chars, start, c, k);
                        if f.is_none() && !pushed {
                            no_closer.push((c, k));
                        }
                        f
                    };
                    if let Some(cl) = found {
                        let lead = n - k;
                        plain.extend(std::iter::repeat_n(c, lead));
                        push_text(out, &mut plain, marks);
                        let mut m = marks.to_vec();
                        if c == '~' {
                            m = add_mark(&m, &Mark::simple("strike"));
                        } else {
                            if k >= 2 {
                                m = add_mark(&m, &Mark::simple("bold"));
                            }
                            if k != 2 {
                                m = add_mark(&m, &Mark::simple("italic"));
                            }
                        }
                        inl(&chars[start..cl], &m, out);
                        i = cl + k;
                        continue;
                    }
                }
                plain.extend(std::iter::repeat_n(c, n));
                i += n;
            }
            'h' if !in_link
                && (i == 0 || !chars[i - 1].is_alphanumeric())
                && (starts(chars, i, "http://") || starts(chars, i, "https://")) =>
            {
                let mut e = i;
                while e < chars.len() && !chars[e].is_whitespace() && chars[e] != '<' {
                    e += 1;
                }
                while e > i && "?!.,:*_~;\"'".contains(chars[e - 1]) {
                    e -= 1;
                }
                // An unmatched `)` at the end belongs to the sentence.
                while e > i && chars[e - 1] == ')' {
                    let opens = chars[i..e].iter().filter(|x| **x == '(').count();
                    let closes = chars[i..e].iter().filter(|x| **x == ')').count();
                    if closes > opens {
                        e -= 1;
                    } else {
                        break;
                    }
                }
                let url: String = chars[i..e].iter().collect();
                let href = safe_link_url(Some(&url));
                if href.is_empty() || e - i < 9 {
                    plain.push(c);
                    i += 1;
                } else {
                    push_text(out, &mut plain, marks);
                    let mut a = Attrs::new();
                    a.insert("href".into(), json!(href));
                    out.push(Node::text(&url, add_mark(marks, &Mark::new("link", a))));
                    i = e;
                }
            }
            _ => {
                plain.push(c);
                i += 1;
            }
        }
    }
    push_text(out, &mut plain, marks);
}

fn starts(chars: &[char], i: usize, p: &str) -> bool {
    p.chars()
        .enumerate()
        .all(|(k, c)| chars.get(i + k) == Some(&c))
}

impl crate::editor::Editor {
    /// Insert Markdown at the caret (over the selection) as blocks, as a paste of the same
    /// content would. In a code block the text goes in as it is. False when nothing could be put in.
    pub fn paste_markdown(&mut self, md: &str) -> bool {
        let in_code = self
            .sel
            .head()
            .is_some_and(|p| self.resolve(p).parent(&self.doc).is("codeBlock"));
        if in_code {
            return self.paste_text(md);
        }
        self.paste_blocks(parse(md))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(md: &str) -> Vec<String> {
        parse(md).iter().map(|n| n.kind.clone()).collect()
    }
    fn html(md: &str) -> String {
        crate::clipboard::html_of(&parse(md))
    }
    fn texts(n: &Node) -> String {
        n.text_content()
    }

    #[test]
    fn title_split_matches_the_web() {
        assert_eq!(
            split_title("# Trip plan\n\nPack bags"),
            (Some("Trip plan".into()), "Pack bags".into())
        );
        assert_eq!(
            split_title("\u{feff}# Notes ##\r\n- a\r\n"),
            (Some("Notes".into()), "- a\n".into())
        );
        assert_eq!(
            split_title("Just text\n# Later heading"),
            (None, "Just text\n# Later heading".into())
        );
        assert_eq!(split_title("## Sub only\nx").0, None);
        assert_eq!(
            split_title("# Only title"),
            (Some("Only title".into()), String::new())
        );
    }

    #[test]
    fn headings_levels_clamp_and_setext() {
        let b = parse("# One\n## Two\n###### Six\nSetext\n===\nTwo\n---");
        let levels: Vec<_> = b.iter().map(|n| n.attr("level").clone()).collect();
        assert_eq!(
            levels,
            vec![json!(1), json!(2), json!(3), json!(1), json!(2)]
        );
        assert_eq!(texts(&b[3]), "Setext");
    }

    #[test]
    fn inline_marks_and_links() {
        let b = parse("a **bold** *it* ***both*** ~~gone~~ `code` [x](https://a.b \"T\") <https://c.d> https://e.f/g.");
        let p = &b[0];
        let find = |t: &str| p.content.iter().find(|n| n.text == t).unwrap().clone();
        assert_eq!(find("bold").marks[0].kind, "bold");
        assert_eq!(find("it").marks[0].kind, "italic");
        let both: Vec<_> = find("both").marks.iter().map(|m| m.kind.clone()).collect();
        assert_eq!(both, vec!["bold", "italic"]);
        assert_eq!(find("gone").marks[0].kind, "strike");
        assert_eq!(find("code").marks[0].kind, "code");
        assert_eq!(find("x").marks[0].attrs["href"], json!("https://a.b"));
        assert_eq!(find("x").marks[0].attrs["title"], json!("T"));
        assert_eq!(
            find("https://c.d").marks[0].attrs["href"],
            json!("https://c.d")
        );
        let last = &p.content[p.content.len() - 2];
        assert_eq!(last.text, "https://e.f/g");
        assert!(texts(p).ends_with('.'));
    }

    #[test]
    fn nested_emphasis_and_intraword_underscore() {
        let b = parse("*a **b** c* snake_case_name");
        let p = &b[0];
        assert!(p
            .content
            .iter()
            .any(|n| n.text == "b" && n.marks.len() == 2));
        assert!(texts(p).ends_with("snake_case_name"));
        assert_eq!(texts(&parse("2 * 3 * 4")[0]), "2 * 3 * 4");
    }

    #[test]
    fn unsafe_links_and_images_are_dropped() {
        let b = parse("[x](javascript:alert(1)) and ![a](data:text/html,x) and ![r](pic.png)");
        assert_eq!(b.len(), 1);
        assert_eq!(texts(&b[0]), "x and  and ");
        assert!(b[0].content.iter().all(|n| n.marks.is_empty()));
    }

    #[test]
    fn images_become_blocks() {
        let b = parse("See ![cat](https://x.y/c.png \"Cat\") here");
        assert_eq!(
            kinds("See ![cat](https://x.y/c.png) here"),
            ["paragraph", "image", "paragraph"]
        );
        assert_eq!(b[1].attr("src"), &json!("https://x.y/c.png"));
        assert_eq!(b[1].attr("alt"), &json!("cat"));
        assert_eq!(b[1].attr("title"), &json!("Cat"));
        assert_eq!(kinds("![a](https://x.y/c.png)"), ["image"]);
        // inside a list item, which must still start with a paragraph
        let l = parse("- ![a](https://x.y/c.png)");
        assert_eq!(l[0].content[0].content[0].kind, "paragraph");
        assert_eq!(l[0].content[0].content[1].kind, "image");
    }

    #[test]
    fn lists_nest_and_number() {
        let b = parse("- a\n  - b\n  - c\n- d\n\n3. x\n4. y\n\n1) p\n2) q");
        assert_eq!(kinds("- a\n\n3. x"), ["bulletList", "orderedList"]);
        assert_eq!(b[0].content.len(), 2);
        assert_eq!(b[0].content[0].content[1].kind, "bulletList");
        assert_eq!(b[0].content[0].content[1].content.len(), 2);
        assert_eq!(b[1].attr("start"), &json!(3));
        assert_eq!(b[2].attr("paren"), &json!(true));
        assert_eq!(b[1].attr("paren"), &json!(false));
        // loose list stays one list
        assert_eq!(parse("- a\n\n- b").len(), 1);
        // a different bullet starts a new list
        assert_eq!(parse("- a\n* b").len(), 2);
    }

    #[test]
    fn task_lists() {
        let b = parse("- [ ] open\n- [x] done\n- plain\n  - [X] nested");
        assert_eq!(b.len(), 2);
        assert_eq!(b[0].kind, "taskList");
        assert_eq!(b[0].content[0].attr("checked"), &json!(false));
        assert_eq!(b[0].content[1].attr("checked"), &json!(true));
        assert_eq!(texts(&b[0].content[1]), "done");
        assert_eq!(b[1].kind, "bulletList");
        assert_eq!(b[1].content[0].content[1].kind, "taskList");
        assert_eq!(
            b[1].content[0].content[1].content[0].attr("checked"),
            &json!(true)
        );
    }

    #[test]
    fn code_fences_and_indented_code() {
        let b =
            parse("```rust extra\nfn a() {}\n\n  x\n```\n~~~\nplain\n~~~\n\n    indented\n    two");
        assert_eq!(b[0].kind, "codeBlock");
        assert_eq!(b[0].attr("language"), &json!("rust"));
        assert_eq!(texts(&b[0]), "fn a() {}\n\n  x");
        assert_eq!(b[1].attr("language"), &Value::Null);
        assert_eq!(texts(&b[2]), "indented\ntwo");
        // an unclosed fence runs to the end
        assert_eq!(texts(&parse("```\na\nb")[0]), "a\nb");
        // markdown inside is left alone
        assert_eq!(parse("```\n**a**\n```")[0].content[0].marks.len(), 0);
    }

    #[test]
    fn quotes_and_rules() {
        let b = parse("> a\n> - b\n> > c\nlazy\n\n---\n***\n* * *");
        assert_eq!(b[0].kind, "blockquote");
        assert_eq!(b[0].content[0].kind, "paragraph");
        assert_eq!(b[0].content[1].kind, "bulletList");
        assert_eq!(b.iter().filter(|n| n.kind == "horizontalRule").count(), 3);
    }

    #[test]
    fn tables() {
        let b = parse("| A | B |\n| :-- | --: |\n| 1 | a \\| b |\n| 2 |\n\nafter");
        assert_eq!(b[0].kind, "table");
        let rows = &b[0].content;
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].content[0].kind, "tableHeader");
        assert_eq!(rows[0].content[0].attr("align"), &json!("left"));
        assert_eq!(rows[0].content[1].attr("align"), &json!("right"));
        assert_eq!(rows[1].content[1].kind, "tableCell");
        assert_eq!(texts(&rows[1].content[1]), "a | b");
        assert_eq!(rows[2].content.len(), 2);
        assert_eq!(b[1].kind, "paragraph");
    }

    #[test]
    fn line_breaks_and_empty_input() {
        let p = &parse("one\ntwo  \nthree\\\nfour")[0];
        assert_eq!(
            p.content.iter().filter(|n| n.kind == "hardBreak").count(),
            3
        );
        assert_eq!(kinds(""), ["paragraph"]);
        assert_eq!(kinds("   \n\n"), ["paragraph"]);
        assert_eq!(kinds("a\n\nb"), ["paragraph", "paragraph"]);
        assert_eq!(texts(&parse("\\*not\\*")[0]), "*not*");
        assert_eq!(parse("a\r\nb\r\n\r\nc").len(), 2);
    }

    #[test]
    fn html_shapes() {
        assert!(html("- [x] a").contains("data-type=\"taskList\""));
        assert!(html("1. a").contains("<ol"));
    }
}

#[cfg(test)]
mod odd_input {
    use super::*;
    #[test]
    fn odd_input_does_not_panic() {
        for s in [
            "é**ü*",
            "[é](",
            "![",
            "[a](<",
            "`é",
            "> > > é",
            "- - - é",
            "1) 1) 1)",
            "|é|\n|-|",
            "| |\n|--|\n|é|é|é",
            "<é",
            "http://é",
            "**",
            "*",
            "_a_b_",
            "[[[[",
            "))))",
            "~~é",
            "\\",
            "- [",
            "- [x",
            "1.",
            "#",
            "# ",
            "---\n---",
            "\t\té",
            "😀 **😀** [😀](https://x.y/😀)",
            "- a\n\n\n    b",
            "```",
            "~~~~\n```\n~~~~",
        ] {
            let _ = parse(s);
            let _ = split_title(s);
        }
        let deep = "> ".repeat(300) + "x";
        let _ = parse(&deep);
        let deep = (0..200)
            .map(|i| format!("{}- x", "  ".repeat(i)))
            .collect::<Vec<_>>()
            .join("\n");
        let _ = parse(&deep);
    }
}

#[cfg(test)]
mod review_fixes {
    use super::*;
    fn kinds(md: &str) -> Vec<String> {
        parse(md).iter().map(|n| n.kind.clone()).collect()
    }
    #[test]
    fn hr_after_list_and_table_end_at_block_starts() {
        assert_eq!(kinds("- a\n- - -"), ["bulletList", "horizontalRule"]);
        assert_eq!(kinds("* a\n* * *"), ["bulletList", "horizontalRule"]);
        assert_eq!(
            kinds("| a |\n|---|\n| b |\n- x\n---\ntext"),
            ["table", "bulletList", "horizontalRule", "paragraph"]
        );
    }
    #[test]
    fn tabs_after_markers() {
        assert_eq!(kinds("-\tfoo"), ["bulletList"]);
        assert_eq!(kinds("1.\tfoo"), ["orderedList"]);
        assert_eq!(kinds("#\tfoo"), ["heading"]);
    }
    #[test]
    fn deep_nesting_and_long_emphasis_runs_are_safe() {
        let _ = parse(&("- ".repeat(5000) + "x"));
        let _ = parse(&("> ".repeat(5000) + "x"));
        let _ = parse(&"*".repeat(5000));
        let _ = parse(&("[".repeat(3000) + &"]".repeat(3000)));
        let t = std::time::Instant::now();
        let _ = parse(&"*a ".repeat(20000));
        assert!(t.elapsed().as_millis() < 500);
    }
    #[test]
    fn non_ascii_text_in_marks_links_tables() {
        let b = parse("# Ünï\n\n**é** [ü](https://a.b/é) \\€\n\n| é | ü |\n|---|---|\n| 😀 | x |");
        assert_eq!(b[0].text_content(), "Ünï");
        assert!(b[1].text_content().contains("\\€"));
        assert_eq!(b[2].kind, "table");
    }
}

#[cfg(test)]
mod final_review {
    use super::*;
    #[test]
    fn emphasis_after_an_unmatched_opener() {
        let b = parse("*a *b* c");
        assert!(b[0]
            .content
            .iter()
            .any(|n| n.text == "b" && !n.marks.is_empty()));
        let b = parse("**a **b** c");
        assert!(b[0]
            .content
            .iter()
            .any(|n| n.text == "b" && !n.marks.is_empty()));
    }
    #[test]
    fn tabs_inside_fences_stay() {
        let b = parse("```\n\tx\n```\n-\ty");
        assert_eq!(b[0].text_content(), "\tx");
        assert_eq!(b[1].kind, "bulletList");
    }
    #[test]
    fn unmatched_openers_are_linear_enough() {
        let t = std::time::Instant::now();
        for s in ["[".repeat(50000), "<".repeat(50000), "*a ".repeat(50000)] {
            let _ = parse(&s);
        }
        assert!(t.elapsed().as_millis() < 2000, "{:?}", t.elapsed());
    }
}
