//! Which file the store lives in, and what happens to one that can't be used.
//!
//! The database holds changes the server has not seen, so **nothing here deletes a file that may
//! still have queued changes**. `open_safely` uses the file the app names when it can. Otherwise:
//!
//! - **Written by a newer app**, or not openable right now (in use, no permission, disk full):
//!   the file is left exactly as it is, and this build works in its own file beside it
//!   (`format_path`, `notivelo-<host>.v5.sqlite`).
//! - **Damaged** (SQLite says so): the file and its write-ahead log are renamed to
//!   `<name>.damaged-<ms>` and a new database is started. Sign-out removes them.
//!
//! When the main file opens again, changes queued in the file beside it are taken over
//! (`adopt_queued`), each exactly once, and only for the same account.
//!
//! **Sign-out** (`Store::clear`) clears that account from every one of these files, except a newer
//! app's. One that can't be opened then is cleared when it can: the sign-out is noted
//! (`signed_out:<account>`) in the file that was in use.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, ErrorCode, OpenFlags, OptionalExtension, TransactionBehavior};

use super::{busy_timeout, now_ms, schema_version, Result, Store, StoreError, SCHEMA_VERSION};

/// The file for `version` that only apps knowing that format open: `a.sqlite` → `a.v5.sqlite`.
pub(crate) fn format_path(path: &Path, version: u32) -> PathBuf {
    let mut name = path.file_stem().unwrap_or_default().to_os_string();
    name.push(format!(".v{version}"));
    if let Some(ext) = path.extension() {
        name.push(".");
        name.push(ext);
    }
    path.with_file_name(name)
}

/// Every file name the app at `main` may use.
fn family(main: &Path) -> impl Iterator<Item = PathBuf> + '_ {
    std::iter::once(main.to_path_buf()).chain((1..=SCHEMA_VERSION).map(|v| format_path(main, v)))
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut p: OsString = path.as_os_str().to_owned();
    p.push(suffix);
    p.into()
}

/// The schema version of an existing database, read without changing the file. None when there is
/// no file or it can't be told this way (opening it for real then says what is wrong); an error
/// when the file is damaged: opening that for writing could delete its write-ahead log.
pub(crate) fn peek_version(path: &Path) -> Result<Option<u32>> {
    if !path.exists() {
        return Ok(None);
    }
    let read = || {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        conn.busy_timeout(busy_timeout())?;
        Ok(schema_version(&conn)?)
    };
    match read() {
        Ok(version) => Ok(Some(version)),
        // Busy: this has waited long enough, trying again would only double it.
        Err(e) if is_damaged(&e) || is_busy(&e) => Err(e),
        Err(_) => Ok(None),
    }
}

/// SQLite is sure the file is not a sound database. Every other error may pass.
fn is_damaged(e: &StoreError) -> bool {
    matches!(e, StoreError::Sqlite(e) if matches!(
        e.sqlite_error_code(),
        Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt)
    ))
}

pub(crate) fn is_busy(e: &StoreError) -> bool {
    matches!(e, StoreError::Sqlite(e) if matches!(
        e.sqlite_error_code(),
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked)
    ))
}

/// At most this many damaged copies of one file are kept: the first and the newest.
pub(crate) const MAX_SET_ASIDE: usize = 4;

/// Rename a damaged database out of the way. The write-ahead log goes first: SQLite would delete
/// one it finds beside a new, empty database, and it can hold the newest edits.
fn set_aside(path: &Path) -> std::io::Result<()> {
    let aside = (now_ms()..)
        .map(|ms| with_suffix(path, &format!(".damaged-{ms}")))
        .find(|p| !p.exists())
        .unwrap_or_default();
    let (wal, wal_aside) = (with_suffix(path, "-wal"), with_suffix(&aside, "-wal"));
    let had_wal = wal.exists();
    if had_wal {
        std::fs::rename(&wal, &wal_aside)?;
    }
    if let Err(e) = std::fs::rename(path, &aside) {
        if had_wal {
            let _ = std::fs::rename(&wal_aside, &wal);
        }
        return Err(e);
    }
    // Only an index of the log; SQLite makes it again.
    let _ = std::fs::remove_file(with_suffix(path, "-shm"));
    // A failing disk can damage every new file: don't fill it with copies.
    let mut copies: Vec<(i64, PathBuf)> = damaged_copies(path)
        .filter_map(|p| Some((p.to_str()?.rsplit_once(".damaged-")?.1.parse().ok()?, p)))
        .collect();
    copies.sort();
    let extra = copies.len().saturating_sub(MAX_SET_ASIDE);
    for (_, p) in copies.iter().skip(1).take(extra) {
        let _ = std::fs::remove_file(p);
        let _ = std::fs::remove_file(with_suffix(p, "-wal"));
    }
    Ok(())
}

/// What `set_aside` kept of `path`, logs included.
fn damaged_copies(path: &Path) -> impl Iterator<Item = PathBuf> {
    let name = path.file_name().unwrap_or_default().to_string_lossy();
    let prefix = format!("{name}.damaged-");
    path.parent()
        .and_then(|dir| std::fs::read_dir(dir).ok())
        .into_iter()
        .flatten()
        .flatten()
        .filter(move |e| e.file_name().to_string_lossy().starts_with(&prefix))
        .map(|e| e.path())
}

/// Delete what `set_aside` kept of `path`.
pub(crate) fn remove_set_aside(path: &Path) {
    for p in damaged_copies(path) {
        let _ = std::fs::remove_file(p);
    }
}

/// Delete the file of a database with nothing queued in it, unless another process has it open:
/// where an open file can be deleted (not Windows), what that process queues next would be lost.
fn remove_unused(store: Store, path: &Path) {
    let alone = {
        let conn = store.conn();
        // Leaving WAL mode only works for the sole connection.
        conn.busy_timeout(std::time::Duration::ZERO).is_ok()
            && conn
                .query_row("PRAGMA journal_mode = DELETE", [], |r| {
                    r.get::<_, String>(0)
                })
                .is_ok_and(|mode| mode == "delete")
    };
    drop(store);
    if alone && std::fs::remove_file(path).is_ok() {
        for ext in ["-wal", "-shm"] {
            let _ = std::fs::remove_file(with_suffix(path, ext));
        }
    }
}

/// When `account` signed out, as noted in this database for the files it couldn't clear then.
fn signed_out_at(conn: &Connection, account: &str) -> Result<Option<i64>> {
    let at: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = ?1",
            [format!("signed_out:{account}")],
            |r| r.get(0),
        )
        .optional()?;
    Ok(at.and_then(|v| v.parse().ok()))
}

fn forget_sign_out(conn: &Connection, account: &str) -> Result<()> {
    conn.execute(
        "DELETE FROM meta WHERE key = ?1",
        [format!("signed_out:{account}")],
    )?;
    Ok(())
}

/// Whether changes queued after `at` wait in this database.
fn queued_after(conn: &Connection, at: i64) -> Result<bool> {
    for (table, _) in QUEUES {
        if conn.query_row(
            &format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE queued_at > ?1)"),
            [at],
            |r| r.get(0),
        )? {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Set while a file beside this one belongs to an account that signed in later (its id).
pub(crate) const NEWER_SIGN_IN: &str = "newer_sign_in";

const STORE_ID: &str = "store_id";

impl Store {
    /// The apps' way in: open the database at `path`, never deleting one that can't be used (see
    /// the module). `last_error` then says why another file is in use.
    pub fn open_safely(path: impl AsRef<Path>) -> Result<Store> {
        let path = path.as_ref();
        let beside = format_path(path, SCHEMA_VERSION);
        let e = match Store::open(path) {
            Ok(mut store) => {
                store.main = Some(path.to_path_buf());
                store.adopt_all(path);
                return Ok(store);
            }
            Err(e) => e,
        };
        if is_damaged(&e) && set_aside(path).is_ok() {
            if let Ok(mut store) = Store::open(path) {
                store.main = Some(path.to_path_buf());
                store.note_open_problem(format!("{e}; the damaged file was kept"));
                store.adopt_all(path);
                return Ok(store);
            }
        }
        let mut store = match Store::open(&beside) {
            Err(b) if is_damaged(&b) && set_aside(&beside).is_ok() => Store::open(&beside)?,
            other => other?,
        };
        store.main = Some(path.to_path_buf());
        store.write(|tx| {
            tx.execute(
                "INSERT OR IGNORE INTO meta (key, value) VALUES (?1, lower(hex(randomblob(16))))",
                [STORE_ID],
            )?;
            Ok(())
        })?;
        store.note_open_problem(format!("{e}; the file was left as it is, using another"));
        Ok(store)
    }

    /// For when not even `open_safely` works: nothing is kept over a restart, and `last_error`
    /// says so.
    pub fn open_in_memory_instead(e: &StoreError) -> Result<Store> {
        let store = Store::open_in_memory()?;
        store.note_open_problem(format!("{e}; nothing is stored on this device"));
        Ok(store)
    }

    fn note_open_problem(&self, text: String) {
        eprintln!("[nv-store] {text}");
        *self.last_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(text);
    }

    /// Take over what was queued in the files beside `path` while it couldn't be used.
    pub(crate) fn adopt_all(&self, path: &Path) {
        for version in 1..=SCHEMA_VERSION {
            let beside = format_path(path, version);
            if !beside.exists() {
                continue;
            }
            // On an error the file stays for the next open.
            let done = match Store::open(&beside) {
                Ok(other) => self.adopt_queued(other, &beside),
                Err(e) => {
                    if is_damaged(&e) {
                        let _ = set_aside(&beside);
                    }
                    Err(e)
                }
            };
            if let Err(e) = done {
                self.note_open_problem(format!("queued changes not taken over yet: {e}"));
            }
        }
    }

    /// Sign-out: clear `account` from the app's other files too. False when one couldn't be
    /// opened. A newer app's file and another account's are left alone.
    pub(crate) fn clear_other_files(&self, main: &Path, account: Option<&str>) -> bool {
        let mut all = true;
        for path in family(main) {
            if self.path.as_ref() != Some(&path) && path.exists() {
                let done = match Store::open(&path) {
                    Ok(other) => match other.account() {
                        Ok(theirs) if theirs.is_some() && theirs.as_deref() != account => Ok(()),
                        Ok(_) => other.clear_rows(None).map(|()| {
                            if path != main {
                                remove_unused(other, &path);
                            }
                        }),
                        Err(e) => Err(e),
                    },
                    Err(StoreError::TooNew { .. }) => Ok(()),
                    Err(e) if is_damaged(&e) && set_aside(&path).is_ok() => Ok(()),
                    Err(e) => Err(e),
                };
                all &= done.is_ok();
            }
            remove_set_aside(&path);
        }
        all
    }

    /// Move the changes queued in `other` (the database at `from`) to the end of this one's
    /// queues, then delete that file. Another account's file with queued changes is left alone.
    /// What was taken is recorded with the rows, so a crash before the file is gone can't send
    /// them twice.
    fn adopt_queued(&self, other: Store, from: &Path) -> Result<()> {
        let account = other.account()?;
        let mut theirs = other.conn();
        // Holds off another process that uses the file until it is empty.
        let source = theirs.transaction_with_behavior(TransactionBehavior::Immediate)?;
        // This database's account signed out while it couldn't be opened: what it had goes now.
        if let Some(mine) = self.account()? {
            if let Some(at) = signed_out_at(&source, &mine)? {
                if !queued_after(&self.conn(), at)? {
                    self.clear_rows(None)?;
                }
                forget_sign_out(&source, &mine)?;
            }
        }
        let mine = self.account()?;
        if let (Some(m), Some(a)) = (&mine, &account) {
            if m != a {
                self.write(|tx| {
                    tx.execute(
                        "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
                        [NEWER_SIGN_IN, a],
                    )?;
                    Ok(())
                })?;
            }
        }
        // Changes from before a sign-out of their account that couldn't clear them are dropped.
        let since = match &account {
            Some(a) => signed_out_at(&self.conn(), a)?.unwrap_or(i64::MIN),
            None => i64::MIN,
        };
        let last = |table: &str| {
            source.query_row(
                &format!("SELECT COALESCE(MAX(seq), 0) FROM {table}"),
                [],
                |r| r.get::<_, i64>(0),
            )
        };
        let upto = [last("outbox")?, last("task_ops")?, last("tree_ops")?];
        if queued_after(&source, since)? {
            if account.is_none() || (mine.is_some() && mine != account) {
                source.commit()?;
                return Ok(());
            }
            let id: String = source
                .query_row("SELECT value FROM meta WHERE key = ?1", [STORE_ID], |r| {
                    r.get(0)
                })
                .optional()?
                .unwrap_or_default();
            let marker = format!("adopted:{id}");
            self.write(|tx| {
                let done: [i64; 3] = tx
                    .query_row("SELECT value FROM meta WHERE key = ?1", [&marker], |r| {
                        r.get::<_, String>(0)
                    })
                    .optional()?
                    .and_then(|v| serde_json::from_str(&v).ok())
                    .unwrap_or_default();
                if let Some(account) = &account {
                    tx.execute(
                        "INSERT OR IGNORE INTO meta (key, value) VALUES ('account', ?1)",
                        [account],
                    )?;
                }
                for ((table, columns), done) in QUEUES.iter().zip(done) {
                    let n = columns.split(',').count();
                    let mut read = source.prepare(&format!(
                        "SELECT {columns} FROM {table} WHERE seq > ?1 AND queued_at > ?2 ORDER BY seq"
                    ))?;
                    let marks = vec!["?"; n].join(", ");
                    let mut add =
                        tx.prepare(&format!("INSERT INTO {table} ({columns}) VALUES ({marks})"))?;
                    let mut rows = read.query([done, since])?;
                    while let Some(row) = rows.next()? {
                        let values = (0..n)
                            .map(|i| row.get::<_, rusqlite::types::Value>(i))
                            .collect::<rusqlite::Result<Vec<_>>>()?;
                        add.execute(rusqlite::params_from_iter(values))?;
                    }
                }
                tx.execute(
                    "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
                    params![
                        marker,
                        super::to_json(&[0, 1, 2].map(|i| upto[i].max(done[i])))?
                    ],
                )?;
                Ok(())
            })?;
        }
        for (table, _) in QUEUES {
            source.execute(&format!("DELETE FROM {table}"), [])?;
        }
        source.commit()?;
        drop(theirs);
        if let Some(a) = account.filter(|_| since != i64::MIN) {
            self.write(|tx| forget_sign_out(tx, &a))?;
        }
        // Nothing is queued in it any more: only copies of the server's data are left.
        remove_unused(other, from);
        Ok(())
    }
}

/// The tables with changes the server has not confirmed, and their columns besides `seq`.
const QUEUES: [(&str, &str); 3] = [
    ("outbox", "page_id, update_v1, queued_at"),
    ("task_ops", "workspace_id, task_id, page_id, op, queued_at"),
    ("tree_ops", "workspace_id, kind, node_id, op, queued_at"),
];
