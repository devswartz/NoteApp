//! Keys to commands (EDITOR.md 4), in today's order of precedence. Chords are written as in the
//! editor suite: `Mod+b`, `Shift+Tab`, `Mod+Alt+2`, `Alt+Shift+ArrowUp` (`Mod` is Ctrl, or Cmd on Apple).

use crate::editor::Editor;
use crate::schema::Attrs;

/// A chord, normalised: modifiers sorted, the key last.
pub fn normalize(chord: &str) -> String {
    let parts: Vec<&str> = chord.split('+').collect();
    let (mods, key) = parts.split_at(parts.len() - 1);
    let mut mods: Vec<String> = mods
        .iter()
        .map(|m| match m.to_ascii_lowercase().as_str() {
            "ctrl" | "cmd" | "meta" | "mod" | "controlormeta" => "Mod".to_string(),
            "alt" | "option" => "Alt".to_string(),
            "shift" => "Shift".to_string(),
            other => other.to_string(),
        })
        .collect();
    mods.sort();
    let key = key[0];
    let key = if key.chars().count() == 1 {
        key.to_ascii_lowercase()
    } else {
        key.to_string()
    };
    mods.push(key);
    mods.join("+")
}

impl Editor {
    /// Handle a key chord. Returns whether it did anything (unhandled keys are the view's: Tab to the next box).
    pub fn key(&mut self, chord: &str) -> bool {
        let chord = normalize(chord);
        if matches!(self.focus, crate::editor::Focus::TaskTitle(_)) {
            let done = self.title_key(&chord);
            self.finish();
            return done;
        }
        // An open slash menu takes Enter and Tab (its highlighted item, the first unless moved),
        // ArrowUp and ArrowDown (the highlight) and Escape.
        if let Some(s) = self.suggestion() {
            if s.trigger == crate::suggest::Trigger::Slash && self.slash_highlight().is_some() {
                match chord.as_str() {
                    "Enter" | "Tab" => {
                        let done = self.pick_highlighted_slash();
                        self.finish();
                        return done;
                    }
                    "ArrowDown" => return self.move_slash_highlight(1),
                    "ArrowUp" => return self.move_slash_highlight(-1),
                    _ => {}
                }
            }
            if chord == "Escape" {
                return self.dismiss_suggestion();
            }
            // Any open menu (/, [[, @): Tab never indents and Shift+Tab never outdents. The apps
            // pick their own menus' rows on Tab as on Enter before the key gets here.
            if chord == "Tab" || chord == "Shift+Tab" {
                return true;
            }
        }
        // Escape drops the picks and turns the selection into a caret (linePicks.clear(pageId, true)).
        if chord == "Escape" && !self.picks().is_empty() {
            self.pick_clear(true);
            return true;
        }
        let handled = match chord.as_str() {
            "Enter" => self.enter(),
            "Shift+Enter" => self.hard_break(),
            "Backspace" => match self.caret_at_task_start() {
                // At a nested task line's start: one level out, never deleting it.
                Some(p) if self.task_line_nested(p) => self.nest_task_line(p, false),
                _ => self.backspace(),
            },
            "Delete" => self.delete_forward(),
            "Tab" => self.tab(),
            "Shift+Tab" => self.shift_tab(),
            "Mod+b" => self.toggle_mark("bold"),
            "Mod+i" => self.toggle_mark("italic"),
            "Mod+u" => self.toggle_mark("underline"),
            "Mod+Shift+s" => self.toggle_mark("strike"),
            "Mod+Shift+h" => self.toggle_mark("highlight"),
            "Mod+e" => self.toggle_mark("code"),
            "Alt+Mod+0" => self.set_block_type("paragraph", Attrs::new()),
            "Alt+Mod+1" => self.toggle_heading(1),
            "Alt+Mod+2" => self.toggle_heading(2),
            "Alt+Mod+3" => self.toggle_heading(3),
            "Mod+." => self.toggle_list("bulletList"),
            "Mod+Shift+8" => self.toggle_list("bulletList"),
            "Mod+Shift+7" => self.toggle_list("orderedList"),
            "Mod+Shift+9" => self.toggle_list("taskList"),
            "Mod+Shift+b" => self.toggle_wrap("blockquote"),
            "Alt+Mod+c" => self.toggle_code_block(),
            "Alt+Shift+ArrowUp" => self.move_block(true),
            "Alt+Shift+ArrowDown" => self.move_block(false),
            "Mod+a" => self.select_all(),
            "Mod+z" => return self.undo(),
            "Mod+y" | "Mod+Shift+z" => return self.redo(),
            "Mod+Enter" | "Mod+1" => self.convert_to_task(),
            _ => false,
        };
        self.finish();
        handled
    }

    /// Tab: list nesting (in a list it's always the list's, even with nothing to nest under).
    pub fn tab(&mut self) -> bool {
        if self.go_to_cell(true) {
            return true;
        }
        if let Some(p) = self.caret_at_task_start() {
            // The caret at a task line's start: the line goes one level in (or stays put).
            self.nest_task_line(p, true);
            return true;
        }
        if self.nest_selected_task(true) || self.indent_into_task() {
            return true;
        }
        if self.list_item_depth().is_some() {
            self.indent();
            return true;
        }
        self.rejoin_list_above()
    }

    /// The list a plain paragraph could rejoin with Tab: the paragraph at the caret, when the block
    /// shown just before it is a list (what is left after Shift+Tab or Enter took the line out of
    /// it; hidden tasks between the two are not on screen, so they don't keep the line out).
    /// The path of that list's parent, the paragraph's index, the list's index and its item kind.
    fn list_above(&self) -> Option<(Vec<usize>, usize, usize, &'static str)> {
        let (from, _) = self.range();
        let r = self.resolve(from);
        if !r.parent(&self.doc).is("paragraph") {
            return None;
        }
        let d = r.depth();
        if d < 1 || self.cell_at().is_some() {
            return None;
        }
        let parent = r.path_to(d - 1);
        let i = r.index_at(d - 1);
        let at = self.shown_sibling(&parent, i, true)?;
        let prev = self.doc.at(&parent).content.get(at)?;
        let item = match prev.kind.as_str() {
            "bulletList" | "orderedList" => "listItem",
            "taskList" => "taskItem",
            _ => return None,
        };
        Some((parent, i, at, item))
    }

    /// Whether Tab would pull the line back into the list above it (`rejoin_list_above`).
    pub fn can_rejoin_list_above(&self) -> bool {
        self.list_above().is_some()
    }

    /// Tab on a paragraph that sits just after a list (it left the list by Shift+Tab, or Enter on
    /// an empty item): it becomes the list's last top-level item again; Tab again nests it.
    fn rejoin_list_above(&mut self) -> bool {
        let Some((parent, i, at, item)) = self.list_above() else {
            return false;
        };
        let kids = &mut self.doc.at_mut(&parent).content;
        // The line also moves up past the hidden tasks between it and the list.
        let passed: usize = kids[at + 1..i].iter().map(|n| n.node_size()).sum();
        let para = kids.remove(i);
        kids[at]
            .content
            .push(crate::node::Node::el(item, vec![para]));
        // The item's opening takes the place of the list's closing, so the text only moves by those.
        self.sel = crate::editor::shift_sel(&self.sel, -(passed as isize));
        true
    }

    pub fn shift_tab(&mut self) -> bool {
        if self.go_to_cell(false) {
            return true;
        }
        if let Some(p) = self.caret_at_task_start() {
            self.nest_task_line(p, false);
            return true;
        }
        if self.nest_selected_task(false) {
            return true;
        }
        if self.list_item_depth().is_none() && self.lift_out_of_task() {
            return true;
        }
        if self.list_item_depth().is_some() {
            self.outdent();
            return true;
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notation::{parse, serialize};
    use crate::selection::Selection;

    fn show(ed: &Editor) -> String {
        serialize(&ed.doc, None, &|_, v| v.clone())
            .replace('\n', "")
            .trim_end_matches("<paragraph></paragraph>")
            .to_string()
    }

    fn editor(src: &str, caret_in: &str) -> Editor {
        let (doc, _) = parse(src).unwrap();
        let mut pos = None;
        doc.descendants(&mut |n, p| {
            if pos.is_none() && n.is_text() && n.text.contains(caret_in) {
                pos = Some(p + n.text.find(caret_in).unwrap());
            }
            true
        });
        Editor::new(doc, Selection::caret(pos.unwrap()))
    }

    #[test]
    fn tab_pulls_a_line_that_left_its_list_back_in() {
        let mut ed = editor(
            "<bulletList><listItem><paragraph>one</paragraph></listItem></bulletList><paragraph>two</paragraph>",
            "two",
        );
        assert!(ed.can_indent_at(ed.sel.head().unwrap()));
        assert!(ed.key("Tab"));
        assert_eq!(
            show(&ed),
            "<bulletList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>two</paragraph></listItem></bulletList>"
        );
        // The caret came along, where it was in the text: Tab again nests it, Shift+Tab undoes that.
        ed.insert_text("x");
        assert!(
            show(&ed).contains("<paragraph>xtwo</paragraph>"),
            "{}",
            show(&ed)
        );
        assert!(ed.key("Tab"));
        assert!(
            show(&ed).contains("<paragraph>one</paragraph><bulletList><listItem><paragraph>xtwo")
        );
        assert!(ed.key("Shift+Tab"));
        assert!(!show(&ed).contains("<bulletList><listItem><paragraph>xtwo"));
    }

    #[test]
    fn tab_pulls_a_line_back_into_its_list_past_hidden_tasks() {
        // On screen the line sits right under the list: the hidden tasks between don't keep it out.
        let mut ed = editor(
            "<bulletList><listItem><paragraph>one</paragraph></listItem></bulletList><taskRef taskId=\"h\"><paragraph>n</paragraph></taskRef><taskRef taskId=\"i\"/><paragraph>two</paragraph>",
            "two",
        );
        ed.hidden_tasks = vec!["h".into(), "i".into()];
        assert!(ed.can_indent_at(ed.sel.head().unwrap()));
        assert!(ed.key("Tab"));
        assert_eq!(
            show(&ed),
            "<bulletList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>two</paragraph></listItem></bulletList><taskRef taskId=\"h\"><paragraph>n</paragraph></taskRef><taskRef taskId=\"i\"></taskRef>"
        );
        // The caret came along, at the start of "two".
        ed.insert_text("x");
        assert!(
            show(&ed).contains("<paragraph>xtwo</paragraph>"),
            "{}",
            show(&ed)
        );
        // A shown task between does keep it out (Tab then goes into that task, not the list).
        let mut ed = editor(
            "<bulletList><listItem><paragraph>one</paragraph></listItem></bulletList><taskRef taskId=\"h\"/><paragraph>two</paragraph>",
            "two",
        );
        ed.key("Tab");
        assert_eq!(show(&ed).matches("<listItem>").count(), 1);
    }

    #[test]
    fn shift_tab_then_tab_round_trips_a_top_level_item() {
        let src = "<orderedList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>two</paragraph></listItem></orderedList>";
        let mut ed = editor(src, "two");
        assert!(ed.key("Shift+Tab"));
        assert!(ed.can_indent_at(ed.sel.head().unwrap()));
        assert!(ed.key("Tab"));
        assert_eq!(show(&ed).matches("<listItem>").count(), 2);
    }

    #[test]
    fn tab_leaves_other_lines_alone() {
        // Not after a list: a heading, a plain paragraph, a blank line between.
        for src in [
            "<paragraph>one</paragraph><paragraph>two</paragraph>",
            "<bulletList><listItem><paragraph>one</paragraph></listItem></bulletList><heading level=\"1\">two</heading>",
            "<bulletList><listItem><paragraph>one</paragraph></listItem></bulletList><paragraph></paragraph><paragraph>two</paragraph>",
        ] {
            let mut ed = editor(src, "two");
            assert!(!ed.can_indent_at(ed.sel.head().unwrap()), "{src}");
            assert!(!ed.key("Tab"), "{src}");
        }
    }

    #[test]
    fn with_a_menu_open_tab_picks_and_never_nests_and_shift_tab_does_nothing() {
        let src = "<bulletList><listItem><paragraph>one</paragraph></listItem><listItem><paragraph>two</paragraph></listItem></bulletList>";
        for trigger in ["/", "[[", "@"] {
            let mut ed = editor(src, "two");
            if let Some(h) = ed.sel.head() {
                ed.sel = Selection::caret(h + 3);
            }
            ed.insert_text(" ");
            ed.insert_text(trigger);
            ed.finish();
            assert!(ed.suggestion().is_some(), "{trigger} opens a menu");
            let before = show(&ed);
            assert!(ed.key("Shift+Tab"), "{trigger}");
            assert_eq!(show(&ed), before, "{trigger}: Shift+Tab does nothing");
            assert!(ed.key("Tab"), "{trigger}");
            assert!(
                !show(&ed).contains("</paragraph><bulletList>"),
                "{trigger}: Tab never nests"
            );
        }
    }
}
