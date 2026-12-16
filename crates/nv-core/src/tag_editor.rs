//! The tag editor in Settings → Workspaces → Tags (docs/design/tag-editor.md; web:
//! `src/lib/tagEditor.ts`, `src/components/TagsSettings.tsx`). The rules the apps share: what a
//! name becomes, why it can't be a tag's name, and how many tasks carry each tag.

use crate::{Core, CoreError, TaskTag};

use crate::tag_picker::TAG_NAME_MAX;

/// Why a typed name can't be saved as a tag's name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum TagNameProblem {
    Empty,
    /// More than 40 characters.
    TooLong,
    /// Another tag has this name (any case).
    Duplicate,
}

/// The name as the server stores it: leading `#` dropped, trimmed.
#[uniffi::export]
pub fn tag_editor_clean_name(raw: String) -> String {
    raw.trim().trim_start_matches('#').trim().to_string()
}

/// Why `raw` can't be a tag's name, or nothing. `except_id`: the tag being renamed (its own name
/// is fine). Case-insensitive, like the server.
#[uniffi::export]
pub fn tag_editor_name_problem(
    raw: String,
    tags: Vec<TaskTag>,
    except_id: Option<String>,
) -> Option<TagNameProblem> {
    let name = tag_editor_clean_name(raw);
    if name.is_empty() {
        return Some(TagNameProblem::Empty);
    }
    if name.chars().count() > TAG_NAME_MAX {
        return Some(TagNameProblem::TooLong);
    }
    let key = name.to_lowercase();
    let dup = tags
        .iter()
        .any(|t| Some(&t.id) != except_id.as_ref() && t.name.to_lowercase() == key);
    dup.then_some(TagNameProblem::Duplicate)
}

/// How many live tasks carry one tag (`GET /workspaces/:id/tags` → `taskCount`).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct TagUsage {
    pub tag_id: String,
    /// None: the server didn't say (an older one).
    pub task_count: Option<u32>,
}

#[uniffi::export]
impl Core {
    /// The workspace's tags with their task counts, fresh from the server (the delete confirm
    /// asks again so the number is current). Needs the network.
    pub fn tag_usage(&self, workspace_id: String) -> Result<Vec<TagUsage>, CoreError> {
        Ok(self
            .api
            .tags(&workspace_id)?
            .into_iter()
            .map(|t| TagUsage {
                tag_id: t.id,
                task_count: t.task_count,
            })
            .collect())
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
        vec![tag("1", "Urgent"), tag("2", "Home")]
    }

    #[test]
    fn clean_drops_hash_and_space() {
        assert_eq!(tag_editor_clean_name("  ##Home ".into()), "Home");
    }

    #[test]
    fn problems() {
        let p = |s: &str, e: Option<&str>| {
            tag_editor_name_problem(s.into(), tags(), e.map(String::from))
        };
        assert_eq!(p("  # ", None), Some(TagNameProblem::Empty));
        assert_eq!(p(&"a".repeat(41), None), Some(TagNameProblem::TooLong));
        assert_eq!(p(&"a".repeat(40), None), None);
        assert_eq!(p("#urgent", None), Some(TagNameProblem::Duplicate));
        assert_eq!(p("URGENT", Some("1")), None);
        assert_eq!(p("home", Some("1")), Some(TagNameProblem::Duplicate));
    }
}
