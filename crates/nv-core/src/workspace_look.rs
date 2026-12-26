//! Workspace icon, colour and the user's own workspace order in the Core API (web v1.5.36 and
//! v1.5.40; `shared/workspaceIcons.ts`, `src/store/workspaceOrder.ts` and
//! `docs/design/workspace-icons.md` on main).
//!
//! - Every workspace has an icon (one of `workspace_icon_presets`, or `emoji:<one emoji>`; none
//!   is the folder) and an optional colour (`#rrggbb`). Owners and admins change them.
//! - The order of the workspaces is the user's own. It is kept on this device and, on servers
//!   that keep it (`"workspace-order"`), with the account, whose order wins on every device.
//!   Workspaces that are not in the saved order follow in the server's order.
//!
//! What the server last said is kept in the store (`app:workspace-looks`), so the lists read
//! the same offline. `cached_workspaces`, `workspaces`, `cached_account_tree` and `account_tree`
//! answer in the user's order.

use std::collections::{BTreeMap, HashMap, HashSet};

use nv_api as api;
use serde::{Deserialize, Serialize};

use crate::{Core, CoreError};

const KEY: &str = "workspace-looks";
const EMOJI_PREFIX: &str = "emoji:";
/// The icon a workspace without one shows.
const DEFAULT_ICON: &str = "folder";
/// `shared/workspaceIcons.ts` `WORKSPACE_ICONS` with their labels.
const PRESETS: [(&str, &str); 8] = [
    ("folder", "Folder"),
    ("home", "Personal"),
    ("briefcase", "Work"),
    ("church", "Church"),
    ("school", "School"),
    ("team", "Team"),
    ("heart", "Heart"),
    ("star", "Star"),
];
/// `WORKSPACE_ICON_COLORS`: the colours the picker offers.
const COLORS: [&str; 9] = [
    "#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#14b8a6",
    "#64748b",
];

// ───────── Types the apps see ─────────

/// How one workspace looks.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct WorkspaceLook {
    pub workspace_id: String,
    /// A preset id or `emoji:<emoji>` as stored; none is the folder. Draw it with
    /// `workspace_icon_preset` and `workspace_icon_emoji`.
    pub icon: Option<String>,
    /// `#rrggbb` (lower case); none is no colour (the neutral tile).
    pub icon_color: Option<String>,
}

/// The looks of the user's workspaces and their own order.
#[derive(Debug, Clone, PartialEq, Default, uniffi::Record)]
pub struct WorkspaceLooks {
    /// One entry per workspace that has an icon or a colour (the others show the folder).
    pub looks: Vec<WorkspaceLook>,
    /// The user's order (workspace ids); empty when never set.
    pub order: Vec<String>,
}

/// One icon the picker offers.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct WorkspaceIconPreset {
    pub id: String,
    /// The English label (web `WORKSPACE_ICON_LABELS`).
    pub label: String,
}

// ───────── What the store keeps ─────────

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
struct StoredLook {
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    color: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
struct Stored {
    #[serde(default)]
    order: Vec<String>,
    /// By workspace id.
    #[serde(default)]
    looks: BTreeMap<String, StoredLook>,
}

impl Stored {
    fn out(&self) -> WorkspaceLooks {
        WorkspaceLooks {
            looks: self
                .looks
                .iter()
                .filter(|(_, l)| l.icon.is_some() || l.color.is_some())
                .map(|(id, l)| WorkspaceLook {
                    workspace_id: id.clone(),
                    icon: l.icon.clone(),
                    icon_color: l.color.clone(),
                })
                .collect(),
            order: self.order.clone(),
        }
    }

    fn set_looks(&mut self, looks: Vec<api::WorkspaceLook>) {
        self.looks = looks
            .into_iter()
            .map(|l| {
                (
                    l.id,
                    StoredLook {
                        icon: l.icon.filter(|i| !i.is_empty()),
                        color: l.icon_color.filter(|c| !c.is_empty()),
                    },
                )
            })
            .collect();
    }
}

// ───────── Pure rules ─────────

/// `list` in the user's order: the saved ids first (in that order), the rest after in the order
/// given (web `sortWorkspaces`).
pub(crate) fn in_order<T>(list: Vec<T>, id: impl Fn(&T) -> &str, order: &[String]) -> Vec<T> {
    if order.is_empty() {
        return list;
    }
    let rank: HashMap<&str, usize> = order
        .iter()
        .enumerate()
        .rev()
        .map(|(i, o)| (o.as_str(), i))
        .collect();
    let mut keyed: Vec<(usize, usize, T)> = list
        .into_iter()
        .enumerate()
        .map(|(i, w)| (rank.get(id(&w)).copied().unwrap_or(usize::MAX), i, w))
        .collect();
    keyed.sort_by_key(|(r, i, _)| (*r, *i));
    keyed.into_iter().map(|(_, _, w)| w).collect()
}

fn dedup(ids: Vec<String>) -> Vec<String> {
    let mut seen = HashSet::new();
    ids.into_iter()
        .filter(|i| !i.is_empty() && seen.insert(i.clone()))
        .collect()
}

fn is_regional(c: char) -> bool {
    ('\u{1F1E6}'..='\u{1F1FF}').contains(&c)
}

fn is_skin_tone(c: char) -> bool {
    ('\u{1F3FB}'..='\u{1F3FF}').contains(&c)
}

/// Close to Unicode's Extended_Pictographic (the server has the last word).
fn is_pictographic(c: char) -> bool {
    if is_regional(c) || is_skin_tone(c) {
        return false;
    }
    matches!(c,
        '\u{A9}' | '\u{AE}' | '\u{203C}' | '\u{2049}' | '\u{2122}' | '\u{2139}'
        | '\u{2194}'..='\u{21AA}'
        | '\u{231A}'..='\u{23FF}'
        | '\u{24C2}'
        | '\u{25AA}'..='\u{25FE}'
        | '\u{2600}'..='\u{27BF}'
        | '\u{2934}' | '\u{2935}'
        | '\u{2B05}'..='\u{2B55}'
        | '\u{3030}' | '\u{303D}' | '\u{3297}' | '\u{3299}'
        | '\u{1F000}'..='\u{1FAFF}'
        | '\u{1FC00}'..='\u{1FFFD}')
}

/// What may follow a pictograph inside one emoji: a skin tone, the emoji presentation selector,
/// the keycap mark or a tag (subdivision flags).
fn is_emoji_extender(c: char) -> bool {
    is_skin_tone(c) || matches!(c, '\u{FE0F}' | '\u{20E3}' | '\u{E0020}'..='\u{E007F}')
}

/// Is `text` one emoji (flags, skin tones and joined sequences included)? As web
/// `isSingleEmoji`: nothing else around it, at most 32 UTF-16 units.
#[uniffi::export]
pub fn is_single_emoji(text: String) -> bool {
    if text.is_empty() || text.encode_utf16().count() > 32 || text.chars().any(char::is_whitespace)
    {
        return false;
    }
    let cs: Vec<char> = text.chars().collect();
    if cs.len() == 2 && cs.iter().all(|c| is_regional(*c)) {
        return true;
    }
    // pictograph extender* (ZWJ pictograph extender*)*
    let mut i = 0;
    loop {
        if i >= cs.len() || !is_pictographic(cs[i]) {
            return false;
        }
        i += 1;
        while i < cs.len() && is_emoji_extender(cs[i]) {
            i += 1;
        }
        if i == cs.len() {
            return true;
        }
        if cs[i] != '\u{200D}' {
            return false;
        }
        i += 1;
    }
}

/// The icons the picker offers, in the web's order (the first is the default).
#[uniffi::export]
pub fn workspace_icon_presets() -> Vec<WorkspaceIconPreset> {
    PRESETS
        .iter()
        .map(|(id, label)| WorkspaceIconPreset {
            id: (*id).into(),
            label: (*label).into(),
        })
        .collect()
}

/// The colours the picker offers (`#rrggbb`); "No colour" is none.
#[uniffi::export]
pub fn workspace_icon_colors() -> Vec<String> {
    COLORS.iter().map(|c| (*c).to_string()).collect()
}

/// The emoji of an `emoji:<emoji>` icon, or none (a preset, or no icon).
#[uniffi::export]
pub fn workspace_icon_emoji(icon: Option<String>) -> Option<String> {
    icon?
        .strip_prefix(EMOJI_PREFIX)
        .filter(|e| !e.is_empty())
        .map(String::from)
}

/// The preset to draw for an icon: its id when it is one of `workspace_icon_presets`, else
/// "folder" (no icon, an emoji, or a preset a newer server added).
#[uniffi::export]
pub fn workspace_icon_preset(icon: Option<String>) -> String {
    icon.filter(|i| PRESETS.iter().any(|(id, _)| id == i))
        .unwrap_or_else(|| DEFAULT_ICON.into())
}

/// The stored value for an emoji the user typed (`emoji:<emoji>`), or none when it is not one
/// emoji (the picker then says "One emoji, please").
#[uniffi::export]
pub fn workspace_emoji_icon(text: String) -> Option<String> {
    let t = text.trim();
    is_single_emoji(t.to_string()).then(|| format!("{EMOJI_PREFIX}{t}"))
}

/// `ids` with `id` moved one place up (`delta` below 0) or down, or none when it is already at
/// that end or not listed (web "Move up" / "Move down").
#[uniffi::export]
pub fn workspace_order_moved(ids: Vec<String>, id: String, delta: i32) -> Option<Vec<String>> {
    let from = ids.iter().position(|x| *x == id)?;
    let to = if delta < 0 {
        from.checked_sub(1)?
    } else {
        from + 1
    };
    if to >= ids.len() || delta == 0 {
        return None;
    }
    let mut next = ids;
    next.swap(from, to);
    Some(next)
}

/// `ids` with `id` dropped into gap `gap` (0 is before the first, the count is after the last),
/// or none when nothing changes (web `moveToGap`, for dragging a row).
#[uniffi::export]
pub fn workspace_order_dropped(ids: Vec<String>, id: String, gap: u32) -> Option<Vec<String>> {
    let from = ids.iter().position(|x| *x == id)?;
    let gap = gap as usize;
    let to = if gap > from { gap - 1 } else { gap };
    if to == from {
        return None;
    }
    let mut next: Vec<String> = ids.into_iter().filter(|x| *x != id).collect();
    next.insert(to.min(next.len()), id);
    Some(next)
}

// ───────── The Core ─────────

impl Core {
    fn stored_looks(&self) -> Stored {
        self.store
            .as_ref()
            .and_then(|s| s.app_value(KEY).ok().flatten())
            .and_then(|j| serde_json::from_str(&j).ok())
            .unwrap_or_default()
    }

    fn store_looks(&self, v: &Stored) {
        if let (Some(s), Ok(j)) = (&self.store, serde_json::to_string(v)) {
            let _ = s.set_app_value(KEY, Some(&j));
        }
    }

    /// The user's workspace order as stored on this device (empty: never set).
    pub(crate) fn workspace_order(&self) -> Vec<String> {
        self.stored_looks().order
    }

    /// `list` in the user's order (`in_order`).
    pub(crate) fn in_workspace_order<T>(&self, list: Vec<T>, id: impl Fn(&T) -> &str) -> Vec<T> {
        if list.len() < 2 {
            return list;
        }
        in_order(list, id, &self.workspace_order())
    }

    /// Save the order with the account. A server that keeps none (404) is not an error.
    fn push_workspace_order(&self, ids: &[String]) -> Result<Option<Vec<String>>, CoreError> {
        match self.api.set_workspace_order(ids) {
            Ok(saved) => Ok(Some(saved)),
            Err(api::ApiError::Http { status: 404, .. }) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }
}

#[uniffi::export]
impl Core {
    /// Icons, colours and the user's workspace order as last stored on this device (local,
    /// instant). Empty until `refresh_workspace_looks` ran, and without a store.
    pub fn cached_workspace_looks(&self) -> WorkspaceLooks {
        self.stored_looks().out()
    }

    /// Read the icons, colours and the account's workspace order from the server and store
    /// them (`GET /tree` on unified servers, else `GET /workspaces`). The account's order wins
    /// over this device's; when the account has none yet and this device has one, the device's
    /// is saved to the account (as the web does). Call it at launch and when the workspaces
    /// screen opens. Offline: `Network`, and the stored values stay.
    pub fn refresh_workspace_looks(&self) -> Result<WorkspaceLooks, CoreError> {
        let mut v = self.stored_looks();
        if self.unified() {
            let t = self.api.workspace_looks_and_order()?;
            v.set_looks(t.workspaces);
            let server = dedup(t.workspace_order.unwrap_or_default());
            if !server.is_empty() {
                v.order = server;
            } else if !v.order.is_empty() {
                // Best effort: the order stays on the device when the account can't take it.
                let _ = self.push_workspace_order(&v.order);
            }
        } else {
            v.set_looks(self.api.workspace_looks()?);
        }
        self.store_looks(&v);
        Ok(v.out())
    }

    /// Set a workspace's icon and colour (owners and admins, else 403). Both are saved as
    /// given: none resets the icon to the folder, or the colour to none. `icon` is a preset id
    /// or `workspace_emoji_icon`; `icon_color` is `#rrggbb`. Everyone in the workspace sees it.
    /// Online only.
    pub fn set_workspace_look(
        &self,
        workspace_id: String,
        icon: Option<String>,
        icon_color: Option<String>,
    ) -> Result<WorkspaceLooks, CoreError> {
        let color = icon_color.map(|c| c.to_lowercase());
        self.api
            .set_workspace_look(&workspace_id, icon.as_deref(), color.as_deref())?;
        let mut v = self.stored_looks();
        v.looks.insert(workspace_id, StoredLook { icon, color });
        self.store_looks(&v);
        Ok(v.out())
    }

    /// `create_workspace` with an icon and colour (the New workspace dialog's picker; none
    /// leaves the folder / no colour). Answers the new workspace's id.
    pub fn create_workspace_with_look(
        &self,
        name: String,
        icon: Option<String>,
        icon_color: Option<String>,
    ) -> Result<String, CoreError> {
        let color = icon_color.map(|c| c.to_lowercase());
        let id = self
            .api
            .create_workspace_with_look(&name, icon.as_deref(), color.as_deref())?;
        self.store_fresh_workspaces();
        if icon.is_some() || color.is_some() {
            let mut v = self.stored_looks();
            v.looks.insert(id.clone(), StoredLook { icon, color });
            self.store_looks(&v);
        }
        Ok(id)
    }

    /// Save the user's order of their workspaces (all the ids as listed). It is stored on this
    /// device first, so the lists follow at once and offline; then it is saved with the account
    /// where the server keeps it. A failure to reach the server is returned (`Network`), with
    /// the device's order already changed.
    pub fn set_workspace_order(&self, ids: Vec<String>) -> Result<WorkspaceLooks, CoreError> {
        let mut v = self.stored_looks();
        v.order = dedup(ids);
        self.store_looks(&v);
        if let Some(saved) = self.push_workspace_order(&v.order)? {
            if saved != v.order {
                v.order = saved;
                self.store_looks(&v);
            }
        }
        Ok(v.out())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ids(s: &str) -> Vec<String> {
        s.split_whitespace().map(String::from).collect()
    }

    #[test]
    fn saved_ids_go_first_and_the_rest_keep_their_order() {
        let sorted =
            |list: &str, order: &str| in_order(ids(list), |x| x.as_str(), &ids(order)).join(" ");
        assert_eq!(sorted("a b c d", ""), "a b c d");
        assert_eq!(sorted("a b c d", "c a"), "c a b d");
        // Ids that are gone are skipped; a repeated id counts once (its first place).
        assert_eq!(sorted("a b c", "x c x b c"), "c b a");
    }

    #[test]
    fn move_up_and_down_stop_at_the_ends() {
        let moved = |id: &str, delta| {
            workspace_order_moved(ids("a b c"), id.into(), delta).map(|v| v.join(" "))
        };
        assert_eq!(moved("b", -1).as_deref(), Some("b a c"));
        assert_eq!(moved("b", 1).as_deref(), Some("a c b"));
        assert_eq!(moved("a", -1), None);
        assert_eq!(moved("c", 1), None);
        assert_eq!(moved("x", 1), None);
        assert_eq!(moved("b", 0), None);
    }

    #[test]
    fn a_dropped_row_lands_in_its_gap() {
        let dropped = |id: &str, gap| {
            workspace_order_dropped(ids("a b c d"), id.into(), gap).map(|v| v.join(" "))
        };
        assert_eq!(dropped("a", 0), None);
        assert_eq!(dropped("a", 1), None);
        assert_eq!(dropped("a", 2).as_deref(), Some("b a c d"));
        assert_eq!(dropped("a", 4).as_deref(), Some("b c d a"));
        assert_eq!(dropped("d", 0).as_deref(), Some("d a b c"));
        assert_eq!(dropped("c", 1).as_deref(), Some("a c b d"));
        assert_eq!(dropped("a", 9).as_deref(), Some("b c d a"));
        assert_eq!(dropped("x", 1), None);
    }

    #[test]
    fn one_emoji_is_an_icon_and_nothing_else_is() {
        for ok in [
            "😀",
            "❤️",
            "⭐",
            "👍🏽",
            "👨‍👩‍👧",
            "🇳🇱",
            "🏳️‍🌈",
            "🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
        ] {
            assert!(is_single_emoji(ok.into()), "{ok}");
        }
        for bad in [
            "",
            "a",
            "1",
            "😀😀",
            "😀 ",
            "a😀",
            "😀a",
            "🇳🇱🇧🇪",
            "#️⃣",
            "\u{200D}",
        ] {
            assert!(!is_single_emoji(bad.into()), "{bad:?}");
        }
        assert_eq!(
            workspace_emoji_icon(" 🎉 ".into()).as_deref(),
            Some("emoji:🎉")
        );
        assert_eq!(workspace_emoji_icon("party".into()), None);
    }

    #[test]
    fn an_icon_draws_as_a_preset_or_an_emoji() {
        assert_eq!(workspace_icon_preset(None), "folder");
        assert_eq!(workspace_icon_preset(Some("church".into())), "church");
        assert_eq!(workspace_icon_preset(Some("rocket".into())), "folder");
        assert_eq!(workspace_icon_preset(Some("emoji:🎉".into())), "folder");
        assert_eq!(
            workspace_icon_emoji(Some("emoji:🎉".into())).as_deref(),
            Some("🎉")
        );
        assert_eq!(workspace_icon_emoji(Some("emoji:".into())), None);
        assert_eq!(workspace_icon_emoji(Some("home".into())), None);
        assert_eq!(workspace_icon_emoji(None), None);
        assert_eq!(workspace_icon_presets().len(), 8);
        assert_eq!(workspace_icon_presets()[1].label, "Personal");
        assert_eq!(workspace_icon_colors().len(), 9);
    }
}
