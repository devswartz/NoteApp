//! Catch-up for missed mention pushes (docs/design/mention-push.md on main): when an app opens
//! or comes to the front it asks for unread @mentions newer than the last time this device
//! showed them, and shows a small dismissible notice that opens the newest. Read state is the
//! server's (`read_at`), so the bell badge clears on every device; the "last shown" instant is
//! the app's own, per device and account.

use nv_api as api;

use crate::{Core, CoreError};

/// Unread @mentions the person has not been shown on this device yet.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct MentionCatchUp {
    /// How many (1 = "You were mentioned in “X”", more = "N new mentions · newest in “X”").
    pub count: u32,
    /// The newest one: mark it read when its notice is opened (only when `count` is 1).
    pub notification_id: String,
    /// The newest one's title, e.g. "Ann mentioned you in “Roadmap”".
    pub title: String,
    /// The page name from the title ("Roadmap"), if there is one.
    pub page_title: Option<String>,
    /// What the notice opens: the newest one's link, plus `?thread=<id>` for a comment.
    pub link: Option<String>,
    pub page_id: Option<String>,
    /// The newest one's `created_at`: store it as the device's "last shown" instant.
    pub created_at: String,
    /// Unread count of the whole inbox (the bell badge).
    pub unread: u32,
}

fn data_str(n: &api::AppNotification, k: &str) -> Option<String> {
    n.data
        .as_ref()
        .and_then(|d| d.get(k))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(String::from)
}

/// "Ann mentioned you in “Roadmap”" → "Roadmap" (the last “…” at the end of the title).
pub fn mention_page_title(title: &str) -> Option<String> {
    let t = title.trim_end();
    let inner = t.strip_suffix('”')?;
    let start = inner.rfind('“')?;
    Some(inner[start + '“'.len_utf8()..].to_string())
}

/// Where a notification opens: its link, plus the comment thread when it has one.
pub fn notification_href(link: Option<&str>, thread_id: Option<&str>) -> Option<String> {
    let link = link?;
    match thread_id {
        Some(t) if !link.contains("thread=") => {
            let sep = if link.contains('?') { '&' } else { '?' };
            Some(format!("{link}{sep}thread={t}"))
        }
        _ => Some(link.to_string()),
    }
}

/// The catch-up for `items` (any order): unread mentions created after `seen_after` (ISO
/// instant; none = all of them). None when there are none.
pub fn catch_up_from(
    items: &[api::AppNotification],
    seen_after: Option<&str>,
    unread: u32,
) -> Option<MentionCatchUp> {
    let mut fresh: Vec<&api::AppNotification> = items
        .iter()
        .filter(|n| n.kind == "mention" && n.read_at.is_none())
        .filter(|n| seen_after.is_none_or(|s| n.created_at.as_str() > s))
        .collect();
    fresh.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    let newest = *fresh.first()?;
    let thread = data_str(newest, "threadId");
    Some(MentionCatchUp {
        count: fresh.len().min(u32::MAX as usize) as u32,
        notification_id: newest.id.clone(),
        title: newest.title.clone(),
        page_title: mention_page_title(&newest.title),
        link: notification_href(newest.link.as_deref(), thread.as_deref()),
        page_id: data_str(newest, "pageId"),
        created_at: newest.created_at.clone(),
        unread,
    })
}

#[uniffi::export]
impl Core {
    /// Unread @mentions newer than `seen_after` (the `created_at` of the last catch-up this
    /// device showed, or an instant a day back the first time), for the notice an app shows
    /// when it opens or comes to the front. None when there is nothing new. Online only.
    pub fn mention_catch_up(
        &self,
        seen_after: Option<String>,
    ) -> Result<Option<MentionCatchUp>, CoreError> {
        let l = self.api.notifications(Some(50), None)?;
        let unread = l.unread.min(u32::MAX as u64) as u32;
        Ok(catch_up_from(&l.items, seen_after.as_deref(), unread))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn n(
        id: &str,
        kind: &str,
        at: &str,
        read: bool,
        data: serde_json::Value,
    ) -> api::AppNotification {
        serde_json::from_value(serde_json::json!({
            "id": id, "kind": kind, "title": format!("Ann mentioned you in “Page {id}”"),
            "link": "/w/ws/p/pg", "data": data, "createdAt": at,
            "readAt": if read { serde_json::json!("2026-12-01T00:00:00Z") } else { serde_json::Value::Null },
        }))
        .unwrap()
    }

    #[test]
    fn newest_unread_mention_after_the_marker() {
        let items = vec![
            n(
                "a",
                "mention",
                "2026-12-08T10:00:00Z",
                false,
                serde_json::json!({ "pageId": "pg" }),
            ),
            n(
                "b",
                "mention",
                "2026-12-08T12:00:00Z",
                false,
                serde_json::json!({ "pageId": "pg", "threadId": "t1" }),
            ),
            n(
                "c",
                "comment",
                "2026-12-08T13:00:00Z",
                false,
                serde_json::json!({}),
            ),
            n(
                "d",
                "mention",
                "2026-12-08T14:00:00Z",
                true,
                serde_json::json!({}),
            ),
            n(
                "e",
                "mention",
                "2026-12-07T09:00:00Z",
                false,
                serde_json::json!({}),
            ),
        ];
        let c = catch_up_from(&items, Some("2026-12-08T00:00:00Z"), 4).unwrap();
        assert_eq!(c.count, 2);
        assert_eq!(c.notification_id, "b");
        assert_eq!(c.page_title.as_deref(), Some("Page b"));
        assert_eq!(c.link.as_deref(), Some("/w/ws/p/pg?thread=t1"));
        assert_eq!(c.page_id.as_deref(), Some("pg"));
        assert_eq!(c.created_at, "2026-12-08T12:00:00Z");
        assert_eq!(c.unread, 4);
        assert!(catch_up_from(&items, Some("2026-12-08T12:00:00Z"), 4).is_none());
        assert_eq!(catch_up_from(&items, None, 4).unwrap().count, 3);
    }

    #[test]
    fn page_title_and_href() {
        assert_eq!(
            mention_page_title("Ann mentioned you in “Roadmap”").as_deref(),
            Some("Roadmap")
        );
        assert_eq!(mention_page_title("Something else"), None);
        assert_eq!(
            notification_href(Some("/w/a/p/b?task=1"), Some("t")).as_deref(),
            Some("/w/a/p/b?task=1&thread=t")
        );
        assert_eq!(
            notification_href(Some("/w/a/p/b"), None).as_deref(),
            Some("/w/a/p/b")
        );
        assert_eq!(notification_href(None, Some("t")), None);
    }
}
