//! Task tags on a task line on a page (docs/design/task-tags-on-pages.md; web: `src/lib/taskTagChips.ts`).
//! Which pills the line shows: the first three of the task's tags, then "+N"; the tooltip lists every name.

use crate::TaskTag;

/// At most this many tag pills on a task line; more become one "+N" pill.
pub const LINE_TAGS_MAX: usize = 3;

/// One pill on a task line: the tag's name and its `#rrggbb` colour.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct LineTagChip {
    pub id: String,
    pub name: String,
    pub color: String,
}

/// What a task line shows for its tags. Nothing to show: `shown` is empty (draw nothing, no gap).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct LineTags {
    pub shown: Vec<LineTagChip>,
    /// How many tags are not shown (the "+N" pill; 0: no such pill).
    pub more: u32,
    /// Every tag name, comma separated: the tooltip of the "+N" pill and of the whole group.
    pub title: String,
}

/// Tag ids -> known tags in the task's order (an id with no tag, e.g. just deleted, is skipped and not
/// counted), split into up to three pills and a "+N" rest.
#[uniffi::export]
pub fn task_line_tags(tag_ids: Vec<String>, tags: Vec<TaskTag>) -> LineTags {
    let own: Vec<&TaskTag> = tag_ids
        .iter()
        .filter_map(|id| tags.iter().find(|t| &t.id == id))
        .collect();
    LineTags {
        shown: own
            .iter()
            .take(LINE_TAGS_MAX)
            .map(|t| LineTagChip {
                id: t.id.clone(),
                name: t.name.clone(),
                color: t.color.clone(),
            })
            .collect(),
        more: own.len().saturating_sub(LINE_TAGS_MAX) as u32,
        title: own
            .iter()
            .map(|t| t.name.as_str())
            .collect::<Vec<_>>()
            .join(", "),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag(id: &str) -> TaskTag {
        TaskTag {
            id: id.into(),
            name: id.to_uppercase(),
            color: "#888888".into(),
        }
    }
    fn tags() -> Vec<TaskTag> {
        ["a", "b", "c", "d", "e"].into_iter().map(tag).collect()
    }
    fn ids(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn up_to_three_show_without_a_rest() {
        let r = task_line_tags(ids(&["a", "b", "c"]), tags());
        assert_eq!(
            r.shown.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            ["a", "b", "c"]
        );
        assert_eq!(r.more, 0);
    }

    #[test]
    fn more_than_three_gives_the_first_three_and_a_count_with_every_name() {
        let r = task_line_tags(ids(&["a", "b", "c", "d", "e"]), tags());
        assert_eq!(r.shown.len(), 3);
        assert_eq!(r.more, 2);
        assert_eq!(r.title, "A, B, C, D, E");
    }

    #[test]
    fn the_task_order_wins_over_the_list_order() {
        let r = task_line_tags(ids(&["c", "a"]), tags());
        assert_eq!(r.shown[0].id, "c");
        assert_eq!(r.shown[1].id, "a");
    }

    #[test]
    fn unknown_ids_are_skipped_and_not_counted() {
        assert_eq!(task_line_tags(ids(&["x", "a"]), tags()).shown.len(), 1);
        let r = task_line_tags(ids(&["x", "a", "b", "c", "y"]), tags());
        assert_eq!((r.shown.len(), r.more), (3, 0));
        let none = task_line_tags(ids(&["x"]), tags());
        assert!(none.shown.is_empty());
        assert_eq!(none.more, 0);
        assert_eq!(none.title, "");
        assert!(task_line_tags(vec![], tags()).shown.is_empty());
    }
}
