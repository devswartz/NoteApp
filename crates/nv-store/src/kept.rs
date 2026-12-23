//! Changes an account hadn't sent when it signed out.
//!
//! They are the only copy of what someone wrote, so signing out (or someone else signing in) moves
//! them out of the database instead of deleting them: into a file of their own for that account,
//! `notivelo-<host>.kept-<account>.sqlite`. It is only opened when the same account signs in
//! again (`set_account`), which puts the changes back in the queues and deletes the file. Another
//! account never sees or sends them.
//!
//! A crash halfway loses nothing and sends nothing twice: rows are copied and committed before
//! they are deleted, and a row that is already there isn't added again.

use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};

use super::files::{self, QUEUES, STORE_ID};
use super::{Result, Store};

/// Where `account`'s changes are kept beside the database at `main`. Different accounts always get
/// different names, also where file names ignore case.
pub(crate) fn kept_path(main: &Path, account: &str) -> PathBuf {
    let mut name = main.file_stem().unwrap_or_default().to_os_string();
    name.push(".kept-");
    for b in account.bytes() {
        match b {
            b'a'..=b'z' | b'0'..=b'9' | b'-' => name.push(char::from(b).to_string()),
            _ => name.push(format!("_{b:02x}")),
        }
    }
    name.push(".sqlite");
    main.with_file_name(name)
}

/// Copy the queued rows of `from` with `after` < `queued_at` <= `upto`, and `seq` above `done`
/// per table, to the end of the queues of `to`, in order. `once`: not a row that is there already.
pub(crate) fn copy_queues(
    from: &Connection,
    to: &Transaction,
    done: [i64; 3],
    (after, upto): (i64, i64),
    once: bool,
) -> Result<()> {
    for ((table, columns), done) in QUEUES.iter().zip(done) {
        let names: Vec<&str> = columns.split(", ").collect();
        let mut read = from.prepare(&format!(
            "SELECT {columns} FROM {table}
             WHERE seq > ?1 AND queued_at > ?2 AND queued_at <= ?3 ORDER BY seq"
        ))?;
        let marks: Vec<String> = (1..=names.len()).map(|i| format!("?{i}")).collect();
        let mut sql = format!(
            "INSERT INTO {table} ({columns}) SELECT {}",
            marks.join(", ")
        );
        if once {
            let same: Vec<String> = names
                .iter()
                .zip(&marks)
                .map(|(name, mark)| format!("{name} IS {mark}"))
                .collect();
            sql += &format!(
                " WHERE NOT EXISTS (SELECT 1 FROM {table} WHERE {})",
                same.join(" AND ")
            );
        }
        let mut add = to.prepare(&sql)?;
        let mut rows = read.query(params![done, after, upto])?;
        while let Some(row) = rows.next()? {
            let values = (0..names.len())
                .map(|i| row.get::<_, rusqlite::types::Value>(i))
                .collect::<rusqlite::Result<Vec<_>>>()?;
            add.execute(rusqlite::params_from_iter(values))?;
        }
    }
    Ok(())
}

/// Copy `account`'s changes queued in `from` up to `upto` to its file beside `main`. The caller
/// deletes them from `from` afterwards.
pub(crate) fn keep(from: &Connection, main: &Path, account: &str, upto: i64) -> Result<()> {
    if !files::queued_between(from, i64::MIN, upto)? {
        return Ok(());
    }
    let path = kept_path(main, account);
    let kept = match Store::open(&path) {
        Err(e) if files::is_damaged(&e) && files::set_aside(&path).is_ok() => Store::open(&path)?,
        other => other?,
    };
    kept.write(|tx| {
        tx.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('account', ?1)",
            [account],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO meta (key, value) VALUES (?1, lower(hex(randomblob(16))))",
            [STORE_ID],
        )?;
        copy_queues(from, tx, [0; 3], (i64::MIN, upto), true)
    })
}

impl Store {
    /// The file other files' names are made from; none for a store in memory.
    fn base(&self) -> Option<&Path> {
        self.main.as_deref().or(self.path.as_deref())
    }

    /// Copy what this database has queued for `account` to its file. A store in memory has no
    /// place to keep anything.
    pub(crate) fn keep_queued(&self, account: &str) -> Result<()> {
        match self.base() {
            Some(main) => keep(&self.conn(), main, account, i64::MAX),
            None => Ok(()),
        }
    }

    /// `account` signed in: put its kept changes back in the queues, then delete their file. On an
    /// error the file stays for the next sign-in or start.
    pub(crate) fn take_kept(&self, account: &str) -> Result<()> {
        let Some(path) = self.base().map(|m| kept_path(m, account)) else {
            return Ok(());
        };
        if !path.exists() {
            return Ok(());
        }
        let kept = Store::open(&path)?;
        if kept.account()?.as_deref() != Some(account) {
            return Ok(());
        }
        let mut theirs = kept.conn();
        let source = theirs.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id: String = source
            .query_row("SELECT value FROM meta WHERE key = ?1", [STORE_ID], |r| {
                r.get(0)
            })
            .optional()?
            .unwrap_or_default();
        // How far this file was taken, stored with the rows: a crash before they are gone from the
        // file must not send them again.
        let marker = format!("adopted:{id}");
        let upto = files::last_queued(&source)?;
        self.write(|tx| {
            let done = files::adopted(tx, &marker)?;
            copy_queues(&source, tx, done, (i64::MIN, i64::MAX), true)?;
            files::set_adopted(tx, &marker, [0, 1, 2].map(|i| upto[i].max(done[i])))
        })?;
        // Creates the server refused are tried once more, as when the app starts (`refused.rs`): the
        // tree they were shown in is gone.
        let _ = self.retry_refused(true);
        for (table, _) in QUEUES {
            source.execute(&format!("DELETE FROM {table}"), [])?;
        }
        source.commit()?;
        drop(theirs);
        files::remove_unused(kept, &path);
        if !path.exists() {
            self.write(|tx| {
                tx.execute("DELETE FROM meta WHERE key = ?1", [&marker])?;
                Ok(())
            })?;
        }
        Ok(())
    }

    /// Delete what is kept for `account` (the account itself is gone).
    pub(crate) fn drop_kept(&self, account: &str) {
        let Some(path) = self.base().map(|m| kept_path(m, account)) else {
            return;
        };
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(files::with_suffix(&path, ext));
        }
        files::remove_set_aside(&path);
    }
}
