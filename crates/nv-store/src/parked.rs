//! Page edits the server won't take (the page's socket closed with 4403: access ended, the page
//! is gone, the e-mail isn't verified). They used to be deleted on the spot, silently. Now they
//! are **parked**: the rows stay in `outbox` (so they survive a restart and go to the kept file on
//! sign-out like any other unsent edit), and a mark in `meta` says why they are not being sent.
//!
//! A parked page is left out of `queued_pages`, so the apps stop trying it on every sync, and is
//! still counted as unsent (`unsent_pages`), so signing out asks first. `retry_refused` (when the
//! app starts, on a full resync, or when the user asks) lets them be sent again; the user can also
//! give them up (`discard_parked_edits`). The schema is unchanged: the mark is a `meta` row.
//!
//! The mark only counts while the page has rows in `outbox`. Edits of a page that got *locked*
//! are still deleted (`feed::lock_page`, `put_tree_in`): a locked page's text has to leave the
//! device, the user's own unsent words on it included.

use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};

use crate::{now_ms, Result, Store};

const PREFIX: &str = "parked_edits:";

/// What `meta` holds for a parked page.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Mark {
    reason: String,
    /// The page's title and workspace when it was parked (it may leave the tree afterwards).
    #[serde(default)]
    title: String,
    #[serde(default)]
    workspace_id: String,
    #[serde(default)]
    at: i64,
    /// The app was told (`take_parked_notices`).
    #[serde(default)]
    told: bool,
    /// Being tried again: not parked for now, but remembered, so that the same refusal isn't
    /// announced a second time.
    #[serde(default)]
    retry: bool,
}

/// A page whose unsent edits the server refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParkedEdits {
    pub page_id: String,
    /// "" when the page was in no stored tree.
    pub workspace_id: String,
    pub title: String,
    /// Why, as the server said it.
    pub reason: String,
    /// How many edits (Yjs updates) wait.
    pub updates: u32,
    pub parked_at: i64,
}

fn mark(tx: &Transaction, page_id: &str) -> Result<Option<Mark>> {
    let json: Option<String> = tx
        .query_row(
            "SELECT value FROM meta WHERE key = ?1",
            [format!("{PREFIX}{page_id}")],
            |r| r.get(0),
        )
        .optional()?;
    Ok(json.and_then(|j| serde_json::from_str(&j).ok()))
}

fn put_mark(tx: &Transaction, page_id: &str, m: &Mark) -> Result<()> {
    tx.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
        params![format!("{PREFIX}{page_id}"), serde_json::to_string(m)?],
    )?;
    Ok(())
}

fn queued(tx: &Transaction, page_id: &str) -> Result<u32> {
    Ok(tx.query_row(
        "SELECT COUNT(*) FROM outbox WHERE page_id = ?1",
        [page_id],
        |r| r.get(0),
    )?)
}

/// Every mark, with its page id.
fn marks(tx: &Transaction) -> Result<Vec<(String, Mark)>> {
    let mut st = tx.prepare("SELECT key, value FROM meta WHERE substr(key, 1, ?1) = ?2")?;
    let rows = st.query_map(params![PREFIX.len() as i64, PREFIX], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        let (key, json) = row?;
        if let Ok(m) = serde_json::from_str::<Mark>(&json) {
            out.push((key[PREFIX.len()..].to_string(), m));
        }
    }
    Ok(out)
}

/// The parked pages (marks whose page still has unsent edits), by page id.
fn parked(tx: &Transaction) -> Result<Vec<(ParkedEdits, Mark)>> {
    let mut out = Vec::new();
    for (page_id, m) in marks(tx)? {
        let updates = queued(tx, &page_id)?;
        if m.retry || updates == 0 {
            continue;
        }
        out.push((
            ParkedEdits {
                page_id,
                workspace_id: m.workspace_id.clone(),
                title: m.title.clone(),
                reason: m.reason.clone(),
                updates,
                parked_at: m.at,
            },
            m,
        ));
    }
    out.sort_by(|a, b| a.0.page_id.cmp(&b.0.page_id));
    Ok(out)
}

impl Store {
    /// The server refused this page (`reason`): drop its stored copy, as before, but keep its
    /// unsent edits, parked. Returns how many edits were kept (0: there was nothing unsent).
    pub fn park_page_edits(&self, page_id: &str, reason: &str) -> Result<u32> {
        self.write(|tx| {
            tx.execute("DELETE FROM page_docs WHERE page_id = ?1", [page_id])?;
            let key = format!("{PREFIX}{page_id}");
            let n = queued(tx, page_id)?;
            if n == 0 {
                tx.execute("DELETE FROM meta WHERE key = ?1", [key])?;
                return Ok(0);
            }
            let before = mark(tx, page_id)?;
            let node: Option<(String, String)> = tx
                .query_row(
                    "SELECT workspace_id, json FROM nodes WHERE kind = 'page' AND id = ?1",
                    [page_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let (workspace_id, title) = match node {
                Some((ws, json)) => (
                    ws,
                    serde_json::from_str::<serde_json::Value>(&json)
                        .ok()
                        .and_then(|v| v.get("title").and_then(|t| t.as_str()).map(String::from))
                        .unwrap_or_default(),
                ),
                None => before
                    .as_ref()
                    .map(|m| (m.workspace_id.clone(), m.title.clone()))
                    .unwrap_or_default(),
            };
            let m = Mark {
                told: before
                    .as_ref()
                    .is_some_and(|b| b.told && b.reason == reason),
                at: before.as_ref().map_or_else(now_ms, |b| b.at),
                reason: reason.to_string(),
                title,
                workspace_id,
                retry: false,
            };
            put_mark(tx, page_id, &m)?;
            Ok(n)
        })
    }

    /// The pages whose unsent edits are parked, by page id.
    pub fn parked_page_edits(&self) -> Result<Vec<ParkedEdits>> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        Ok(parked(&tx)?.into_iter().map(|(p, _)| p).collect())
    }

    /// Whether this page's unsent edits are parked.
    pub fn has_parked_edits(&self, page_id: &str) -> Result<bool> {
        let mut conn = self.conn();
        let tx = conn.transaction()?;
        Ok(mark(&tx, page_id)?.is_some_and(|m| !m.retry) && queued(&tx, page_id)? > 0)
    }

    /// The parked pages the app hasn't been told about yet; they count as told from now on.
    pub fn take_parked_notices(&self) -> Result<Vec<ParkedEdits>> {
        self.write(|tx| {
            let mut out = Vec::new();
            for (p, mut m) in parked(tx)? {
                if m.told {
                    continue;
                }
                m.told = true;
                put_mark(tx, &p.page_id, &m)?;
                out.push(p);
            }
            Ok(out)
        })
    }

    /// Let parked edits be sent again (they are parked once more if the server still refuses).
    /// Marks of pages with nothing unsent left are dropped. Returns how many pages.
    pub fn retry_parked_edits(&self) -> Result<u32> {
        self.write(unpark)
    }

    /// Give up a page's parked edits for good. False when they aren't parked.
    pub fn discard_parked_edits(&self, page_id: &str) -> Result<bool> {
        self.write(|tx| {
            if !mark(tx, page_id)?.is_some_and(|m| !m.retry) || queued(tx, page_id)? == 0 {
                return Ok(false);
            }
            tx.execute("DELETE FROM outbox WHERE page_id = ?1", [page_id])?;
            tx.execute(
                "DELETE FROM meta WHERE key = ?1",
                [format!("{PREFIX}{page_id}")],
            )?;
            Ok(true)
        })
    }
}

/// Drop the page's mark once it has no unsent edits left.
pub(crate) fn forget_if_sent(tx: &Transaction, page_id: &str) -> Result<()> {
    if queued(tx, page_id)? == 0 {
        tx.execute(
            "DELETE FROM meta WHERE key = ?1",
            [format!("{PREFIX}{page_id}")],
        )?;
    }
    Ok(())
}

pub(crate) fn unpark(tx: &Transaction) -> Result<u32> {
    let mut n = 0;
    for (page_id, mut m) in marks(tx)? {
        if queued(tx, &page_id)? == 0 {
            tx.execute(
                "DELETE FROM meta WHERE key = ?1",
                [format!("{PREFIX}{page_id}")],
            )?;
        } else if !m.retry {
            m.retry = true;
            put_mark(tx, &page_id, &m)?;
            n += 1;
        }
    }
    Ok(n)
}

/// SQL: true for an `outbox` row whose page is parked.
pub(crate) const IS_PARKED: &str = "EXISTS (SELECT 1 FROM meta
    WHERE key = 'parked_edits:' || outbox.page_id AND json_extract(value, '$.retry') = 0)";
