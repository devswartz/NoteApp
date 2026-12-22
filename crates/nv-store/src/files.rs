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

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, ErrorCode, OpenFlags, OptionalExtension, TransactionBehavior};

use super::{now_ms, schema_version, Result, Store, StoreError, BUSY_TIMEOUT, SCHEMA_VERSION};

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
        conn.busy_timeout(BUSY_TIMEOUT)?;
        Ok(schema_version(&conn)?)
    };
    match read() {
        Ok(version) => Ok(Some(version)),
        Err(e) if is_damaged(&e) => Err(e),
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

/// Rename a damaged database out of the way. The write-ahead log goes first: SQLite would delete
/// one it finds beside a new, empty database, and it can hold the newest edits.
fn set_aside(path: &Path) -> std::io::Result<()> {
    let aside = with_suffix(path, &format!(".damaged-{}", now_ms()));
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
    Ok(())
}

/// Delete what `set_aside` kept of `path` (sign-out).
pub(crate) fn remove_set_aside(path: &Path) {
    let (Some(dir), Some(name)) = (path.parent(), path.file_name()) else {
        return;
    };
    let prefix = format!("{}.damaged-", name.to_string_lossy());
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if entry.file_name().to_string_lossy().starts_with(&prefix) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

const STORE_ID: &str = "store_id";

impl Store {
    /// The apps' way in: open the database at `path`, never deleting one that can't be used (see
    /// the module). `last_error` then says why another file is in use.
    pub fn open_safely(path: impl AsRef<Path>) -> Result<Store> {
        let path = path.as_ref();
        let beside = format_path(path, SCHEMA_VERSION);
        let e = match Store::open(path) {
            Ok(store) => {
                store.adopt_all(path);
                return Ok(store);
            }
            Err(e) => e,
        };
        if is_damaged(&e) && set_aside(path).is_ok() {
            if let Ok(store) = Store::open(path) {
                store.note_open_problem(format!("{e}; the damaged file was kept"));
                store.adopt_all(path);
                return Ok(store);
            }
        }
        let store = match Store::open(&beside) {
            Err(b) if is_damaged(&b) && set_aside(&beside).is_ok() => Store::open(&beside)?,
            other => other?,
        };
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

    fn note_open_problem(&self, text: String) {
        eprintln!("[nv-store] {text}");
        *self.last_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(text);
    }

    /// Take over what was queued in the files beside `path` while it couldn't be used.
    fn adopt_all(&self, path: &Path) {
        for version in 1..=SCHEMA_VERSION {
            let beside = format_path(path, version);
            if beside.exists() {
                // On an error the file stays for the next open.
                if let Err(e) = self.adopt_queued(&beside) {
                    self.note_open_problem(format!("queued changes not taken over yet: {e}"));
                }
            }
        }
    }

    /// Move the changes queued in the database at `from` to the end of this one's queues, then
    /// delete that file. Another account's file with queued changes is left alone. What was taken
    /// is recorded with the rows, so a crash before the file is gone can't send them twice.
    fn adopt_queued(&self, from: &Path) -> Result<()> {
        let other = Store::open(from)?;
        let account = other.account()?;
        let mut theirs = other.conn();
        // Holds off another process that uses the file until it is empty.
        let source = theirs.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let last = |table: &str| {
            source.query_row(
                &format!("SELECT COALESCE(MAX(seq), 0) FROM {table}"),
                [],
                |r| r.get::<_, i64>(0),
            )
        };
        let upto = [last("outbox")?, last("task_ops")?, last("tree_ops")?];
        if upto != [0, 0, 0] {
            let mine = self.account()?;
            if account.is_none() || mine.as_ref().is_some_and(|m| Some(m) != account.as_ref()) {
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
                        "SELECT {columns} FROM {table} WHERE seq > ?1 ORDER BY seq"
                    ))?;
                    let marks = vec!["?"; n].join(", ");
                    let mut add =
                        tx.prepare(&format!("INSERT INTO {table} ({columns}) VALUES ({marks})"))?;
                    let mut rows = read.query([done])?;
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
            for (table, _) in QUEUES {
                source.execute(&format!("DELETE FROM {table}"), [])?;
            }
        }
        source.commit()?;
        drop(theirs);
        drop(other);
        // Nothing is queued in it any more: only copies of the server's data are left. The main
        // file goes first; while another process has it open (Windows), all of it stays.
        if std::fs::remove_file(from).is_ok() {
            for ext in ["-wal", "-shm"] {
                let _ = std::fs::remove_file(with_suffix(from, ext));
            }
        }
        Ok(())
    }
}

/// The tables with changes the server has not confirmed, and their columns besides `seq`.
const QUEUES: [(&str, &str); 3] = [
    ("outbox", "page_id, update_v1, queued_at"),
    ("task_ops", "workspace_id, task_id, page_id, op, queued_at"),
    ("tree_ops", "workspace_id, kind, node_id, op, queued_at"),
];
