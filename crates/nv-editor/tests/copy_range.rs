//! Copy takes exactly the selected range, in every form it writes: the plain text, the HTML (what
//! a box and other apps paste) and the editor JSON (a task clipboard's fragment). Regression: a few
//! selected words put their whole paragraph on the clipboard as HTML (and as text in task notes),
//! so pasting gave the whole paragraph.

use nv_editor::clipboard::Clipboard;
use nv_editor::notation::parse;
use nv_editor::{Editor, Selection};

fn ed(doc: &str) -> Editor {
    let (d, sel) = parse(doc).unwrap();
    Editor::new(d, sel.unwrap_or(Selection::caret(1)))
}

fn all_text(e: &Editor) -> String {
    e.text_between(0, e.doc.content_size())
}

/// Every text in the editor JSON, joined.
fn json_text(v: &serde_json::Value) -> String {
    let mut out = String::new();
    fn walk(v: &serde_json::Value, out: &mut String) {
        if let Some(t) = v.get("text").and_then(|t| t.as_str()) {
            out.push_str(t);
        }
        if let Some(a) = v.get("content").and_then(|c| c.as_array()) {
            a.iter().for_each(|c| walk(c, out));
        }
        if let Some(a) = v.as_array() {
            a.iter().for_each(|c| walk(c, out));
        }
    }
    walk(v, &mut out);
    out
}

/// Paste `c` at the caret of `<paragraph>x|y</paragraph>` and give the text.
fn pasted(c: &Clipboard) -> String {
    let mut t = ed("<paragraph>x|y</paragraph>");
    assert!(t.paste(c));
    all_text(&t)
}

fn pasted_html_only(c: &Clipboard) -> String {
    pasted(&Clipboard {
        html: c.html.clone(),
        text: String::new(),
    })
}

fn pasted_text_only(c: &Clipboard) -> String {
    pasted(&Clipboard {
        html: String::new(),
        text: c.text.clone(),
    })
}

#[test]
fn part_of_one_paragraph() {
    let e = ed("<paragraph>Hello [wor]ld and more</paragraph><paragraph>next</paragraph>");
    let c = e.copy();
    assert_eq!(c.text, "wor");
    assert_eq!(c.html, "<p>wor</p>");
    assert_eq!(json_text(&e.selection_json()), "wor");
    assert_eq!(pasted(&c), "xwory");
    assert_eq!(pasted_html_only(&c), "xwory");
    assert_eq!(pasted_text_only(&c), "xwory");
}

#[test]
fn partial_first_and_last_paragraphs() {
    let e =
        ed("<paragraph>ab[cd</paragraph><paragraph>mid</paragraph><paragraph>ef]gh</paragraph>");
    let c = e.copy();
    assert_eq!(c.text, "cd\n\nmid\n\nef");
    assert_eq!(c.html, "<p>cd</p><p>mid</p><p>ef</p>");
    assert_eq!(json_text(&e.selection_json()), "cdmidef");
    let p = pasted_html_only(&c);
    assert!(!p.contains("ab") && !p.contains("gh"), "{p:?}");
    assert!(p.contains("cd") && p.contains("ef"), "{p:?}");
}

#[test]
fn formatting_is_kept_only_for_the_range() {
    let e = ed("<paragraph>a<bold>b[cd</bold>e]f</paragraph>");
    let c = e.copy();
    assert_eq!(c.text, "cde");
    assert_eq!(c.html, "<p><strong>cd</strong>e</p>");
    assert_eq!(pasted_html_only(&c), "xcdey");
}

#[test]
fn part_of_a_list_item() {
    let e = ed(
        "<bulletList><listItem><paragraph>one [tw]o</paragraph></listItem><listItem><paragraph>three</paragraph></listItem></bulletList>",
    );
    let c = e.copy();
    assert_eq!(c.text, "tw");
    assert_eq!(c.html, "<p>tw</p>");
    assert_eq!(json_text(&e.selection_json()), "tw");
    assert_eq!(pasted_html_only(&c), "xtwy");
}

#[test]
fn across_list_items_keeps_the_list_cut_at_both_ends() {
    let e = ed(
        "<bulletList><listItem><paragraph>o[ne</paragraph></listItem><listItem><paragraph>th]ree</paragraph></listItem></bulletList><paragraph>after</paragraph>",
    );
    let c = e.copy();
    assert_eq!(c.text, "ne\n\nth");
    assert_eq!(c.html, "<ul><li><p>ne</p></li><li><p>th</p></li></ul>");
    assert_eq!(json_text(&e.selection_json()), "neth");
}

#[test]
fn part_of_a_line_in_task_notes() {
    let e = ed(
        "<taskRef taskId=\"t1\"><paragraph>first note</paragraph><paragraph>second [no]te</paragraph></taskRef><paragraph>after</paragraph>",
    );
    assert!(e.selected_task_ids().is_empty());
    let c = e.copy();
    assert_eq!(c.text, "no");
    assert_eq!(c.html, "<p>no</p>");
    assert_eq!(json_text(&e.selection_json()), "no");
    assert_eq!(pasted(&c), "xnoy");
}

#[test]
fn across_lines_in_task_notes() {
    let e = ed(
        "<taskRef taskId=\"t1\"><paragraph>first [note</paragraph><paragraph>sec]ond</paragraph></taskRef><paragraph>after</paragraph>",
    );
    let c = e.copy();
    assert_eq!(c.text, "  note\n  sec");
    assert!(c.html.contains("<p>note</p><p>sec</p>"), "{}", c.html);
    assert!(!c.html.contains("first") && !c.html.contains("second") && !c.html.contains("after"));
    assert_eq!(json_text(&e.selection_json()), "notesec");
}

#[test]
fn across_list_lines_in_task_notes() {
    let e = ed(
        "<taskRef taskId=\"t1\"><bulletList><listItem><paragraph>al[pha</paragraph></listItem><listItem><paragraph>be]ta</paragraph></listItem></bulletList></taskRef><paragraph>after</paragraph>",
    );
    let c = e.copy();
    assert_eq!(c.text, "  pha\n  be");
    assert!(
        c.html.contains("<li><p>pha</p></li><li><p>be</p></li>"),
        "{}",
        c.html
    );
    assert!(!c.html.contains("alpha") && !c.html.contains("beta"));
}

#[test]
fn a_whole_heading_stays_a_heading_a_part_is_text() {
    let e = ed("<heading level=1>[Title]</heading><paragraph>x</paragraph>");
    assert_eq!(e.copy().html, "<h1>Title</h1>");
    let e = ed("<heading level=1>Ti[tl]e</heading><paragraph>x</paragraph>");
    let c = e.copy();
    assert_eq!(c.html, "<p>tl</p>");
    assert_eq!(c.text, "tl");
}

#[test]
fn cut_takes_only_the_range() {
    let mut e = ed("<paragraph>Hello [wor]ld</paragraph>");
    let c = e.cut();
    assert_eq!(c.text, "wor");
    assert_eq!(c.html, "<p>wor</p>");
    assert_eq!(all_text(&e), "Hello ld");
}
