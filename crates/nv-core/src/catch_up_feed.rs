//! Catch up (docs/design/catch-up-plan.md P3, the server contract docs/design/catch-up-api.md):
//! what others changed in the notebooks you share, grouped by notebook then page, behind the
//! bell's second tab; the follow level of each notebook; the merged return toast; the settings.
//!
//! Devon's rules, which the apps keep by using only these calls:
//! - Catch up never counts toward the bell or the app icon badge (`unread_notification_count`
//!   is the inbox only; nothing here feeds it).
//! - Turned off (`CatchUpSettings.catch_up` false), the tab and the toast are hidden:
//!   `catch_up_feed` / `catch_up_count` answer `enabled: false` and `catch_up_return_summary`
//!   leaves Catch up out.
//! - A server without Catch up (404 on its routes) answers `supported: false` everywhere, and
//!   the apps hide the tab, the Follow menu and the settings rows.
//!
//! Offline: the last list is kept on the device (`catch_up_feed` answers it with
//! `offline: true`, "Catch up needs a connection"), and pages opened or marked read offline
//! are queued and sent on the next call that reaches the server.

use nv_api as api;
use serde::{Deserialize, Serialize};

use crate::catch_up::MentionCatchUp;
use crate::{Core, CoreError};

/// The return toast shows after this long away (plan §3.6).
pub const RETURN_AFTER_SECS: u64 = 8 * 3600;

const CACHE_KEY: &str = "catchup.list";
const SEEN_KEY: &str = "catchup.seen";
const READ_KEY: &str = "catchup.read";

/// How closely you follow a notebook (or a page shared with you on its own).
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum FollowLevel {
    /// "All activity": Catch up, plus a notification when someone edits.
    All,
    /// "Catch-up only" (the default): changes collect quietly in Catch up.
    CatchUp,
    /// "Muted": nothing from it, except things for you.
    Muted,
}

impl FollowLevel {
    fn wire(self) -> &'static str {
        match self {
            FollowLevel::All => "all",
            FollowLevel::CatchUp => "catchup",
            FollowLevel::Muted => "muted",
        }
    }
    fn parse(s: &str) -> FollowLevel {
        match s {
            "all" => FollowLevel::All,
            "muted" => FollowLevel::Muted,
            _ => FollowLevel::CatchUp,
        }
    }
}

/// What others did on a page.
#[derive(Debug, Clone, Default, PartialEq, uniffi::Record)]
pub struct CatchUpCounts {
    pub comments: u32,
    pub replies: u32,
    pub resolved: u32,
    /// Editing sessions (one per person per 15 minutes of editing).
    pub edits: u32,
    pub renames: u32,
    pub tasks_added: u32,
    pub tasks_done: u32,
}

/// A page row of the Catch up list.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct CatchUpPageRow {
    pub page_id: String,
    /// The page title ("Untitled" when it has none).
    pub title: String,
    /// "Ann, Sam" (three names at most, then "+2").
    pub who: String,
    pub actor_ids: Vec<String>,
    /// ISO instant of the newest change: show it as "2 h ago".
    pub latest_at: String,
    pub counts: CatchUpCounts,
    /// One line of counts: "3 comments · edited · 2 tasks done".
    pub summary: String,
    /// The newest comment, reply or task text (60 characters), none for edits only.
    pub snippet: Option<String>,
    /// Your own locked page (no snippet until this sign-in unlocks).
    pub locked: bool,
}

/// A notebook's pages.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct CatchUpGroup {
    /// None for "Shared with me" (pages shared with you on their own): their rows are marked
    /// read one by one.
    pub notebook_id: Option<String>,
    /// The notebook name, or "Shared with me".
    pub title: String,
    pub workspace_id: Option<String>,
    pub pages: Vec<CatchUpPageRow>,
}

/// The Catch up tab's list.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct CatchUpFeed {
    /// False: the server has no Catch up yet. Hide the tab.
    pub supported: bool,
    /// False: Catch up is turned off. Hide the tab.
    pub enabled: bool,
    /// True: this is the list kept from the last time online ("Catch up needs a connection").
    pub offline: bool,
    /// Pass as `up_to` to `catch_up_mark_read`, so changes that came after stay.
    pub generated_at: String,
    /// Newest first. Empty: "You're all caught up."
    pub groups: Vec<CatchUpGroup>,
    pub total_pages: u32,
    /// "+N more pages": pass to `catch_up_feed(cursor:)`.
    pub next_cursor: Option<String>,
}

/// The quiet grey count on the Catch up tab. Never part of the bell or icon badge.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct CatchUpTabCount {
    pub supported: bool,
    pub enabled: bool,
    /// The return toast setting (false when Catch up is off).
    pub toast: bool,
    pub pages: u32,
    pub changes: u32,
    pub notebooks: u32,
}

/// "edited 4 paragraphs: “Budget moved to Q2…”".
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct CatchUpEdits {
    pub paragraphs: Option<u32>,
    pub first_line: Option<String>,
    /// The line to show: "edited 4 paragraphs: “…”", or "edited" when the server can't tell.
    pub text: String,
}

/// A notebook (or a page shared on its own) and how closely you follow it.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct FollowEntry {
    /// The notebook id, or the shared page's id.
    pub id: String,
    /// True for a page shared with you on its own.
    pub is_page: bool,
    pub name: String,
    pub workspace_id: Option<String>,
    pub level: FollowLevel,
}

/// The follow levels, for Settings and the notebook menu.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct FollowLevels {
    /// False: the server has no Catch up yet; hide the Follow menu.
    pub supported: bool,
    pub items: Vec<FollowEntry>,
}

/// The Catch up and push switches of Settings → Notifications.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct CatchUpSettings {
    /// False: the server has no Catch up yet; hide these rows.
    pub supported: bool,
    /// Catch up on/off. Off: no tab, no toast, nothing collected.
    pub catch_up: bool,
    /// "Show a summary when I come back" (synced across devices).
    pub toast: bool,
    /// "Notify me about @mentions".
    pub push_mentions: bool,
    /// "Notify me for notebooks set to All activity".
    pub push_followed: bool,
}

/// What to change; a field left none stays as it is.
#[derive(Debug, Clone, Default, PartialEq, uniffi::Record)]
pub struct CatchUpSettingsChange {
    #[uniffi(default = None)]
    pub catch_up: Option<bool>,
    #[uniffi(default = None)]
    pub toast: Option<bool>,
    #[uniffi(default = None)]
    pub push_mentions: Option<bool>,
    #[uniffi(default = None)]
    pub push_followed: Option<bool>,
}

/// Which bell tab the return toast opens.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum BellTab {
    ForYou,
    CatchUp,
}

/// The one return toast: mentions and Catch up merged, never two toasts.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ReturnSummary {
    /// "2 mentions · 14 changes in 3 notebooks"; only mentions reads as today's mention notice.
    pub text: String,
    /// The mention part (as `mention_catch_up`), if any: store its `created_at` as the
    /// device's "mentions last shown" instant, and open its link when it is the only one.
    pub mention: Option<MentionCatchUp>,
    pub changes: u32,
    pub notebooks: u32,
    pub pages: u32,
    /// The tab to open: For you when there are mentions, else Catch up.
    pub open_tab: BellTab,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct ReadMark {
    scope: String,
    up_to: String,
}

fn n32(n: u64) -> u32 {
    n.min(u32::MAX as u64) as u32
}

fn plural(n: u32, one: &str, many: &str) -> String {
    if n == 1 {
        format!("1 {one}")
    } else {
        format!("{n} {many}")
    }
}

/// "3 comments · 1 reply · edited · 2 tasks done".
pub fn counts_line(c: &CatchUpCounts) -> String {
    let mut parts = Vec::new();
    if c.comments > 0 {
        parts.push(plural(c.comments, "comment", "comments"));
    }
    if c.replies > 0 {
        parts.push(plural(c.replies, "reply", "replies"));
    }
    if c.resolved > 0 {
        parts.push(format!("{} resolved", c.resolved));
    }
    if c.edits > 0 {
        parts.push("edited".into());
    }
    if c.renames > 0 {
        parts.push("renamed".into());
    }
    if c.tasks_added > 0 {
        parts.push(plural(c.tasks_added, "task added", "tasks added"));
    }
    if c.tasks_done > 0 {
        parts.push(plural(c.tasks_done, "task done", "tasks done"));
    }
    parts.join(" · ")
}

/// "Ann", "Ann, Sam", "Ann, Sam, Lee +2".
pub fn who_line(names: &[String]) -> String {
    let shown: Vec<&str> = names.iter().take(3).map(|s| s.as_str()).collect();
    let mut s = shown.join(", ");
    if names.len() > 3 {
        s.push_str(&format!(" +{}", names.len() - 3));
    }
    s
}

fn counts(c: &api::CatchUpCounts) -> CatchUpCounts {
    CatchUpCounts {
        comments: n32(c.comments),
        replies: n32(c.replies),
        resolved: n32(c.resolved),
        edits: n32(c.edits),
        renames: n32(c.renames),
        tasks_added: n32(c.tasks_added),
        tasks_done: n32(c.tasks_done),
    }
}

fn page_row(p: &api::CatchUpPage) -> CatchUpPageRow {
    let names: Vec<String> = p.actors.iter().map(|a| a.name.clone()).collect();
    let c = counts(&p.counts);
    CatchUpPageRow {
        page_id: p.id.clone(),
        title: if p.title.trim().is_empty() {
            "Untitled".into()
        } else {
            p.title.clone()
        },
        who: who_line(&names),
        actor_ids: p.actors.iter().map(|a| a.id.clone()).collect(),
        latest_at: p.latest_at.clone(),
        summary: counts_line(&c),
        counts: c,
        snippet: p.snippet.clone().filter(|s| !s.trim().is_empty()),
        locked: p.locked,
    }
}

/// The app-facing list from the server's answer.
pub fn feed_from(l: &api::CatchUpList, offline: bool) -> CatchUpFeed {
    let groups = if l.enabled {
        l.items
            .iter()
            .filter(|g| !g.pages.is_empty())
            .map(|g| CatchUpGroup {
                notebook_id: g.notebook.as_ref().map(|n| n.id.clone()),
                title: g
                    .notebook
                    .as_ref()
                    .map(|n| n.name.clone())
                    .unwrap_or_else(|| "Shared with me".into()),
                workspace_id: g.notebook.as_ref().and_then(|n| n.workspace_id.clone()),
                pages: g.pages.iter().map(page_row).collect(),
            })
            .collect()
    } else {
        Vec::new()
    };
    CatchUpFeed {
        supported: true,
        enabled: l.enabled,
        offline,
        generated_at: l.generated_at.clone(),
        groups,
        total_pages: n32(l.total_pages),
        next_cursor: l.next_cursor.clone(),
    }
}

/// Take what was marked read (scope "all", a notebook id, or a page id) and seen out of a kept
/// list, so the offline copy doesn't show it again.
fn drop_from(l: &mut api::CatchUpList, scope: &str) {
    if scope == "all" {
        l.items.clear();
    } else {
        l.items
            .retain(|g| g.notebook.as_ref().map(|n| n.id.as_str()) != Some(scope));
        for g in &mut l.items {
            g.pages.retain(|p| p.id != scope);
        }
        l.items.retain(|g| !g.pages.is_empty());
    }
    l.total_pages = l.items.iter().map(|g| g.pages.len() as u64).sum();
}

/// The toast's text: "2 mentions · 14 changes in 3 notebooks". None when there is nothing.
pub fn return_text(
    mention: Option<&MentionCatchUp>,
    changes: u32,
    notebooks: u32,
) -> Option<String> {
    let catch_up = (changes > 0).then(|| {
        format!(
            "{} in {}",
            plural(changes, "change", "changes"),
            plural(notebooks.max(1), "notebook", "notebooks")
        )
    });
    match (mention, catch_up) {
        (None, None) => None,
        (Some(m), None) => Some(mention_text(m)),
        (None, Some(c)) => Some(c),
        (Some(m), Some(c)) => Some(format!("{} · {c}", plural(m.count, "mention", "mentions"))),
    }
}

/// Today's mention notice: "You were mentioned in “Roadmap”" / "3 new mentions · newest in “Roadmap”".
fn mention_text(m: &MentionCatchUp) -> String {
    match (m.count, &m.page_title) {
        (1, Some(p)) => format!("You were mentioned in “{p}”"),
        (1, None) => m.title.clone(),
        (n, Some(p)) => format!("{n} new mentions · newest in “{p}”"),
        (n, None) => format!("{n} new mentions"),
    }
}

fn is_missing(e: &api::ApiError) -> bool {
    matches!(e, api::ApiError::Http { status: 404, .. })
}

impl Core {
    fn app_get<T: for<'de> Deserialize<'de>>(&self, name: &str) -> Option<T> {
        let v = self.store.as_ref()?.app_value(name).ok()??;
        serde_json::from_str(&v).ok()
    }

    fn app_put<T: Serialize>(&self, name: &str, value: Option<&T>) {
        if let Some(s) = &self.store {
            let v = value.and_then(|v| serde_json::to_string(v).ok());
            let _ = s.set_app_value(name, v.as_deref());
        }
    }

    fn forget_in_cache(&self, scope: &str) {
        if let Some(mut l) = self.app_get::<api::CatchUpList>(CACHE_KEY) {
            drop_from(&mut l, scope);
            self.app_put(CACHE_KEY, Some(&l));
        }
    }

    /// Send what was queued offline (seen pages, marks read). Stops at the first network
    /// error; a refusal (4xx) drops that entry, as the server will never take it.
    fn flush_catch_up_queues(&self) {
        let seen: Vec<api::CatchUpSeen> = self.app_get(SEEN_KEY).unwrap_or_default();
        if !seen.is_empty() {
            match self.api.catch_up_seen(&seen) {
                Err(api::ApiError::Network(_)) => return,
                Err(api::ApiError::Http { status: 429, .. }) => {}
                _ => self.app_put::<Vec<api::CatchUpSeen>>(SEEN_KEY, None),
            }
        }
        let reads: Vec<ReadMark> = self.app_get(READ_KEY).unwrap_or_default();
        if reads.is_empty() {
            return;
        }
        let mut left = Vec::new();
        let mut offline = false;
        for r in reads {
            if offline {
                left.push(r);
                continue;
            }
            match self.api.catch_up_read(&r.scope, &r.up_to) {
                Err(api::ApiError::Network(_)) | Err(api::ApiError::Http { status: 429, .. }) => {
                    offline = true;
                    left.push(r);
                }
                _ => {}
            }
        }
        self.app_put(READ_KEY, (!left.is_empty()).then_some(&left));
    }
}

#[uniffi::export]
impl Core {
    /// The Catch up list (20 pages a call; `cursor` is the previous answer's `next_cursor`;
    /// `scope` a notebook id for "Catch up on this notebook"). Offline, the first page answers
    /// the list kept from the last time (`offline: true`), or a network error when there is none.
    #[uniffi::method(default(cursor = None, scope = None))]
    pub fn catch_up_feed(
        &self,
        cursor: Option<String>,
        scope: Option<String>,
    ) -> Result<CatchUpFeed, CoreError> {
        self.flush_catch_up_queues();
        let keep = cursor.is_none() && scope.is_none();
        match self
            .api
            .catch_up(cursor.as_deref(), Some(20), scope.as_deref())
        {
            Ok(l) => {
                if keep {
                    self.app_put(CACHE_KEY, Some(&l));
                }
                Ok(feed_from(&l, false))
            }
            Err(e) if is_missing(&e) && scope.is_none() => Ok(CatchUpFeed {
                supported: false,
                enabled: false,
                offline: false,
                generated_at: String::new(),
                groups: Vec::new(),
                total_pages: 0,
                next_cursor: None,
            }),
            Err(api::ApiError::Network(m)) => match keep
                .then(|| self.app_get::<api::CatchUpList>(CACHE_KEY))
                .flatten()
            {
                Some(l) => Ok(feed_from(&l, true)),
                None => Err(CoreError::Network { message: m }),
            },
            Err(e) => Err(e.into()),
        }
    }

    /// The quiet grey count on the Catch up tab (poll on focus and every 5 minutes). Never add
    /// it to the bell or app icon badge.
    pub fn catch_up_count(&self) -> Result<CatchUpTabCount, CoreError> {
        self.flush_catch_up_queues();
        match self.api.catch_up_count() {
            Ok(c) => Ok(CatchUpTabCount {
                supported: true,
                enabled: c.enabled,
                toast: c.enabled && c.toast,
                pages: if c.enabled { n32(c.pages) } else { 0 },
                changes: if c.enabled { n32(c.changes) } else { 0 },
                notebooks: if c.enabled { n32(c.notebooks) } else { 0 },
            }),
            Err(e) if is_missing(&e) => Ok(CatchUpTabCount {
                supported: false,
                enabled: false,
                toast: false,
                pages: 0,
                changes: 0,
                notebooks: 0,
            }),
            Err(e) => Err(e.into()),
        }
    }

    /// What the edits on a page were, for the row's expanded line. Online only.
    pub fn catch_up_page_edits(&self, page_id: String) -> Result<CatchUpEdits, CoreError> {
        let e = self.api.catch_up_page_edits(&page_id)?;
        let paragraphs = e.paragraphs.map(n32);
        let first = e.first_line.filter(|s| !s.trim().is_empty());
        let text = match (paragraphs, &first) {
            (Some(n), Some(l)) => format!("edited {}: “{l}”", plural(n, "paragraph", "paragraphs")),
            (Some(n), None) => format!("edited {}", plural(n, "paragraph", "paragraphs")),
            _ => "edited".into(),
        };
        Ok(CatchUpEdits {
            paragraphs,
            first_line: first,
            text,
        })
    }

    /// Mark read: `scope` "all" (Mark all read), a notebook id (Mark notebook read) or a page
    /// id (the row's ×); `up_to` the list's `generated_at`. Offline it is queued and sent later
    /// with its own `up_to`, so changes that came meanwhile stay.
    pub fn catch_up_mark_read(&self, scope: String, up_to: String) -> Result<(), CoreError> {
        self.forget_in_cache(&scope);
        match self.api.catch_up_read(&scope, &up_to) {
            Ok(_) => Ok(()),
            Err(api::ApiError::Network(_)) | Err(api::ApiError::Http { status: 429, .. }) => {
                let mut q: Vec<ReadMark> = self.app_get(READ_KEY).unwrap_or_default();
                q.retain(|r| r.scope != scope);
                q.push(ReadMark { scope, up_to });
                self.app_put(READ_KEY, Some(&q));
                Ok(())
            }
            Err(e) if is_missing(&e) => Ok(()),
            Err(e) => Err(e.into()),
        }
    }

    /// The page has been in the foreground for 3 seconds: it leaves Catch up. Queued and sent
    /// in the background order of things; never fails.
    pub fn catch_up_page_seen(&self, page_id: String) {
        self.forget_in_cache(&page_id);
        let mut q: Vec<api::CatchUpSeen> = self.app_get(SEEN_KEY).unwrap_or_default();
        q.retain(|s| s.page_id != page_id);
        q.push(api::CatchUpSeen {
            page_id,
            seen_at: crate::tasks::now_iso(),
            marker: None,
        });
        if q.len() > 500 {
            q.drain(..q.len() - 500);
        }
        match self.api.catch_up_seen(&q) {
            Err(api::ApiError::Network(_)) | Err(api::ApiError::Http { status: 429, .. }) => {
                self.app_put(SEEN_KEY, Some(&q))
            }
            _ => self.app_put::<Vec<api::CatchUpSeen>>(SEEN_KEY, None),
        }
    }

    /// Every notebook (and page shared on its own) you share with someone, with its level.
    pub fn follow_levels(&self) -> Result<FollowLevels, CoreError> {
        match self.api.follow_levels() {
            Ok(items) => Ok(FollowLevels {
                supported: true,
                items: items
                    .into_iter()
                    .map(|i| FollowEntry {
                        is_page: i.scope == "page",
                        level: FollowLevel::parse(&i.level),
                        id: i.id,
                        name: i.name,
                        workspace_id: i.workspace_id,
                    })
                    .collect(),
            }),
            Err(e) if is_missing(&e) => Ok(FollowLevels {
                supported: false,
                items: Vec::new(),
            }),
            Err(e) => Err(e.into()),
        }
    }

    /// The level of one notebook (or shared page): none when it isn't one you share (a
    /// notebook only you can see) or the server has no Catch up. For the Follow ▸ menu.
    pub fn follow_level(&self, id: String) -> Result<Option<FollowLevel>, CoreError> {
        Ok(self
            .follow_levels()?
            .items
            .into_iter()
            .find(|i| i.id == id)
            .map(|i| i.level))
    }

    /// Set a level (Follow ▸ All activity / Catch-up only / Muted). Online only.
    pub fn set_follow_level(
        &self,
        id: String,
        level: FollowLevel,
    ) -> Result<FollowEntry, CoreError> {
        let i = self.api.set_follow_level(&id, level.wire())?;
        Ok(FollowEntry {
            is_page: i.scope == "page",
            level: FollowLevel::parse(&i.level),
            id: i.id,
            name: i.name,
            workspace_id: i.workspace_id,
        })
    }

    /// The Catch up and push switches (part of the notification settings).
    pub fn catch_up_settings(&self) -> Result<CatchUpSettings, CoreError> {
        Ok(catch_up_settings_from(&self.api.notification_settings()?))
    }

    /// Change some of them; answers all of them as saved.
    pub fn update_catch_up_settings(
        &self,
        change: CatchUpSettingsChange,
    ) -> Result<CatchUpSettings, CoreError> {
        let patch = api::NotificationSettingsPatch {
            catch_up: change.catch_up,
            catch_up_toast: change.toast,
            push_mentions: change.push_mentions,
            push_followed: change.push_followed,
            ..Default::default()
        };
        if change.catch_up == Some(false) {
            self.app_put::<api::CatchUpList>(CACHE_KEY, None);
        }
        Ok(catch_up_settings_from(
            &self.api.update_notification_settings(&patch)?,
        ))
    }

    /// The one return toast, when the app comes back after `away_secs` in the background (or
    /// starts after that long). Mentions newer than `mentions_seen_after` show as today, at any
    /// time; Catch up joins only after 8 hours away, when it is on and its toast is on. None:
    /// show nothing. Show it at most once per return. Online only.
    pub fn catch_up_return_summary(
        &self,
        away_secs: u64,
        mentions_seen_after: Option<String>,
    ) -> Result<Option<ReturnSummary>, CoreError> {
        let mention = self.mention_catch_up(mentions_seen_after)?;
        let (changes, notebooks, pages) = if away_secs >= RETURN_AFTER_SECS {
            match self.catch_up_count() {
                Ok(c) if c.supported && c.enabled && c.toast => (c.changes, c.notebooks, c.pages),
                _ => (0, 0, 0),
            }
        } else {
            (0, 0, 0)
        };
        Ok(
            return_text(mention.as_ref(), changes, notebooks).map(|text| ReturnSummary {
                text,
                open_tab: if mention.is_some() {
                    BellTab::ForYou
                } else {
                    BellTab::CatchUp
                },
                mention,
                changes,
                notebooks,
                pages,
            }),
        )
    }
}

fn catch_up_settings_from(s: &api::NotificationSettings) -> CatchUpSettings {
    CatchUpSettings {
        supported: s.catch_up.is_some(),
        catch_up: s.catch_up.unwrap_or(false),
        toast: s.catch_up_toast.unwrap_or(true),
        push_mentions: s.push_mentions.unwrap_or(true),
        push_followed: s.push_followed.unwrap_or(true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn list() -> api::CatchUpList {
        serde_json::from_value(serde_json::json!({
            "enabled": true,
            "generated_at": "2026-12-09T15:31:29.797Z",
            "items": [
                { "notebook": { "id": "nb1", "name": "Projects", "workspace_id": "ws" },
                  "pages": [
                    { "id": "p1", "title": "Roadmap", "actors": [{ "id": "u1", "name": "Ann" }, { "id": "u2", "name": "Sam" }],
                      "latest_at": "2026-12-09T15:00:00.000Z",
                      "counts": { "comments": 3, "replies": 1, "resolved": 0, "edits": 2, "renames": 0, "tasks_added": 0, "tasks_done": 2 },
                      "snippet": "Ship it", "locked": false },
                    { "id": "p2", "title": "", "actors": [], "latest_at": "2026-12-09T14:00:00.000Z",
                      "counts": { "edits": 1 }, "snippet": null }
                  ] },
                { "notebook": null,
                  "pages": [ { "id": "p3", "title": "Shared", "actors": [{ "id": "u3", "name": "Lee" }],
                               "latest_at": "2026-12-09T13:00:00.000Z", "counts": { "tasks_added": 1 }, "snippet": "Call" } ] }
            ],
            "total_pages": 3,
            "next_cursor": null
        }))
        .unwrap()
    }

    #[test]
    fn feed_rows() {
        let f = feed_from(&list(), false);
        assert!(f.supported && f.enabled && !f.offline);
        assert_eq!(f.groups.len(), 2);
        assert_eq!(f.groups[0].title, "Projects");
        assert_eq!(f.groups[0].notebook_id.as_deref(), Some("nb1"));
        let r = &f.groups[0].pages[0];
        assert_eq!(r.who, "Ann, Sam");
        assert_eq!(r.summary, "3 comments · 1 reply · edited · 2 tasks done");
        assert_eq!(r.snippet.as_deref(), Some("Ship it"));
        assert_eq!(f.groups[0].pages[1].title, "Untitled");
        assert_eq!(f.groups[0].pages[1].summary, "edited");
        assert_eq!(f.groups[1].title, "Shared with me");
        assert_eq!(f.groups[1].pages[0].summary, "1 task added");
        assert_eq!(f.total_pages, 3);
    }

    #[test]
    fn disabled_list_is_empty() {
        let mut l = list();
        l.enabled = false;
        let f = feed_from(&l, false);
        assert!(!f.enabled && f.groups.is_empty());
    }

    #[test]
    fn dropping_read_scopes() {
        let mut l = list();
        drop_from(&mut l, "p1");
        assert_eq!(l.total_pages, 2);
        drop_from(&mut l, "nb1");
        assert_eq!(l.items.len(), 1);
        assert_eq!(l.total_pages, 1);
        drop_from(&mut l, "all");
        assert!(l.items.is_empty());
    }

    #[test]
    fn who_and_toast_text() {
        let names: Vec<String> = ["A", "B", "C", "D", "E"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        assert_eq!(who_line(&names), "A, B, C +2");
        assert_eq!(return_text(None, 0, 0), None);
        assert_eq!(
            return_text(None, 14, 3).as_deref(),
            Some("14 changes in 3 notebooks")
        );
        assert_eq!(
            return_text(None, 1, 1).as_deref(),
            Some("1 change in 1 notebook")
        );
        let m = MentionCatchUp {
            count: 2,
            notification_id: "n".into(),
            title: "Ann mentioned you in “Roadmap”".into(),
            page_title: Some("Roadmap".into()),
            link: None,
            page_id: None,
            created_at: "x".into(),
            unread: 2,
        };
        assert_eq!(
            return_text(Some(&m), 14, 3).as_deref(),
            Some("2 mentions · 14 changes in 3 notebooks")
        );
        assert_eq!(
            return_text(Some(&m), 0, 0).as_deref(),
            Some("2 new mentions · newest in “Roadmap”")
        );
    }

    #[test]
    fn settings_from_old_and_new_servers() {
        let old: api::NotificationSettings = serde_json::from_value(serde_json::json!({
            "timeZone": "UTC", "emailEnabled": true, "defaultReminderTime": "09:00",
            "digestEnabled": false, "digestTime": "08:00"
        }))
        .unwrap();
        assert!(!catch_up_settings_from(&old).supported);
        let new: api::NotificationSettings = serde_json::from_value(serde_json::json!({
            "timeZone": "UTC", "emailEnabled": true, "defaultReminderTime": "09:00",
            "digestEnabled": false, "digestTime": "08:00",
            "catchUp": true, "catchUpToast": false, "pushMentions": true, "pushFollowed": false
        }))
        .unwrap();
        let s = catch_up_settings_from(&new);
        assert!(s.supported && s.catch_up && !s.toast && s.push_mentions && !s.push_followed);
    }
}
