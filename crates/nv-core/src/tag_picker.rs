//! The task tag picker's rules (docs/design/task-tag-picker.md; web: `src/components/Labels.tsx`).
//! Which tags the list shows for what was typed, whether "Create tag" is offered, and what Enter does.

use crate::TaskTag;

/// The longest tag name the picker takes.
pub const TAG_NAME_MAX: usize = 40;

/// What was typed, cleaned: leading `#` dropped, trimmed, cut to 40 characters.
#[uniffi::export]
pub fn tag_picker_query(typed: String) -> String {
    let t = typed.trim_start().trim_start_matches('#').trim();
    t.chars()
        .take(TAG_NAME_MAX)
        .collect::<String>()
        .trim()
        .to_string()
}

/// The workspace's tags that match the typed text (case-insensitive substring; empty: all), in order.
#[uniffi::export]
pub fn tag_picker_filter(typed: String, tags: Vec<TaskTag>) -> Vec<TaskTag> {
    let q = tag_picker_query(typed).to_lowercase();
    tags.into_iter()
        .filter(|t| q.is_empty() || t.name.to_lowercase().contains(&q))
        .collect()
}

/// The name to offer as `Create tag "<name>"`: the cleaned text when it is not empty and not the full
/// name of an existing tag (case-insensitive); otherwise nothing.
#[uniffi::export]
pub fn tag_picker_create_name(typed: String, tags: Vec<TaskTag>) -> Option<String> {
    let q = tag_picker_query(typed);
    if q.is_empty()
        || tags
            .iter()
            .any(|t| t.name.to_lowercase() == q.to_lowercase())
    {
        None
    } else {
        Some(q)
    }
}

/// What Enter in the search box does.
#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum TagEnter {
    /// Nothing typed (or nothing to do).
    Nothing,
    /// The typed text is exactly this tag's name: tick or untick it.
    Toggle { tag_id: String },
    /// Create a tag with this name in the task's workspace and assign it.
    Create { name: String },
}

#[uniffi::export]
pub fn tag_picker_enter(typed: String, tags: Vec<TaskTag>) -> TagEnter {
    let q = tag_picker_query(typed);
    if q.is_empty() {
        return TagEnter::Nothing;
    }
    match tags
        .iter()
        .find(|t| t.name.to_lowercase() == q.to_lowercase())
    {
        Some(t) => TagEnter::Toggle {
            tag_id: t.id.clone(),
        },
        None => TagEnter::Create { name: q },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tag(id: &str, name: &str) -> TaskTag {
        TaskTag {
            id: id.into(),
            name: name.into(),
            color: "#112233".into(),
        }
    }
    fn tags() -> Vec<TaskTag> {
        vec![tag("1", "Urgent"), tag("2", "Home"), tag("3", "Q4 plan")]
    }

    #[test]
    fn query_drops_hash_trims_and_caps() {
        assert_eq!(tag_picker_query("  #Home ".into()), "Home");
        assert_eq!(tag_picker_query("##x".into()), "x");
        assert_eq!(tag_picker_query("a".repeat(60)).chars().count(), 40);
    }

    #[test]
    fn filter_is_case_insensitive_substring() {
        let names = |q: &str| {
            tag_picker_filter(q.into(), tags())
                .into_iter()
                .map(|t| t.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(names(""), ["1", "2", "3"]);
        assert_eq!(names("#UR"), ["1"]);
        assert_eq!(names("q4"), ["3"]);
        assert!(names("zzz").is_empty());
    }

    #[test]
    fn create_offered_only_for_a_new_name() {
        assert_eq!(
            tag_picker_create_name("Garden".into(), tags()),
            Some("Garden".into())
        );
        assert_eq!(
            tag_picker_create_name("#Garden ".into(), tags()),
            Some("Garden".into())
        );
        assert_eq!(tag_picker_create_name("home".into(), tags()), None);
        assert_eq!(tag_picker_create_name("  ".into(), tags()), None);
        // A partial match still offers create (it is not the full name).
        assert_eq!(
            tag_picker_create_name("Hom".into(), tags()),
            Some("Hom".into())
        );
    }

    #[test]
    fn enter_toggles_exact_creates_new_else_nothing() {
        assert_eq!(
            tag_picker_enter("HOME".into(), tags()),
            TagEnter::Toggle { tag_id: "2".into() }
        );
        assert_eq!(
            tag_picker_enter("Hom".into(), tags()),
            TagEnter::Create { name: "Hom".into() }
        );
        assert_eq!(tag_picker_enter("".into(), tags()), TagEnter::Nothing);
        assert_eq!(tag_picker_enter("#".into(), tags()), TagEnter::Nothing);
    }
}
