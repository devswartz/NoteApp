//! Catch up: what others changed in the notebooks you share, and how closely you follow each
//! one. The truth is the server's `server/routes/catchup.ts`; the contract is
//! docs/design/catch-up-api.md (branch casa/29e51ada-catch-up-p1a-p1-server-c). A server
//! without Catch up answers 404 for these routes: callers treat that as "not supported".

use serde_json::{json, Value};

use crate::*;

impl Client {
    /// GET /catchup?cursor=&limit=&scope=: the list, grouped by notebook, newest page first.
    pub fn catch_up(
        &self,
        cursor: Option<&str>,
        limit: Option<u32>,
        scope: Option<&str>,
    ) -> Result<CatchUpList, ApiError> {
        let mut path = String::from("/catchup");
        let mut sep = '?';
        for (k, v) in [
            ("cursor", cursor.map(String::from)),
            ("limit", limit.map(|l| l.clamp(1, 20).to_string())),
            ("scope", scope.map(String::from)),
        ] {
            if let Some(v) = v {
                path.push_str(&format!("{sep}{k}={}", encode_component(&v)));
                sep = '&';
            }
        }
        self.call("GET", &path, None)
    }

    /// GET /catchup/count: the tab count and the return toast's numbers.
    pub fn catch_up_count(&self) -> Result<CatchUpCount, ApiError> {
        self.call("GET", "/catchup/count", None)
    }

    /// GET /catchup/pages/:id/edits: "edited 4 paragraphs: '…'".
    pub fn catch_up_page_edits(&self, page_id: &str) -> Result<CatchUpPageEdits, ApiError> {
        self.call(
            "GET",
            &format!("/catchup/pages/{}/edits", encode_component(page_id)),
            None,
        )
    }

    /// POST /catchup/read: `scope` is "all", a notebook id, a shared page id or a page id;
    /// `up_to` is the list's `generated_at`. Answers how many scopes moved.
    pub fn catch_up_read(&self, scope: &str, up_to: &str) -> Result<u64, ApiError> {
        let v: Value = self.call(
            "POST",
            "/catchup/read",
            Some(&json!({ "scope": scope, "upTo": up_to })),
        )?;
        Ok(v.get("scopes").and_then(|s| s.as_u64()).unwrap_or(0))
    }

    /// POST /catchup/seen: pages opened (1 to 50; more are sent in batches of 50).
    pub fn catch_up_seen(&self, items: &[CatchUpSeen]) -> Result<CatchUpSeenResult, ApiError> {
        let mut total = CatchUpSeenResult {
            accepted: 0,
            stored: 0,
        };
        for chunk in items.chunks(50) {
            let r: CatchUpSeenResult =
                self.call("POST", "/catchup/seen", Some(&json!({ "items": chunk })))?;
            total.accepted += r.accepted;
            total.stored += r.stored;
        }
        Ok(total)
    }

    /// GET /follow: every notebook (and single shared page) you have, with its level. Follows
    /// `next_cursor` until the end.
    pub fn follow_levels(&self) -> Result<Vec<FollowItem>, ApiError> {
        let mut out = Vec::new();
        let mut cursor: Option<String> = None;
        for _ in 0..50 {
            let path = match &cursor {
                Some(c) => format!("/follow?cursor={}", encode_component(c)),
                None => "/follow".to_string(),
            };
            let l: FollowList = self.call("GET", &path, None)?;
            out.extend(l.items);
            match l.next_cursor {
                Some(c) if Some(&c) != cursor.as_ref() => cursor = Some(c),
                _ => break,
            }
        }
        Ok(out)
    }

    /// PUT /follow/:id with {level}: "all", "catchup" or "muted". Answers the item as saved.
    pub fn set_follow_level(&self, id: &str, level: &str) -> Result<FollowItem, ApiError> {
        self.call(
            "PUT",
            &format!("/follow/{}", encode_component(id)),
            Some(&json!({ "level": level })),
        )
    }
}
