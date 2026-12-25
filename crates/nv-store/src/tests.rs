use super::*;

use std::path::PathBuf;

/// A fresh database path, removed (with its WAL files) when dropped.
struct TempDb(PathBuf);
impl TempDb {
    fn new(name: &str) -> TempDb {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        TempDb(
            std::env::temp_dir().join(format!("nv-store-{name}-{}-{nanos}.db", std::process::id())),
        )
    }
}
impl Drop for TempDb {
    fn drop(&mut self) {
        for ext in ["", "-wal", "-shm"] {
            let _ = std::fs::remove_file(format!("{}{ext}", self.0.display()));
        }
    }
}

fn workspace(id: &str) -> Workspace {
    Workspace {
        id: id.into(),
        name: format!("Space {id}"),
        role: "owner".into(),
        created_at: "2026-01-01".into(),
    }
}

fn page(id: &str, locked: bool) -> PageMeta {
    PageMeta {
        id: id.into(),
        section_id: "s1".into(),
        title: format!("Page {id}"),
        icon: None,
        kind: "canvas".into(),
        position: 1.0,
        updated_at: "2026-11-01".into(),
        updated_by: None,
        locked,
    }
}

fn tree(pages: Vec<PageMeta>) -> Tree {
    Tree {
        notebooks: vec![Notebook {
            id: "n1".into(),
            workspace_id: "w1".into(),
            name: "Notes".into(),
            color: "#336699".into(),
            visibility: "shared".into(),
            created_by: "u1".into(),
            position: 1.0,
        }],
        sections: vec![Section {
            id: "s1".into(),
            notebook_id: "n1".into(),
            parent_id: None,
            name: "General".into(),
            color: "#996633".into(),
            position: 1.0,
            default_template_id: None,
            no_default_template: false,
        }],
        pages,
        trashed_pages: vec![],
    }
}

fn task(id: &str, locked: bool) -> Task {
    Task {
        id: id.into(),
        workspace_id: "w1".into(),
        title: if locked {
            String::new()
        } else {
            format!("Task {id}")
        },
        description: String::new(),
        status: "open".into(),
        priority: 4,
        due_date: Some("2026-11-30".into()),
        due_time: None,
        recurrence: None,
        reminder_at: None,
        assignee_id: None,
        assigned_by: None,
        completed_by: None,
        created_by: "u1".into(),
        page_id: Some("p1".into()),
        parent_id: None,
        team_id: None,
        audience: None,
        tag_ids: vec!["t1".into()],
        checklist: Some(nv_api::Checklist { done: 1, total: 2 }),
        completed_at: None,
        created_at: "2026-11-01".into(),
        updated_at: "2026-11-02".into(),
        locked,
        box_id: None,
        has_notes: false,
        copied_from: None,
    }
}

thread_local! {
    /// How long this thread's stores wait for a lock.
    pub(crate) static BUSY: std::cell::Cell<std::time::Duration> =
        const { std::cell::Cell::new(std::time::Duration::from_millis(300)) };
}

#[test]
fn empty_store_has_nothing() {
    let s = Store::open_in_memory().unwrap();
    assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
    assert_eq!(s.workspaces().unwrap(), None);
    assert_eq!(s.tree("w1").unwrap(), None);
    assert_eq!(s.tasks("w1").unwrap(), None);
    assert_eq!(s.page_doc("p1").unwrap(), None);
    assert_eq!(s.account().unwrap(), None);
}

#[test]
fn round_trips() {
    let s = Store::open_in_memory().unwrap();
    let ws = vec![workspace("w2"), workspace("w1")];
    s.put_workspaces(&ws).unwrap();
    assert_eq!(s.workspaces().unwrap(), Some(ws));
    s.put_workspaces(&[]).unwrap();
    assert_eq!(s.workspaces().unwrap(), Some(vec![]), "stored, but empty");

    s.put_workspaces(&[workspace("w1")]).unwrap();
    let t = tree(vec![page("p2", false), page("p1", false)]);
    s.put_tree("w1", &t).unwrap();
    assert_eq!(s.tree("w1").unwrap(), Some(t));
    assert!(s.stored_at("tree", "w1").unwrap().is_some());
    assert_eq!(s.tree("w2").unwrap(), None);

    let tasks = vec![task("b", false), task("a", true)];
    s.put_tasks("w1", &tasks).unwrap();
    assert_eq!(s.tasks("w1").unwrap(), Some(tasks));
    s.put_tasks("w1", &[task("c", false)]).unwrap();
    assert_eq!(s.tasks("w1").unwrap().unwrap().len(), 1, "replaced");

    let before = now_ms();
    assert!(s.put_page_doc("p1", &[1, 2, 3]).unwrap());
    let doc = s.page_doc("p1").unwrap().unwrap();
    assert_eq!(doc.doc, [1, 2, 3]);
    assert!(doc.stored_at >= before);
    assert!(s.put_page_doc("p1", &[4]).unwrap());
    assert_eq!(s.page_doc("p1").unwrap().unwrap().doc, [4]);
    s.forget_page("p1").unwrap();
    assert_eq!(s.page_doc("p1").unwrap(), None);
}

#[test]
fn survives_reopening() {
    let db = TempDb::new("reopen");
    {
        let s = Store::open(&db.0).unwrap();
        s.put_workspaces(&[workspace("w1")]).unwrap();
        s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
        s.put_page_doc("p1", b"doc").unwrap();
        s.set_account("u1").unwrap();
    }
    let s = Store::open(&db.0).unwrap();
    assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
    assert_eq!(s.workspaces().unwrap().unwrap()[0].id, "w1");
    assert_eq!(s.tree("w1").unwrap().unwrap().pages[0].id, "p1");
    assert_eq!(s.page_doc("p1").unwrap().unwrap().doc, b"doc");
    assert_eq!(s.account().unwrap().as_deref(), Some("u1"));
}

#[test]
fn migrates_an_unversioned_database_and_refuses_a_newer_one() {
    let db = TempDb::new("migrate");
    {
        // A database from before the schema existed: only a meta table, no version.
        let c = Connection::open(&db.0).unwrap();
        c.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .unwrap();
        assert_eq!(schema_version(&c).unwrap(), 0);
    }
    {
        let s = Store::open(&db.0).unwrap();
        assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
        s.put_workspaces(&[workspace("w1")]).unwrap();
    }
    {
        let c = Connection::open(&db.0).unwrap();
        c.execute(
            "UPDATE meta SET value = ?1 WHERE key = 'schema_version'",
            [(SCHEMA_VERSION + 1).to_string()],
        )
        .unwrap();
    }
    match Store::open(&db.0) {
        Err(StoreError::TooNew { found, supported }) => {
            assert_eq!((found, supported), (SCHEMA_VERSION + 1, SCHEMA_VERSION));
        }
        other => panic!("expected TooNew, got {:?}", other.map(|_| ())),
    }
    assert_eq!(
        UPGRADES.len(),
        SCHEMA_VERSION as usize,
        "one upgrade per version"
    );
}

/// A fresh folder for a store and the files beside it, removed when dropped.
struct TempDir(PathBuf);
impl TempDir {
    fn new(name: &str) -> TempDir {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir =
            std::env::temp_dir().join(format!("nv-store-{name}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        TempDir(dir)
    }
    fn db(&self) -> PathBuf {
        self.0.join("notivelo-host.sqlite")
    }
    fn beside(&self) -> PathBuf {
        self.0
            .join(format!("notivelo-host.v{SCHEMA_VERSION}.sqlite"))
    }
    fn damaged(&self) -> Vec<PathBuf> {
        let mut v: Vec<PathBuf> = std::fs::read_dir(&self.0)
            .unwrap()
            .map(|e| e.unwrap().path())
            .filter(|p| p.to_string_lossy().contains(".damaged-"))
            .collect();
        v.sort();
        v
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Sign `account` in and queue one of each kind of change.
fn queue_changes(s: &Store, account: &str, edit: &[u8]) {
    s.set_account(account).unwrap();
    s.put_workspaces(&[workspace("w1")]).unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
    assert!(s.queue_updates("p1", &[edit.to_vec()]).unwrap().is_some());
    s.write(|tx| {
        tx.execute("INSERT INTO task_ops (workspace_id, task_id, op, queued_at) VALUES ('w1', 't1', '{\"op\":\"delete\"}', 1)", [])?;
        tx.execute("INSERT INTO tree_ops (workspace_id, kind, node_id, op, queued_at) VALUES ('w1', 'page', 'p1', '{\"op\":\"update\",\"patch\":{}}', 1)", [])?;
        Ok(())
    })
    .unwrap();
}

fn edits(s: &Store) -> Vec<Vec<u8>> {
    let q = s.queued_updates("p1").unwrap();
    q.into_iter().map(|(_, u)| u).collect()
}

fn count(s: &Store, table: &str) -> i64 {
    s.conn()
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

fn set_version(path: &Path, version: u32) {
    let c = Connection::open(path).unwrap();
    c.execute(
        "UPDATE meta SET value = ?1 WHERE key = 'schema_version'",
        [version.to_string()],
    )
    .unwrap();
}

/// The main database and its write-ahead log (looking may leave an empty one), with their bytes.
fn main_files(dir: &TempDir) -> Vec<(PathBuf, Vec<u8>)> {
    ["", "-wal"]
        .iter()
        .map(|ext| PathBuf::from(format!("{}{ext}", dir.db().display())))
        .filter(|p| p.exists())
        .map(|p| (p.clone(), std::fs::read(&p).unwrap()))
        .filter(|(_, bytes)| !bytes.is_empty())
        .collect()
}

#[test]
fn a_newer_apps_database_and_its_unsent_edits_are_left_alone() {
    let dir = TempDir::new("newer");
    queue_changes(&Store::open(dir.db()).unwrap(), "u1", b"newer app's edit");
    set_version(&dir.db(), SCHEMA_VERSION + 1);
    let before = main_files(&dir);

    for _ in 0..2 {
        let s = Store::open_safely(dir.db()).unwrap();
        assert!(s.last_error().unwrap().contains("schema version"));
        assert!(main_files(&dir) == before, "not a byte changed");
        s.set_account("u1").unwrap();
    }
    // The older build still keeps its own offline edits, over a restart too.
    queue_changes(
        &Store::open_safely(dir.db()).unwrap(),
        "u1",
        b"older app's edit",
    );
    assert_eq!(
        edits(&Store::open_safely(dir.db()).unwrap()),
        [b"older app's edit"]
    );
    assert!(main_files(&dir) == before);
    // Signing out of the older build doesn't reach the newer app's file either.
    let s = Store::open_safely(dir.db()).unwrap();
    s.clear().unwrap();
    assert!(main_files(&dir) == before);
}

#[test]
fn edits_still_in_the_write_ahead_log_of_a_newer_database_are_left_alone() {
    let dir = TempDir::new("newer-wal");
    let live = Store::open(dir.db()).unwrap();
    queue_changes(&live, "u1", b"in the log");
    live.write(|tx| {
        tx.execute(
            "UPDATE meta SET value = ?1 WHERE key = 'schema_version'",
            [(SCHEMA_VERSION + 1).to_string()],
        )?;
        Ok(())
    })
    .unwrap();
    // As a crash leaves it: a copy of the database and its log, not checkpointed.
    let crashed = TempDir::new("newer-wal-copy");
    for (p, bytes) in main_files(&dir) {
        std::fs::write(crashed.0.join(p.file_name().unwrap()), bytes).unwrap();
    }
    let before = main_files(&crashed);
    assert_eq!(before.len(), 2);
    drop(Store::open_safely(crashed.db()).unwrap());
    assert!(main_files(&crashed) == before);
}

#[test]
fn edits_made_beside_an_unusable_file_are_taken_over_once_when_it_opens_again() {
    let dir = TempDir::new("adopt");
    queue_changes(&Store::open(dir.db()).unwrap(), "u1", b"first");
    set_version(&dir.db(), SCHEMA_VERSION + 1);
    queue_changes(&Store::open_safely(dir.db()).unwrap(), "u1", b"second");
    assert!(dir.beside().exists());
    let copy = std::fs::read(dir.beside()).unwrap();
    set_version(&dir.db(), SCHEMA_VERSION); // a build that knows the main file's format

    for _ in 0..2 {
        let s = Store::open_safely(dir.db()).unwrap();
        assert_eq!(s.last_error(), None);
        assert_eq!(edits(&s), [b"first".to_vec(), b"second".to_vec()]);
        assert_eq!((count(&s, "task_ops"), count(&s, "tree_ops")), (2, 2));
        assert!(!dir.beside().exists());
        drop(s);
        // As if the app had been killed after taking them over, before the file was gone.
        std::fs::write(dir.beside(), &copy).unwrap();
    }
}

#[test]
fn another_accounts_edits_beside_the_file_are_kept_for_it() {
    let dir = TempDir::new("adopt-other");
    Store::open(dir.db()).unwrap().set_account("u1").unwrap();
    queue_changes(&Store::open(dir.beside()).unwrap(), "u2", b"theirs");
    let s = Store::open_safely(dir.db()).unwrap();
    assert_eq!(edits(&s), Vec::<Vec<u8>>::new());
    assert!(dir.beside().exists());
    s.set_account("u2").unwrap();
    drop(s);
    assert_eq!(edits(&Store::open_safely(dir.db()).unwrap()), [b"theirs"]);
}

#[test]
fn a_file_that_cannot_be_opened_now_is_kept() {
    let dir = TempDir::new("busy");
    queue_changes(&Store::open(dir.db()).unwrap(), "u1", b"mine");
    let lock = Connection::open(dir.db()).unwrap();
    lock.query_row("PRAGMA journal_mode = DELETE", [], |_| Ok(()))
        .unwrap();
    lock.execute_batch("BEGIN EXCLUSIVE").unwrap();
    let s = Store::open_safely(dir.db()).unwrap();
    assert!(s.last_error().is_some());
    assert_eq!(edits(&s), Vec::<Vec<u8>>::new());
    drop(s);
    lock.execute_batch("ROLLBACK").unwrap();
    drop(lock);
    assert_eq!(edits(&Store::open_safely(dir.db()).unwrap()), [b"mine"]);
}

#[test]
fn a_damaged_file_is_set_aside_with_its_log_until_sign_out() {
    let dir = TempDir::new("damaged");
    let wal = PathBuf::from(format!("{}-wal", dir.db().display()));
    std::fs::write(dir.db(), [0xAB; 4096]).unwrap();
    std::fs::write(&wal, b"the log").unwrap();
    assert!(Store::open(dir.db()).is_err());
    let s = Store::open_safely(dir.db()).unwrap();
    s.put_workspaces(&[workspace("w1")]).unwrap();
    assert_eq!(s.workspaces().unwrap().unwrap().len(), 1);
    let kept = dir.damaged();
    assert_eq!(kept.len(), 2);
    assert_eq!(std::fs::read(&kept[0]).unwrap(), [0xAB; 4096]);
    assert_eq!(std::fs::read(&kept[1]).unwrap(), b"the log");
    drop(s);
    let s = Store::open_safely(dir.db()).unwrap();
    assert_eq!(s.workspaces().unwrap().unwrap().len(), 1);
    assert_eq!(dir.damaged().len(), 2);
    s.clear().unwrap();
    assert_eq!(dir.damaged().len(), 0);
}

/// Hold the main file so that `open_safely` can't use it, as another process would.
fn lock_main(dir: &TempDir) -> Connection {
    let lock = Connection::open(dir.db()).unwrap();
    lock.query_row("PRAGMA journal_mode = DELETE", [], |_| Ok(()))
        .unwrap();
    lock.execute_batch("BEGIN EXCLUSIVE").unwrap();
    lock
}

fn holds(path: &Path, text: &[u8]) -> bool {
    ["", "-wal"].iter().any(|ext| {
        std::fs::read(format!("{}{ext}", path.display()))
            .is_ok_and(|b| b.windows(text.len()).any(|w| w == text))
    })
}

#[test]
fn signing_out_while_the_file_is_busy_clears_it_when_it_opens_again() {
    let dir = TempDir::new("signout-busy");
    queue_changes(&Store::open(dir.db()).unwrap(), "u1", b"signed-out edit");
    let lock = lock_main(&dir);
    let s = Store::open_safely(dir.db()).unwrap();
    s.set_account("u1").unwrap();
    s.clear().unwrap();
    drop(s);
    lock.execute_batch("ROLLBACK").unwrap();
    drop(lock);

    let s = Store::open_safely(dir.db()).unwrap();
    assert_eq!(s.account().unwrap(), None);
    assert_eq!(s.workspaces().unwrap(), None);
    assert_eq!(count(&s, "outbox"), 0);
    assert!(!holds(&dir.db(), b"signed-out edit"));
    // Only once: what is stored after a new sign-in stays, and so does the edit that waited for it.
    queue_changes(&s, "u1", b"new");
    drop(s);
    assert_eq!(
        edits(&Store::open_safely(dir.db()).unwrap()),
        [b"signed-out edit".to_vec(), b"new".to_vec()]
    );
}

#[test]
fn signing_out_beside_the_file_clears_the_file_too() {
    let dir = TempDir::new("signout-beside");
    queue_changes(&Store::open(dir.db()).unwrap(), "u1", b"signed-out edit");
    let lock = lock_main(&dir);
    let s = Store::open_safely(dir.db()).unwrap();
    s.set_account("u1").unwrap();
    lock.execute_batch("ROLLBACK").unwrap();
    drop(lock);
    s.clear().unwrap();
    assert!(!holds(&dir.db(), b"signed-out edit"));
}

#[test]
fn signing_out_leaves_no_edits_or_damaged_copies_beside_the_file() {
    let dir = TempDir::new("signout-files");
    let s = Store::open_safely(dir.db()).unwrap();
    s.set_account("u1").unwrap();
    // Queued by another process of the app that couldn't use the main file.
    queue_changes(
        &Store::open(dir.beside()).unwrap(),
        "u1",
        b"signed-out edit",
    );
    let copy = PathBuf::from(format!("{}.damaged-1", dir.beside().display()));
    std::fs::write(copy, b"old").unwrap();
    s.clear().unwrap();
    assert!(!dir.beside().exists());
    assert_eq!(dir.damaged(), Vec::<PathBuf>::new());
    drop(s);
    assert_eq!(count(&Store::open_safely(dir.db()).unwrap(), "outbox"), 0);
}

#[test]
fn signing_out_keeps_another_accounts_edits_beside_the_file() {
    let dir = TempDir::new("signout-other");
    let s = Store::open_safely(dir.db()).unwrap();
    s.set_account("u1").unwrap();
    queue_changes(&Store::open(dir.beside()).unwrap(), "u2", b"theirs");
    s.clear().unwrap();
    // Their own sign-in brings them back, without another start of the app.
    s.set_account("u2").unwrap();
    assert_eq!(edits(&s), [b"theirs"]);
    assert!(!dir.beside().exists());
}

#[test]
fn edits_left_by_a_signed_out_account_wait_for_its_sign_in_and_newer_ones_are_queued() {
    let dir = TempDir::new("signout-side-busy");
    let s = Store::open_safely(dir.db()).unwrap();
    s.set_account("u1").unwrap();
    let beside = Store::open(dir.beside()).unwrap();
    queue_changes(&beside, "u1", b"before");
    drop(beside);
    let lock = Connection::open(dir.beside()).unwrap();
    lock.query_row("PRAGMA journal_mode = DELETE", [], |_| Ok(()))
        .unwrap();
    lock.execute_batch("BEGIN EXCLUSIVE").unwrap();
    s.clear().unwrap();
    lock.execute_batch("ROLLBACK").unwrap();
    drop((lock, s));
    std::thread::sleep(std::time::Duration::from_millis(5));
    let beside = Store::open(dir.beside()).unwrap();
    beside.queue_updates("p1", &[b"after".to_vec()]).unwrap();
    drop(beside);
    let s = Store::open_safely(dir.db()).unwrap();
    assert_eq!(edits(&s), [b"after"]);
    assert_eq!(count(&s, "task_ops"), 0);
    assert!(!dir.beside().exists());
    s.set_account("u1").unwrap();
    assert_eq!(edits(&s), [b"after".to_vec(), b"before".to_vec()]);
    assert_eq!(count(&s, "task_ops"), 1);
}

/// Someone else signed in while the main file was busy: until the core knows who it is, the
/// main file's data is not to be shown, on later starts too.
#[test]
fn a_newer_sign_in_beside_the_file_puts_its_account_in_doubt() {
    let dir = TempDir::new("doubt");
    Store::open(dir.db()).unwrap().set_account("u1").unwrap();
    Store::open(dir.beside())
        .unwrap()
        .set_account("u2")
        .unwrap();
    for _ in 0..2 {
        assert!(Store::open_safely(dir.db()).unwrap().account_in_doubt());
        assert!(!dir.beside().exists());
    }
    let s = Store::open_safely(dir.db()).unwrap();
    s.set_account("u1").unwrap();
    assert!(!s.account_in_doubt());
}

/// A removed file another process still writes to would take that process's edits with it. (On
/// Windows an open file can't be removed anyway.)
#[test]
fn a_file_another_process_still_uses_is_emptied_but_kept() {
    let dir = TempDir::new("in-use");
    Store::open(dir.db()).unwrap().set_account("u1").unwrap();
    let other = Store::open(dir.beside()).unwrap();
    queue_changes(&other, "u1", b"one");
    let s = Store::open_safely(dir.db()).unwrap();
    assert_eq!(edits(&s), [b"one"]);
    assert!(dir.beside().exists());
    assert!(other
        .queue_updates("p1", &[b"two".to_vec()])
        .unwrap()
        .is_some());
    drop((s, other));
    let s = Store::open_safely(dir.db()).unwrap();
    assert_eq!(edits(&s), [b"one".to_vec(), b"two".to_vec()]);
    assert!(!dir.beside().exists());
}

#[test]
fn a_damaged_file_beside_the_main_one_is_set_aside() {
    let dir = TempDir::new("beside-damaged");
    Store::open(dir.db()).unwrap();
    std::fs::write(dir.beside(), [0xAB; 4096]).unwrap();
    drop(Store::open_safely(dir.db()).unwrap());
    assert!(!dir.beside().exists());
    assert_eq!(
        dir.damaged().len(),
        1,
        "kept, its edits may be saved by hand"
    );
    assert_eq!(Store::open_safely(dir.db()).unwrap().last_error(), None);
}

#[test]
fn damaged_copies_do_not_pile_up() {
    let dir = TempDir::new("pile");
    for i in 0..12u8 {
        std::fs::write(dir.db(), [0xA0 + i; 4096]).unwrap();
        drop(Store::open_safely(dir.db()).unwrap());
        std::thread::sleep(std::time::Duration::from_millis(3));
    }
    let kept = dir.damaged();
    assert_eq!(kept.len(), files::MAX_SET_ASIDE);
    // The first one (most likely to hold edits) and the newest.
    assert_eq!(std::fs::read(&kept[0]).unwrap()[0], 0xA0);
    assert_eq!(std::fs::read(kept.last().unwrap()).unwrap()[0], 0xA0 + 11);
}

#[test]
fn two_processes_can_create_the_database_at_once() {
    for _ in 0..10 {
        let dir = TempDir::new("create");
        let start = std::sync::Barrier::new(4);
        std::thread::scope(|t| {
            for _ in 0..4 {
                t.spawn(|| {
                    // Four creations in a row can take longer than the short wait on a busy disk.
                    BUSY.set(super::BUSY_TIMEOUT);
                    start.wait();
                    let s = Store::open_safely(dir.db()).unwrap();
                    assert_eq!(s.last_error(), None);
                });
            }
        });
        assert!(!dir.beside().exists());
    }
}

/// Apps already released delete a database newer than schema 5 under the name the apps pass in.
/// If this fails you raised `SCHEMA_VERSION`: read the rule there, give the new format its own
/// file name with the one-time move, and make this test check that instead.
#[test]
fn a_new_format_needs_a_new_file_name() {
    assert_eq!(LAST_SHARED_FORMAT, 5, "fixed by the apps already released");
    const { assert!(SCHEMA_VERSION <= LAST_SHARED_FORMAT) };
    let path = files::format_path(Path::new("notivelo-host.sqlite"), 6);
    assert_eq!(path, Path::new("notivelo-host.v6.sqlite"));
}

#[test]
fn locked_pages_are_never_stored() {
    let s = Store::open_in_memory().unwrap();
    s.put_workspaces(&[workspace("w1")]).unwrap();
    // No tree has shown the page yet: it might be locked, so it isn't stored.
    assert!(!s.put_page_doc("p1", b"early").unwrap());
    assert_eq!(s.page_doc("p1").unwrap(), None);
    assert_eq!(s.queue_updates("p1", &[b"edit".to_vec()]).unwrap(), None);
    s.put_tree("w1", &tree(vec![page("p1", false), page("p2", false)]))
        .unwrap();
    assert!(s.put_page_doc("p1", b"early").unwrap());
    assert!(s.put_page_doc("p2", b"secret").unwrap());
    assert!(s
        .queue_updates("p2", &[b"edit".to_vec()])
        .unwrap()
        .is_some());

    // p2 is locked now: its copy goes, and it can't be stored again.
    s.put_tree("w1", &tree(vec![page("p1", false), page("p2", true)]))
        .unwrap();
    assert!(s.is_locked("p2").unwrap());
    assert_eq!(s.page_doc("p2").unwrap(), None);
    assert!(
        s.queued_updates("p2").unwrap().is_empty(),
        "queued edits go too"
    );
    assert!(!s.put_page_doc("p2", b"secret").unwrap());
    assert_eq!(s.queue_updates("p2", &[b"edit".to_vec()]).unwrap(), None);
    assert_eq!(s.page_doc("p2").unwrap(), None);
    assert_eq!(s.page_doc("p1").unwrap().unwrap().doc, b"early");

    // Unlocked again: it may be stored.
    s.put_tree("w1", &tree(vec![page("p1", false), page("p2", false)]))
        .unwrap();
    assert!(!s.is_locked("p2").unwrap());
    assert!(s.put_page_doc("p2", b"open").unwrap());
}

#[test]
fn a_locked_page_in_another_workspace_is_dropped_too() {
    let s = Store::open_in_memory().unwrap();
    s.put_workspaces(&[workspace("w1"), workspace("w2")])
        .unwrap();
    // Stored as a page of w1, then a tree of w2 shows it locked.
    s.put_tree("w1", &tree(vec![page("p9", false)])).unwrap();
    assert!(s.put_page_doc("p9", b"secret").unwrap());
    s.put_tree("w2", &tree(vec![page("p9", true)])).unwrap();
    assert_eq!(s.page_doc("p9").unwrap(), None);
}

#[test]
fn pages_gone_from_the_tree_and_workspaces_gone_are_pruned() {
    let s = Store::open_in_memory().unwrap();
    s.put_workspaces(&[workspace("w1"), workspace("w2")])
        .unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false), page("p2", false)]))
        .unwrap();
    s.put_tree("w2", &tree(vec![page("q1", false)])).unwrap();
    s.put_tasks("w2", &[task("t", false)]).unwrap();
    for p in ["p1", "p2", "q1"] {
        assert!(s.put_page_doc(p, b"x").unwrap());
    }
    assert!(!s.put_page_doc("loose", b"x").unwrap(), "in no tree");

    s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
    assert!(s.page_doc("p1").unwrap().is_some());
    assert_eq!(s.page_doc("p2").unwrap(), None, "no longer in w1's tree");
    assert!(s.page_doc("q1").unwrap().is_some(), "another workspace's");

    s.put_workspaces(&[workspace("w1")]).unwrap();
    assert_eq!(s.tree("w2").unwrap(), None);
    assert_eq!(s.tasks("w2").unwrap(), None);
    assert_eq!(s.page_doc("q1").unwrap(), None);
}

#[test]
fn one_task_is_replaced_in_place_or_added_last() {
    let s = Store::open_in_memory().unwrap();
    s.put_tasks("w1", &[task("a", false), task("b", false)])
        .unwrap();
    let mut a = task("a", false);
    a.status = "done".into();
    s.put_task(&a).unwrap();
    s.put_task(&task("c", false)).unwrap();
    let got = s.tasks("w1").unwrap().unwrap();
    assert_eq!(
        got.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
        ["a", "b", "c"]
    );
    assert_eq!(got[0].status, "done");
}

#[test]
fn locked_tasks_are_kept_as_sent() {
    let s = Store::open_in_memory().unwrap();
    s.put_tasks("w1", &[task("a", true)]).unwrap();
    let got = s.tasks("w1").unwrap().unwrap();
    assert!(got[0].locked);
    assert_eq!(got[0].title, "");
}

#[test]
fn clear_drops_everything() {
    let db = TempDb::new("clear");
    let s = Store::open(&db.0).unwrap();
    s.set_account("u1").unwrap();
    s.put_workspaces(&[workspace("w1")]).unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
    s.put_tasks("w1", &[task("a", false)]).unwrap();
    s.put_page_doc("p1", b"doc").unwrap();
    s.queue_updates("p1", &[b"edit".to_vec()]).unwrap().unwrap();
    s.clear().unwrap();
    assert!(s.queued_pages().unwrap().is_empty());
    assert_eq!(s.workspaces().unwrap(), None);
    assert_eq!(s.tree("w1").unwrap(), None);
    assert_eq!(s.tasks("w1").unwrap(), None);
    assert_eq!(s.page_doc("p1").unwrap(), None);
    assert_eq!(s.account().unwrap(), None);
    assert!(!s.is_locked("p1").unwrap());
    assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
    drop(s);
    let s = Store::open(&db.0).unwrap();
    assert_eq!(s.workspaces().unwrap(), None);
}

#[test]
fn another_account_clears_the_store() {
    let s = Store::open_in_memory().unwrap();
    assert!(!s.set_account("u1").unwrap());
    s.put_workspaces(&[workspace("w1")]).unwrap();
    assert!(!s.set_account("u1").unwrap());
    assert!(s.workspaces().unwrap().is_some());
    assert!(s.set_account("u2").unwrap());
    assert_eq!(s.workspaces().unwrap(), None);
    assert_eq!(s.account().unwrap().as_deref(), Some("u2"));
}

#[test]
fn shared_between_threads() {
    let s = std::sync::Arc::new(Store::open_in_memory().unwrap());
    let pages = (0..4)
        .flat_map(|i| (0..10).map(move |j| page(&format!("p{i}-{j}"), false)))
        .collect();
    s.put_tree("w1", &tree(pages)).unwrap();
    let handles: Vec<_> = (0..4)
        .map(|i| {
            let s = s.clone();
            std::thread::spawn(move || {
                for j in 0..10 {
                    assert!(s
                        .put_page_doc(&format!("p{i}-{j}"), &[i as u8, j as u8])
                        .unwrap());
                }
            })
        })
        .collect();
    for h in handles {
        h.join().unwrap();
    }
    assert_eq!(s.page_doc("p3-9").unwrap().unwrap().doc, [3, 9]);
}

#[test]
fn the_outbox_keeps_edits_until_unqueued() {
    let db = TempDb::new("outbox");
    {
        let s = Store::open(&db.0).unwrap();
        s.put_workspaces(&[workspace("w1")]).unwrap();
        s.put_tree("w1", &tree(vec![page("p1", false), page("p2", false)]))
            .unwrap();
        let k1 = s
            .queue_updates("p1", &[b"a".to_vec(), b"b".to_vec()])
            .unwrap()
            .unwrap();
        let k2 = s.queue_updates("p2", &[b"x".to_vec()]).unwrap().unwrap();
        assert_eq!(k1.len(), 2);
        assert!(k1[0] < k1[1] && k1[1] < k2[0], "keys grow");
        assert_eq!(s.queued_pages().unwrap(), ["p1", "p2"]);
        s.unqueue("p1", &k1[..1]).unwrap();
        s.unqueue("p2", &k1[1..]).unwrap(); // another page's key: nothing happens
    }
    // Survives reopening (an app restart).
    let s = Store::open(&db.0).unwrap();
    assert_eq!(s.queued_updates("p1").unwrap()[0].1, b"b");
    assert_eq!(s.queued_updates("p1").unwrap().len(), 1);
    assert_eq!(s.queued_updates("p2").unwrap()[0].1, b"x");
    // Access ended: forgotten with the page.
    s.forget_page("p2").unwrap();
    assert!(s.queued_updates("p2").unwrap().is_empty());
    assert_eq!(s.queued_pages().unwrap(), ["p1"]);
    assert_eq!(s.last_error(), None);
}

#[test]
fn upgrades_a_version_1_database_in_place() {
    let db = TempDb::new("v1");
    {
        // A database as the version 1 app left it.
        let mut c = Connection::open(&db.0).unwrap();
        c.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .unwrap();
        let tx = c.transaction().unwrap();
        upgrade_to_1(&tx).unwrap();
        tx.execute(
            "INSERT INTO meta (key, value) VALUES ('schema_version', '1'), ('account', 'u1')",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO page_docs (page_id, workspace_id, doc, stored_at) VALUES ('p1', 'w1', x'0102', 5)",
            [],
        )
        .unwrap();
        tx.commit().unwrap();
        assert!(
            c.prepare("SELECT * FROM outbox").is_err(),
            "no outbox in version 1"
        );
    }
    let s = Store::open(&db.0).unwrap();
    assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
    assert_eq!(s.account().unwrap().as_deref(), Some("u1"), "data kept");
    assert_eq!(s.page_doc("p1").unwrap().unwrap().doc, [1, 2]);
    s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
    assert!(s.queue_updates("p1", &[b"e".to_vec()]).unwrap().is_some());
    assert_eq!(s.queued_updates("p1").unwrap().len(), 1);
}

#[test]
fn a_failed_write_is_remembered() {
    let s = Store::open_in_memory().unwrap();
    assert_eq!(s.last_error(), None);
    s.conn().execute_batch("DROP TABLE outbox").unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false)]))
        .unwrap_err();
    assert!(s.last_error().unwrap().contains("outbox"));
}

fn subtask(id: &str, parent: &str) -> Task {
    Task {
        parent_id: Some(parent.into()),
        ..task(id, false)
    }
}

#[test]
fn a_task_is_found_by_id_and_removed_with_its_subtasks() {
    let s = Store::open_in_memory().unwrap();
    let tasks = [
        task("a", false),
        subtask("a1", "a"),
        subtask("a1x", "a1"),
        task("b", false),
    ];
    s.put_tasks("w1", &tasks).unwrap();
    assert_eq!(s.task("a1").unwrap().unwrap().title, "Task a1");
    assert_eq!(s.task("nope").unwrap(), None);
    let gone: Vec<String> = s
        .remove_task("a")
        .unwrap()
        .into_iter()
        .map(|t| t.id)
        .collect();
    assert_eq!(gone, ["a", "a1", "a1x"]);
    let left: Vec<String> = s
        .tasks("w1")
        .unwrap()
        .unwrap()
        .into_iter()
        .map(|t| t.id)
        .collect();
    assert_eq!(left, ["b"]);
    assert!(s.remove_task("a").unwrap().is_empty());
}

#[test]
fn task_changes_queue_in_order_and_follow_the_locked_page_rules() {
    let s = Store::open_in_memory().unwrap();
    s.put_workspaces(&[workspace("w1")]).unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false), page("p2", true)]))
        .unwrap();
    let create = TaskOp::Create {
        task: Box::new(nv_api::NewTask {
            id: Some("t1".into()),
            title: "Call Bo".into(),
            page_id: Some("p1".into()),
            ..Default::default()
        }),
    };
    let rename = TaskOp::Update {
        patch: serde_json::json!({ "title": "Call Bo back" }),
    };
    let a = s.queue_task_op("w1", "t1", Some("p1"), &create).unwrap();
    let b = s.queue_task_op("w1", "t1", Some("p1"), &rename).unwrap();
    let c = s.queue_task_op("w1", "t9", None, &TaskOp::Delete).unwrap();
    assert!(a < b && b < c);
    // A locked page, or one no stored tree shows: not kept.
    assert_eq!(
        s.queue_task_op("w1", "t2", Some("p2"), &TaskOp::Delete)
            .unwrap(),
        None
    );
    assert_eq!(
        s.queue_task_op("w1", "t3", Some("p-unknown"), &TaskOp::Delete)
            .unwrap(),
        None
    );
    let ops = s.task_ops().unwrap();
    assert_eq!(
        ops.iter().map(|o| &o.op).collect::<Vec<_>>(),
        [&create, &rename, &TaskOp::Delete]
    );
    assert_eq!(ops[2].task_id, "t9");
    s.unqueue_task_op(ops[0].seq).unwrap();
    assert_eq!(s.task_ops().unwrap().len(), 2);

    // The page becomes locked: its task changes go; the standalone one stays.
    s.put_tree("w1", &tree(vec![page("p1", true)])).unwrap();
    let ops = s.task_ops().unwrap();
    assert_eq!(ops.len(), 1);
    assert_eq!(ops[0].task_id, "t9");
    s.clear().unwrap();
    assert!(s.task_ops().unwrap().is_empty());
}

#[test]
fn upgrades_a_version_2_database_in_place() {
    let db = TempDb::new("v2");
    {
        let mut c = Connection::open(&db.0).unwrap();
        c.execute_batch("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            .unwrap();
        let tx = c.transaction().unwrap();
        upgrade_to_1(&tx).unwrap();
        upgrade_to_2(&tx).unwrap();
        tx.execute(
            "INSERT INTO meta (key, value) VALUES ('schema_version', '2'), ('account', 'u1')",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO outbox (page_id, update_v1, queued_at) VALUES ('p1', x'01', 5)",
            [],
        )
        .unwrap();
        tx.commit().unwrap();
    }
    let s = Store::open(&db.0).unwrap();
    assert_eq!(s.schema_version().unwrap(), SCHEMA_VERSION);
    assert_eq!(s.queued_updates("p1").unwrap().len(), 1, "data kept");
    s.queue_task_op("w1", "t1", None, &TaskOp::Delete).unwrap();
    assert_eq!(s.task_ops().unwrap().len(), 1);
    // Version 4 tables are there too.
    assert_eq!(s.feed_cursor("w1").unwrap(), None);
    assert!(s.tree_ops().unwrap().is_empty());
}

#[test]
fn a_trashed_page_keeps_its_document_until_it_is_gone_for_good() {
    let s = Store::open_in_memory().unwrap();
    s.put_workspaces(&[workspace("w1")]).unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false), page("p2", false)]))
        .unwrap();
    assert!(s.put_page_doc("p1", b"one").unwrap());
    assert!(s.put_page_doc("p2", b"two").unwrap());

    // p1 goes to the Trash: out of `pages`, into `trashed_pages`; its document stays.
    let mut t = tree(vec![page("p2", false)]);
    t.trashed_pages = vec![nv_api::TrashedPage {
        id: "p1".into(),
        title: "One".into(),
    }];
    s.put_tree("w1", &t).unwrap();
    assert_eq!(s.page_doc("p1").unwrap().unwrap().doc, b"one");
    assert_eq!(s.tree("w1").unwrap(), Some(t));
    // It is not a live page: nothing new is stored for it, and it has no workspace as a page.
    assert!(!s.put_page_doc("p1", b"new").unwrap());
    assert_eq!(s.workspace_of("page", "p1").unwrap(), None);
    assert_eq!(s.workspace_of("page", "p2").unwrap().as_deref(), Some("w1"));

    // Restored: back in `pages`, document untouched.
    s.put_tree("w1", &tree(vec![page("p1", false), page("p2", false)]))
        .unwrap();
    assert_eq!(s.page_doc("p1").unwrap().unwrap().doc, b"one");
    assert!(s.tree("w1").unwrap().unwrap().trashed_pages.is_empty());

    // Trashed, then deleted for good: gone from both lists, so the document goes.
    let mut t = tree(vec![page("p2", false)]);
    t.trashed_pages = vec![nv_api::TrashedPage {
        id: "p1".into(),
        title: "One".into(),
    }];
    s.put_tree("w1", &t).unwrap();
    s.put_tree("w1", &tree(vec![page("p2", false)])).unwrap();
    assert_eq!(s.page_doc("p1").unwrap(), None);
    assert!(s.page_doc("p2").unwrap().is_some());
}

#[test]
fn the_store_knows_which_workspace_holds_a_node() {
    let s = Store::open_in_memory().unwrap();
    assert_eq!(s.tree_workspaces().unwrap(), Vec::<String>::new());
    s.put_workspaces(&[workspace("w1")]).unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
    assert_eq!(s.tree_workspaces().unwrap(), ["w1"]);
    assert_eq!(
        s.workspace_of("notebook", "n1").unwrap().as_deref(),
        Some("w1")
    );
    assert_eq!(
        s.workspace_of("section", "s1").unwrap().as_deref(),
        Some("w1")
    );
    assert_eq!(s.workspace_of("page", "p1").unwrap().as_deref(), Some("w1"));
    assert_eq!(s.workspace_of("page", "nope").unwrap(), None);
}

// ───────── Tasks on locked pages ─────────

fn full_task(id: &str, page: &str) -> Task {
    let mut t = task(id, false);
    t.page_id = Some(page.into());
    t.title = format!("SECRET {id}");
    t.description = "SECRET text".into();
    t
}

#[test]
fn tasks_on_a_locked_page_are_stored_redacted_however_they_arrive() {
    let store = Store::open_in_memory().unwrap();
    store
        .put_tree("w1", &tree(vec![page("p1", true), page("p2", false)]))
        .unwrap();
    // A whole list (the server sent them in full: the sign-in was unlocked).
    store
        .put_tasks("w1", &[full_task("a", "p1"), full_task("b", "p2")])
        .unwrap();
    // One task (a write's answer).
    store.put_task(&full_task("c", "p1")).unwrap();
    let got = store.tasks("w1").unwrap().unwrap();
    let by = |id: &str| got.iter().find(|t| t.id == id).unwrap();
    for id in ["a", "c"] {
        let t = by(id);
        assert_eq!(
            (t.title.as_str(), t.description.as_str(), t.locked),
            ("Locked task", "", true)
        );
        assert!(t.tag_ids.is_empty());
        assert_eq!(t.due_date.as_deref(), Some("2026-11-30"), "the rest stays");
        assert_eq!(t.checklist, Some(nv_api::Checklist { done: 1, total: 2 }));
    }
    assert_eq!(
        (by("b").title.as_str(), by("b").locked),
        ("SECRET b", false)
    );
    assert_eq!(store.task("c").unwrap().unwrap().title, "Locked task");
}

#[test]
fn a_page_that_becomes_locked_redacts_the_tasks_stored_before() {
    let store = Store::open_in_memory().unwrap();
    store
        .put_tree("w1", &tree(vec![page("p1", false)]))
        .unwrap();
    store.put_tasks("w1", &[full_task("a", "p1")]).unwrap();
    store.put_page_doc("p1", b"doc").unwrap();
    assert_eq!(store.tasks("w1").unwrap().unwrap()[0].title, "SECRET a");

    // The next tree load says it is locked.
    store.put_tree("w1", &tree(vec![page("p1", true)])).unwrap();
    assert_eq!(store.tasks("w1").unwrap().unwrap()[0].title, "Locked task");
    assert!(store.page_doc("p1").unwrap().is_none());

    // Or the core marks it at once (it locked the page itself).
    let store = Store::open_in_memory().unwrap();
    store
        .put_tree("w1", &tree(vec![page("p1", false)]))
        .unwrap();
    store.put_tasks("w1", &[full_task("a", "p1")]).unwrap();
    store.put_page_doc("p1", b"doc").unwrap();
    store.queue_updates("p1", &[b"edit".to_vec()]).unwrap();
    assert!(store.mark_page_locked("p1").unwrap());
    assert!(store.is_locked("p1").unwrap());
    assert!(store.tree("w1").unwrap().unwrap().pages[0].locked);
    assert_eq!(store.tasks("w1").unwrap().unwrap()[0].title, "Locked task");
    assert!(store.page_doc("p1").unwrap().is_none());
    assert!(store.queued_updates("p1").unwrap().is_empty());
    assert!(!store.mark_page_locked("nope").unwrap());
}

#[test]
fn a_locked_pages_text_is_gone_from_the_file_after_it_is_locked() {
    let db = TempDb::new("lockedbytes");
    let store = Store::open(&db.0).unwrap();
    store
        .put_tree("w1", &tree(vec![page("p1", false)]))
        .unwrap();
    store.put_tasks("w1", &[full_task("a", "p1")]).unwrap();
    store.put_page_doc("p1", b"SECRET page body").unwrap();
    store.mark_page_locked("p1").unwrap();
    drop(store);
    let mut all = Vec::new();
    for ext in ["", "-wal", "-shm"] {
        if let Ok(b) = std::fs::read(format!("{}{ext}", db.0.display())) {
            all.extend(b);
        }
    }
    let has = |n: &str| all.windows(n.len()).any(|w| w == n.as_bytes());
    assert!(!has("SECRET"), "text of a locked page is still in the file");
    assert!(has("Locked task"));
}

fn change(kind: &str, id: &str, data: Option<serde_json::Value>) -> ChangeEntry {
    serde_json::from_value(serde_json::json!({
        "seq": 1, "kind": kind, "id": id,
        "op": if data.is_some() { "upsert" } else { "remove" },
        "data": data,
    }))
    .unwrap()
}

#[test]
fn feed_cursor_survives_reopen_and_unknown_kinds_are_ignored() {
    let db = TempDb::new("feed");
    {
        let s = Store::open(&db.0).unwrap();
        assert_eq!(s.feed_cursor("w1").unwrap(), None);
        let page: ChangesPage = serde_json::from_value(serde_json::json!({
            "cursor": "e.5", "hasMore": false, "reconcile": false,
            "changes": [
                {"seq": 4, "kind": "comment", "id": "c1", "op": "upsert", "data": {}},
                {"seq": 5, "kind": "task", "id": "t1", "op": "frobnicate"},
                {"seq": 5, "kind": "page", "id": "p9", "op": "upsert", "data": {"bad": true}}
            ]
        }))
        .unwrap();
        let a = s.apply_changes("w1", &page).unwrap();
        assert_eq!((a.applied, a.ignored), (0, 3));
        assert!(!a.tree_changed && !a.tasks_changed);
    }
    let s = Store::open(&db.0).unwrap();
    assert_eq!(s.feed_cursor("w1").unwrap().as_deref(), Some("e.5"));
    assert!(s.feed_synced_at("w1").unwrap().is_some());
    s.reset_feed("w1").unwrap();
    assert_eq!(s.feed_cursor("w1").unwrap(), None);
}

#[test]
fn feed_page_upsert_restores_from_trash_and_clear_drops_feed_state() {
    let s = Store::open_in_memory().unwrap();
    let tree = Tree {
        notebooks: vec![],
        sections: vec![],
        pages: vec![],
        trashed_pages: vec![TrashedPage {
            id: "p1".into(),
            title: "Old".into(),
        }],
    };
    s.resync_workspace("w1", &tree, &[], "e.1").unwrap();
    let page = ChangesPage {
        cursor: "e.2".into(),
        has_more: false,
        reconcile: false,
        changes: vec![change(
            "page",
            "p1",
            Some(serde_json::to_value(page("p1", false)).unwrap()),
        )],
    };
    s.apply_changes("w1", &page).unwrap();
    let t = s.tree("w1").unwrap().unwrap();
    assert_eq!(t.pages.len(), 1);
    assert!(t.trashed_pages.is_empty());
    s.queue_tree_op(
        "w1",
        NodeKind::Page,
        "p1",
        &TreeOp::Delete {
            keep_open_tasks: false,
        },
    )
    .unwrap()
    .unwrap();
    s.clear().unwrap();
    assert!(s.tree_ops().unwrap().is_empty());
    assert_eq!(s.feed_cursor("w1").unwrap(), None);
}

#[test]
fn tree_ops_on_locked_pages_are_refused_and_remap_rewrites_references() {
    let s = Store::open_in_memory().unwrap();
    let tree = Tree {
        notebooks: vec![],
        sections: vec![],
        pages: vec![page("p1", false), page("locked", true)],
        trashed_pages: vec![],
    };
    s.put_tree("w1", &tree).unwrap();
    let rename = TreeOp::Update {
        patch: serde_json::json!({"title": "x"}),
    };
    assert_eq!(
        s.queue_tree_op("w1", NodeKind::Page, "locked", &rename)
            .unwrap(),
        None
    );
    s.queue_tree_op(
        "w1",
        NodeKind::Page,
        "p1",
        &TreeOp::Move {
            body: serde_json::json!({"sectionId": "local-s"}),
        },
    )
    .unwrap()
    .unwrap();
    s.remap_id("local-s", "s9").unwrap();
    let ops = s.tree_ops().unwrap();
    assert_eq!(
        ops[0].op,
        TreeOp::Move {
            body: serde_json::json!({"sectionId": "s9"})
        }
    );
    s.remap_id("p1", "p7").unwrap();
    assert_eq!(s.tree_ops().unwrap()[0].node_id, "p7");
    assert_eq!(s.tree("w1").unwrap().unwrap().pages[0].id, "p7");
}

#[test]
fn workspace_extras_are_kept_and_go_with_their_workspace() {
    let s = Store::open_in_memory().unwrap();
    s.put_workspaces(&[workspace("w1"), workspace("w2")])
        .unwrap();
    assert_eq!(s.workspace_extras("w1").unwrap(), None);
    let mut extras = nv_api::WorkspaceExtras {
        is_default: true,
        ..Default::default()
    };
    extras.notebooks.insert(
        "n1".into(),
        nv_api::NotebookAccess {
            my_role: "view".into(),
            only_me: false,
        },
    );
    s.put_workspace_extras("w1", &extras).unwrap();
    s.put_workspace_extras("w2", &Default::default()).unwrap();
    assert_eq!(s.workspace_extras("w1").unwrap(), Some(extras));
    // Leaving a workspace drops its extras; forgetting one too; clearing drops all.
    s.put_workspaces(&[workspace("w2")]).unwrap();
    assert_eq!(s.workspace_extras("w1").unwrap(), None);
    s.forget_workspace("w2").unwrap();
    assert_eq!(s.workspace_extras("w2").unwrap(), None);
    s.put_workspace_extras("w3", &Default::default()).unwrap();
    s.clear().unwrap();
    assert_eq!(s.workspace_extras("w3").unwrap(), None);
}

#[test]
fn placement_ops_queue_round_trip_and_cancel() {
    let s = Store::open_in_memory().unwrap();
    let mv = TaskOp::Move {
        ids: vec!["a".into(), "b".into()],
        to: nv_api::PlaceTo {
            page_id: Some("p9".into()),
            ..Default::default()
        },
        attach: false,
    };
    let dup = TaskOp::Duplicate {
        ids: vec!["a".into()],
        subtasks: true,
        to: None,
        copies: vec![("a".into(), "la".into())],
    };
    let del = TaskOp::Batch {
        ids: vec!["a".into()],
        action: nv_api::BatchAction::Delete,
        patch: None,
        trash_ref: Some("trash-1".into()),
    };
    let restore = TaskOp::Restore {
        trash_id: "trash-1".into(),
        place_line: true,
        tasks: vec![task("a", false)],
    };
    for op in [&mv, &dup, &del, &restore] {
        s.queue_task_op("w1", "a", None, op).unwrap();
    }
    let ops = s.task_ops().unwrap();
    assert_eq!(
        ops.iter().map(|q| &q.op).collect::<Vec<_>>(),
        [&mv, &dup, &del, &restore]
    );
    assert_eq!(mv.ids(), vec!["a", "b"]);
    // The server's Trash id replaces the local one in the queued restore.
    s.remap_id("trash-1", "a").unwrap();
    let ops = s.task_ops().unwrap();
    assert!(matches!(&ops[3].op, TaskOp::Restore { trash_id, .. } if trash_id == "a"));
    assert!(s.cancel_task_op(ops[3].seq).unwrap());
    assert!(!s.cancel_task_op(ops[3].seq).unwrap());
    assert_eq!(s.task_ops().unwrap().len(), 3);
}

#[test]
fn account_feed_applies_across_workspaces_and_keeps_queued_changes() {
    let db = TempDb::new("account-feed");
    {
        let s = Store::open(&db.0).unwrap();
        assert_eq!(s.account_cursor().unwrap(), None);
        s.put_workspaces(&[
            nv_api::Workspace {
                id: "w1".into(),
                name: "One".into(),
                role: "owner".into(),
                created_at: "2026".into(),
            },
            nv_api::Workspace {
                id: "w2".into(),
                name: "Two".into(),
                role: "member".into(),
                created_at: "2026".into(),
            },
        ])
        .unwrap();
        let mut t2 = task("t2", false);
        t2.workspace_id = "w2".into();
        t2.page_id = None;
        s.put_tasks("w2", &[t2.clone()]).unwrap();
        // A queued local change of t9 wins over the feed until it is sent.
        s.queue_task_op("w1", "t9", None, &TaskOp::Delete)
            .unwrap()
            .unwrap();
        let mut t1 = task("t1", false);
        t1.page_id = None;
        let mut t9 = task("t9", false);
        t9.page_id = None;
        let page: FeedPage = serde_json::from_value(serde_json::json!({
            "cursor": "e.9", "hasMore": false,
            "changes": [
                {"seq": 1, "kind": "workspace", "id": "w3", "workspaceId": "w3", "op": "upsert",
                 "data": {"id": "w3", "name": "Three", "role": "viewer", "createdAt": "2026", "isDefault": true}},
                {"seq": 2, "kind": "notebook", "id": "n3", "workspaceId": "w3", "op": "upsert",
                 "data": {"id": "n3", "workspaceId": "w3", "name": "N", "color": "", "visibility": "shared",
                          "createdBy": "u2", "position": 1.0, "myRole": "view", "onlyMe": false}},
                {"seq": 3, "kind": "task", "id": "t1", "workspaceId": "w1", "op": "upsert", "data": t1},
                {"seq": 4, "kind": "task", "id": "t9", "workspaceId": "w1", "op": "upsert", "data": t9},
                {"seq": 5, "kind": "workspace", "id": "w2", "workspaceId": "w2", "op": "remove"},
                {"seq": 6, "kind": "comment", "id": "c1", "workspaceId": "w1", "op": "upsert", "data": {}}
            ]
        }))
        .unwrap();
        let a = s.apply_account_changes(&page).unwrap();
        assert_eq!(a.forgotten, ["w2"]);
        assert!(a.workspaces_changed);
        assert!(a.needs_full_fetch, "w3 came with no stored tree");
        assert_eq!((a.applied.pending, a.applied.ignored), (1, 1));
        assert_eq!(
            s.task("t1").unwrap().map(|t| t.workspace_id),
            Some("w1".into())
        );
        assert!(
            s.task("t9").unwrap().is_none(),
            "the queued change kept the feed's version out"
        );
        assert!(s.tasks("w2").unwrap().unwrap_or_default().is_empty());
        let ids: Vec<String> = s
            .workspaces()
            .unwrap()
            .unwrap()
            .into_iter()
            .map(|w| w.id)
            .collect();
        assert_eq!(ids, ["w1", "w3"]);
        let x = s.workspace_extras("w3").unwrap().unwrap();
        assert!(x.is_default);
        assert_eq!(x.notebooks["n3"].my_role, "view");
        let n3 = serde_json::from_value::<FeedPage>(serde_json::json!({
            "cursor": "e.10", "changes": [{"seq": 10, "kind": "notebook", "id": "n3", "workspaceId": "w3", "op": "remove"}]
        }))
        .unwrap();
        s.apply_account_changes(&n3).unwrap();
        assert!(s
            .workspace_extras("w3")
            .unwrap()
            .unwrap()
            .notebooks
            .is_empty());
    }
    // The cursor was stored with the data, and survives a reopen; sign-out clears it.
    let s = Store::open(&db.0).unwrap();
    assert_eq!(s.account_cursor().unwrap().as_deref(), Some("e.10"));
    assert!(s.account_synced_at().unwrap().is_some());
    s.clear().unwrap();
    assert_eq!(s.account_cursor().unwrap(), None);
}

#[test]
fn a_workspace_gone_from_the_list_is_purged_with_its_queue_and_a_notice() {
    // Change spec §5: GET /workspaces no longer lists a stored workspace (removed, or deleted).
    let s = Store::open_in_memory().unwrap();
    s.put_workspaces(&[workspace("w1"), workspace("w2")])
        .unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
    s.put_page_doc("p1", b"doc").unwrap();
    s.queue_updates("p1", &[b"u1".to_vec(), b"u2".to_vec()])
        .unwrap()
        .unwrap();
    s.queue_task_op("w1", "t9", None, &TaskOp::Delete).unwrap();
    assert_eq!(s.queued_pages().unwrap(), vec!["p1".to_string()]);

    s.put_workspaces(&[workspace("w2")]).unwrap();
    // Everything of w1 is gone, queued page edits included.
    assert!(s.tree("w1").unwrap().is_none());
    assert!(s.page_doc("p1").unwrap().is_none());
    assert!(s.queued_pages().unwrap().is_empty());
    assert!(s.task_ops().unwrap().is_empty());
    // One notice, with the unsent changes counted (two page edits, one task change), once.
    assert_eq!(
        s.take_removed_workspaces().unwrap(),
        vec![RemovedWorkspace {
            id: "w1".into(),
            name: "Space w1".into(),
            dropped_changes: 3,
        }]
    );
    assert!(s.take_removed_workspaces().unwrap().is_empty());
    // w2 is untouched.
    assert_eq!(s.workspaces().unwrap().unwrap().len(), 1);

    // A workspace this device left itself: no notice.
    s.put_workspaces(&[workspace("w2"), workspace("w3")])
        .unwrap();
    s.put_workspaces(&[workspace("w2")]).unwrap();
    s.dismiss_removed_workspace("w3").unwrap();
    assert!(s.take_removed_workspaces().unwrap().is_empty());

    // Sign-out drops the notices with everything else.
    s.put_workspaces(&[]).unwrap();
    s.clear().unwrap();
    assert!(s.take_removed_workspaces().unwrap().is_empty());
}

/// A store with a tree (notebook n1, section s1, page p1) and task t1 on p1.
fn stocked() -> Store {
    let s = Store::open_in_memory().unwrap();
    s.put_workspaces(&[workspace("w1")]).unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
    s.put_tasks("w1", &[task("t1", false)]).unwrap();
    s
}

/// A section with a page in it, made here, and both creates queued. Their seqs.
fn make_section_and_page(s: &Store) -> (i64, i64) {
    let mut sec = tree(vec![]).sections.remove(0);
    sec.id = "ls".into();
    s.put_section("w1", &sec).unwrap();
    let mut p = page("lp", false);
    p.section_id = "ls".into();
    s.put_page_meta("w1", &p).unwrap();
    for (kind, id, body) in [
        (
            NodeKind::Section,
            "ls",
            serde_json::json!({"notebookId": "n1", "name": "General"}),
        ),
        (
            NodeKind::Page,
            "lp",
            serde_json::json!({"sectionId": "ls", "title": "Page lp"}),
        ),
    ] {
        s.queue_tree_op("w1", kind, id, &TreeOp::Create { body })
            .unwrap();
    }
    let ops = s.tree_ops().unwrap();
    (ops[0].seq, ops[1].seq)
}

fn node_ids(s: &Store) -> Vec<String> {
    let t = s.tree("w1").unwrap().unwrap();
    let mut v: Vec<String> = t.sections.into_iter().map(|s| s.id).collect();
    v.extend(t.pages.into_iter().map(|p| p.id));
    v
}

fn patch(title: &str) -> TaskOp {
    TaskOp::Update {
        patch: serde_json::json!({ "title": title }),
    }
}

#[test]
fn what_was_made_here_stays_when_refused_and_the_tree_is_replaced() {
    let s = stocked();
    let (sec, _) = make_section_and_page(&s);
    s.queue_updates("lp", &[b"typed".to_vec()])
        .unwrap()
        .unwrap();
    s.park_tree_op(sec, "Not allowed").unwrap();
    assert_eq!(
        s.tree_ops().unwrap()[0].refused.as_deref(),
        Some("Not allowed")
    );
    s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
    assert_eq!(node_ids(&s), ["s1", "ls", "p1", "lp"]);
    assert_eq!(s.queued_updates("lp").unwrap()[0].1, b"typed");
}

#[test]
fn refused_changes_are_retried_on_request_and_creates_alone_at_start() {
    let s = stocked();
    let (sec, _) = make_section_and_page(&s);
    s.queue_task_op("w1", "t1", None, &patch("Mine")).unwrap();
    let t = s.task_ops().unwrap()[0].seq;
    s.park_tree_op(sec, "no").unwrap();
    s.park_task_op(t, "no").unwrap();
    assert_eq!(s.retry_refused(true).unwrap(), 1);
    assert!(s.tree_ops().unwrap()[0].refused.is_none());
    assert!(s.task_ops().unwrap()[0].refused.is_some());
    assert_eq!(s.retry_refused(false).unwrap(), 1);
    assert!(s.task_ops().unwrap()[0].refused.is_none());
    assert_eq!(s.retry_refused(false).unwrap(), 0);
}

#[test]
fn a_new_edit_corrects_a_refused_create() {
    let s = stocked();
    let (_, pg) = make_section_and_page(&s);
    s.park_tree_op(pg, "Title too long").unwrap();
    let op = TreeOp::Update {
        patch: serde_json::json!({"title": "Short"}),
    };
    s.queue_tree_op("w1", NodeKind::Page, "lp", &op).unwrap();
    let ops = s.tree_ops().unwrap();
    let create = ops.iter().find(|q| q.seq == pg).unwrap();
    assert!(create.refused.is_none());
    assert!(matches!(&create.op, TreeOp::Create { body }
        if body["title"] == "Short" && body["sectionId"] == "ls"));
}

#[test]
fn giving_up_a_refused_section_takes_what_was_made_in_it_and_nothing_else() {
    let s = stocked();
    let (sec, _) = make_section_and_page(&s);
    s.queue_updates("lp", &[b"typed".to_vec()])
        .unwrap()
        .unwrap();
    s.queue_updates("p1", &[b"other".to_vec()])
        .unwrap()
        .unwrap();
    s.park_tree_op(sec, "no").unwrap();
    assert!(!s.discard_refused_node("p1").unwrap(), "not a refused one");
    assert!(s.discard_tree_op(sec).unwrap());
    assert!(!s.discard_tree_op(sec).unwrap());
    assert_eq!(node_ids(&s), ["s1", "p1"]);
    assert!(s.tree_ops().unwrap().is_empty());
    assert_eq!(s.queued_pages().unwrap(), ["p1"]);
    assert_eq!(s.tasks("w1").unwrap().unwrap().len(), 1);
}

#[test]
fn a_later_change_the_server_took_is_not_undone_by_a_retry() {
    let s = stocked();
    let op = TaskOp::Update {
        patch: serde_json::json!({"title": "Old", "priority": 1}),
    };
    s.queue_task_op("w1", "t1", None, &op).unwrap();
    let seq = s.task_ops().unwrap()[0].seq;
    s.park_task_op(seq, "no").unwrap();
    s.supersede_task("t1", None, &patch("New")).unwrap();
    let ops = s.task_ops().unwrap();
    assert!(matches!(&ops[0].op, TaskOp::Update { patch }
        if patch.get("title").is_none() && patch["priority"] == 1));
    s.supersede_task("t1", None, &TaskOp::Delete).unwrap();
    assert!(s.task_ops().unwrap().is_empty());
}

#[test]
fn refusing_a_change_asks_for_a_full_fetch_and_the_servers_record_wins() {
    let s = stocked();
    let server = (tree(vec![page("p1", false)]), [task("t1", false)]);
    s.resync_workspace("w1", &server.0, &server.1, "e.5")
        .unwrap();
    s.queue_task_op("w1", "t1", None, &patch("Mine")).unwrap();
    let mut mine = task("t1", false);
    mine.title = "Mine".into();
    s.put_task(&mine).unwrap();
    let seq = s.task_ops().unwrap()[0].seq;
    s.park_task_op(seq, "no").unwrap();
    assert_eq!(s.feed_cursor("w1").unwrap(), None);
    s.put_tasks("w1", &[task("t1", false)]).unwrap();
    assert_eq!(s.task("t1").unwrap().unwrap().title, "Task t1");
    assert_eq!(s.task_ops().unwrap().len(), 1);
}

/// The files that keep a signed-out account's unsent changes.
fn kept_files(dir: &TempDir) -> usize {
    std::fs::read_dir(&dir.0)
        .unwrap()
        .filter(|e| {
            let name = e.as_ref().unwrap().file_name();
            name.to_string_lossy().contains(".kept-")
        })
        .count()
}

#[test]
fn unsent_changes_wait_for_the_same_account() {
    let dir = TempDir::new("kept");
    let s = Store::open_safely(dir.db()).unwrap();
    queue_changes(&s, "u1", b"first");
    s.queue_updates("p1", &[b"second".to_vec()]).unwrap();
    s.sign_out().unwrap();
    assert_eq!(s.account().unwrap(), None);
    assert_eq!(s.workspaces().unwrap(), None);
    assert!(edits(&s).is_empty());
    assert!(!holds(&dir.db(), b"first"), "not in the shared file");
    assert_eq!(kept_files(&dir), 1);

    // Someone else signs in, works, and signs out with something unsent too.
    s.set_account("u2").unwrap();
    for table in ["outbox", "task_ops", "tree_ops"] {
        assert_eq!(count(&s, table), 0, "{table}");
    }
    queue_changes(&s, "u2", b"theirs");
    s.sign_out().unwrap();
    drop(s);

    // After a restart the first one is back.
    let s = Store::open_safely(dir.db()).unwrap();
    assert!(edits(&s).is_empty());
    s.set_account("u1").unwrap();
    assert_eq!(edits(&s), [b"first".to_vec(), b"second".to_vec()]);
    assert_eq!(count(&s, "task_ops"), 1);
    assert_eq!(count(&s, "tree_ops"), 1);
    assert_eq!(kept_files(&dir), 1, "only the other account's");
    s.set_account("u1").unwrap();
    assert_eq!(edits(&s).len(), 2, "once");
    // Another account signing in over it, without a sign-out, keeps them too.
    s.set_account("u2").unwrap();
    assert_eq!(edits(&s), [b"theirs"]);
    s.set_account("u1").unwrap();
    assert_eq!(edits(&s), [b"first".to_vec(), b"second".to_vec()]);
}

#[test]
fn refused_changes_are_kept_too_and_creates_are_tried_again() {
    let dir = TempDir::new("kept-refused");
    let s = Store::open_safely(dir.db()).unwrap();
    s.set_account("u1").unwrap();
    s.put_workspaces(&[workspace("w1")]).unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
    s.put_tasks("w1", &[task("t1", false)]).unwrap();
    let (_, pg) = make_section_and_page(&s);
    s.queue_updates("lp", &[b"typed".to_vec()]).unwrap();
    s.queue_task_op("w1", "t1", None, &patch("Mine")).unwrap();
    s.park_tree_op(pg, "no").unwrap();
    s.park_task_op(s.task_ops().unwrap()[0].seq, "no").unwrap();
    s.sign_out().unwrap();
    assert!(s.tree_ops().unwrap().is_empty());

    s.set_account("u1").unwrap();
    let ops = s.tree_ops().unwrap();
    assert_eq!(ops.len(), 2);
    assert!(ops.iter().all(|q| q.refused.is_none()));
    let tasks = s.task_ops().unwrap();
    assert_eq!(tasks[0].refused.as_deref(), Some("no"));
    // The first full fetch doesn't know the new page: its text stays queued.
    s.put_workspaces(&[workspace("w1")]).unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false)])).unwrap();
    assert_eq!(s.queued_updates("lp").unwrap()[0].1, b"typed");
}

#[test]
fn a_sign_out_with_nothing_unsent_leaves_no_file() {
    let dir = TempDir::new("kept-none");
    let s = Store::open_safely(dir.db()).unwrap();
    s.set_account("u1").unwrap();
    s.put_workspaces(&[workspace("w1")]).unwrap();
    s.sign_out().unwrap();
    assert_eq!(s.workspaces().unwrap(), None);
    assert_eq!(kept_files(&dir), 0);
}

#[test]
fn a_crash_between_keeping_and_clearing_queues_nothing_twice() {
    let dir = TempDir::new("kept-crash");
    let s = Store::open_safely(dir.db()).unwrap();
    queue_changes(&s, "u1", b"edit");
    s.keep_queued("u1").unwrap(); // sign-out stopped here
    s.keep_queued("u1").unwrap();
    drop(s);
    let s = Store::open_safely(dir.db()).unwrap();
    s.set_account("u1").unwrap();
    assert_eq!(edits(&s), [b"edit"]);
    assert_eq!(count(&s, "task_ops"), 1);
    assert_eq!(kept_files(&dir), 0);

    // Taken back, sent, and stopped before the file was emptied: not sent again.
    s.keep_queued("u1").unwrap();
    let path = kept::kept_path(&dir.db(), "u1");
    let copy = std::fs::read(&path).unwrap();
    let open = Store::open(&path).unwrap(); // the file can't be deleted, so what was taken is noted
    s.take_kept("u1").unwrap();
    drop(open);
    s.write(|tx| {
        Ok(tx.execute_batch("DELETE FROM outbox; DELETE FROM task_ops; DELETE FROM tree_ops")?)
    })
    .unwrap();
    for ext in ["-wal", "-shm"] {
        let _ = std::fs::remove_file(files::with_suffix(&path, ext));
    }
    std::fs::write(&path, copy).unwrap();
    s.set_account("u1").unwrap();
    assert!(edits(&s).is_empty());
}

#[test]
fn changes_that_cannot_be_kept_stay_until_their_account_or_another_signs_in() {
    let dir = TempDir::new("kept-fails");
    let s = Store::open_safely(dir.db()).unwrap();
    queue_changes(&s, "u1", b"edit");
    let in_the_way = kept::kept_path(&dir.db(), "u1");
    std::fs::create_dir(&in_the_way).unwrap();
    s.sign_out().unwrap();
    assert_eq!(s.workspaces().unwrap(), None);
    assert_eq!(edits(&s), [b"edit"]);
    assert!(s.last_error().unwrap().contains("unsent changes"));
    std::fs::remove_dir(&in_the_way).unwrap();
    s.set_account("u2").unwrap();
    assert!(edits(&s).is_empty());
    s.set_account("u1").unwrap();
    assert_eq!(edits(&s), [b"edit"]);
}

#[test]
fn clearing_drops_what_was_kept_for_the_account_only() {
    let dir = TempDir::new("kept-deleted");
    let s = Store::open_safely(dir.db()).unwrap();
    queue_changes(&s, "u1", b"mine");
    s.sign_out().unwrap();
    queue_changes(&s, "u2", b"theirs");
    s.keep_queued("u2").unwrap();
    s.clear().unwrap();
    s.set_account("u2").unwrap();
    assert!(edits(&s).is_empty());
    s.set_account("u1").unwrap();
    assert_eq!(edits(&s), [b"mine"]);
}

#[test]
fn kept_file_names_differ_per_account() {
    let path = |a| kept::kept_path(Path::new("dir/notivelo-host.sqlite"), a);
    assert_eq!(path("a-1"), Path::new("dir/notivelo-host.kept-a-1.sqlite"));
    assert_eq!(
        path("A/.."),
        Path::new("dir/notivelo-host.kept-_41_2f_2e_2e.sqlite")
    );
    assert_ne!(path("a"), path("A"));
}

// ───────── Page edits the server refused (`parked.rs`) ─────────

fn with_unsent_edits(s: &Store) {
    s.put_workspaces(&[workspace("w1")]).unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false), page("p2", false)]))
        .unwrap();
    s.put_page_doc("p1", b"doc").unwrap();
    s.queue_updates("p1", &[b"a".to_vec(), b"b".to_vec()])
        .unwrap()
        .unwrap();
    s.queue_updates("p2", &[b"x".to_vec()]).unwrap().unwrap();
}

#[test]
fn refused_page_edits_are_parked_not_deleted_and_survive_a_restart() {
    let db = TempDb::new("parked");
    {
        let s = Store::open(&db.0).unwrap();
        with_unsent_edits(&s);
        assert_eq!(
            s.park_page_edits("p1", "No access to this page").unwrap(),
            2
        );
        // The stored copy goes (access ended); the user's unsent edits stay.
        assert_eq!(s.page_doc("p1").unwrap(), None);
        assert_eq!(s.queued_updates("p1").unwrap().len(), 2);
    }
    let s = Store::open(&db.0).unwrap();
    assert_eq!(s.queued_updates("p1").unwrap().len(), 2);
    // Not sent on every sync any more, but still unsent.
    assert_eq!(s.queued_pages().unwrap(), ["p2"]);
    assert_eq!(s.unsent_pages().unwrap(), ["p1", "p2"]);
    assert!(s.has_parked_edits("p1").unwrap());
    assert!(!s.has_parked_edits("p2").unwrap());
    let parked = s.parked_page_edits().unwrap();
    assert_eq!(parked.len(), 1);
    assert_eq!(parked[0].page_id, "p1");
    assert_eq!(parked[0].workspace_id, "w1");
    assert_eq!(parked[0].title, "Page p1");
    assert_eq!(parked[0].reason, "No access to this page");
    assert_eq!(parked[0].updates, 2);
    assert_eq!(s.last_error(), None);
}

#[test]
fn parking_a_page_with_nothing_unsent_only_drops_its_copy() {
    let s = Store::open_in_memory().unwrap();
    with_unsent_edits(&s);
    s.put_page_doc("p2", b"doc").unwrap();
    let keys: Vec<i64> = s
        .queued_updates("p2")
        .unwrap()
        .iter()
        .map(|u| u.0)
        .collect();
    s.unqueue("p2", &keys).unwrap();
    assert_eq!(s.park_page_edits("p2", "no").unwrap(), 0);
    assert_eq!(s.page_doc("p2").unwrap(), None);
    assert!(s.parked_page_edits().unwrap().is_empty());
    assert!(s.take_parked_notices().unwrap().is_empty());
}

#[test]
fn a_refusal_is_announced_once_also_when_a_retry_is_refused_again() {
    let s = Store::open_in_memory().unwrap();
    with_unsent_edits(&s);
    s.park_page_edits("p1", "No access to this page").unwrap();
    assert_eq!(s.take_parked_notices().unwrap().len(), 1);
    assert!(s.take_parked_notices().unwrap().is_empty());
    // Tried again (app start): queued once more, the edits untouched.
    assert_eq!(s.retry_refused(true).unwrap(), 1);
    assert_eq!(s.queued_pages().unwrap(), ["p1", "p2"]);
    assert!(s.parked_page_edits().unwrap().is_empty());
    assert_eq!(s.retry_refused(true).unwrap(), 0);
    // Refused again for the same reason: parked, and nothing new to say.
    assert_eq!(
        s.park_page_edits("p1", "No access to this page").unwrap(),
        2
    );
    assert_eq!(s.queued_pages().unwrap(), ["p2"]);
    assert!(s.take_parked_notices().unwrap().is_empty());
    // Another reason is news.
    s.retry_refused(false).unwrap();
    s.park_page_edits("p1", "Email not verified").unwrap();
    let told = s.take_parked_notices().unwrap();
    assert_eq!(told.len(), 1);
    assert_eq!(told[0].reason, "Email not verified");
}

#[test]
fn a_retry_the_server_takes_leaves_nothing_parked() {
    let s = Store::open_in_memory().unwrap();
    with_unsent_edits(&s);
    s.park_page_edits("p1", "no").unwrap();
    s.retry_parked_edits().unwrap();
    let keys: Vec<i64> = s
        .queued_updates("p1")
        .unwrap()
        .iter()
        .map(|u| u.0)
        .collect();
    s.unqueue("p1", &keys).unwrap();
    assert_eq!(s.unsent_pages().unwrap(), ["p2"]);
    // New edits of that page afterwards are ordinary queued edits.
    s.queue_updates("p1", &[b"new".to_vec()]).unwrap().unwrap();
    assert_eq!(s.queued_pages().unwrap(), ["p1", "p2"]);
    assert!(s.parked_page_edits().unwrap().is_empty());
    assert_eq!(s.retry_parked_edits().unwrap(), 0);
    assert_eq!(count(&s, "meta WHERE key LIKE 'parked%'"), 0);
}

#[test]
fn parked_edits_go_only_when_given_up() {
    let s = Store::open_in_memory().unwrap();
    with_unsent_edits(&s);
    assert!(!s.discard_parked_edits("p1").unwrap(), "not parked");
    assert_eq!(s.queued_updates("p1").unwrap().len(), 2);
    s.park_page_edits("p1", "no").unwrap();
    assert!(!s.discard_parked_edits("p2").unwrap());
    assert!(s.discard_parked_edits("p1").unwrap());
    assert!(!s.discard_parked_edits("p1").unwrap());
    assert!(s.queued_updates("p1").unwrap().is_empty());
    assert_eq!(s.unsent_pages().unwrap(), ["p2"]);
    assert!(s.parked_page_edits().unwrap().is_empty());
}

#[test]
fn parked_edits_stay_when_the_page_leaves_the_tree() {
    let s = Store::open_in_memory().unwrap();
    with_unsent_edits(&s);
    s.park_page_edits("p1", "No access to this page").unwrap();
    // The next tree no longer shows the page (deleted, or moved out of reach).
    s.put_tree("w1", &tree(vec![page("p2", false)])).unwrap();
    let parked = s.parked_page_edits().unwrap();
    assert_eq!(parked.len(), 1);
    assert_eq!(parked[0].title, "Page p1", "the title as it was");
    assert_eq!(s.queued_updates("p1").unwrap().len(), 2);
}

#[test]
fn parked_edits_of_a_page_that_got_locked_leave_the_device() {
    let s = Store::open_in_memory().unwrap();
    with_unsent_edits(&s);
    s.park_page_edits("p1", "No access to this page").unwrap();
    s.put_tree("w1", &tree(vec![page("p1", true), page("p2", false)]))
        .unwrap();
    assert!(s.queued_updates("p1").unwrap().is_empty());
    assert!(s.parked_page_edits().unwrap().is_empty());
    assert_eq!(s.unsent_pages().unwrap(), ["p2"]);
}

#[test]
fn signing_out_keeps_parked_edits_for_the_account_and_tries_them_after_sign_in() {
    let db = TempDb::new("parked-signout");
    let s = Store::open(&db.0).unwrap();
    s.set_account("u1").unwrap();
    with_unsent_edits(&s);
    s.park_page_edits("p1", "Email not verified").unwrap();
    s.sign_out().unwrap();
    assert!(s.unsent_pages().unwrap().is_empty());
    assert!(s.parked_page_edits().unwrap().is_empty());
    s.set_account("u1").unwrap();
    assert_eq!(s.queued_updates("p1").unwrap().len(), 2);
    assert_eq!(s.queued_pages().unwrap(), ["p1", "p2"], "tried again");
    assert_eq!(s.last_error(), None);
}

#[test]
fn a_queued_page_delete_remembers_keeping_the_open_tasks() {
    let s = Store::open_in_memory().unwrap();
    s.put_tree("w1", &tree(vec![page("p1", false), page("p2", false)]))
        .unwrap();
    let keep = TreeOp::Delete {
        keep_open_tasks: true,
    };
    let plain = TreeOp::Delete {
        keep_open_tasks: false,
    };
    s.queue_tree_op("w1", NodeKind::Page, "p1", &keep)
        .unwrap()
        .unwrap();
    s.queue_tree_op("w1", NodeKind::Page, "p2", &plain)
        .unwrap()
        .unwrap();
    let ops = s.tree_ops().unwrap();
    assert_eq!(ops[0].op, keep);
    assert_eq!(ops[1].op, plain);
    // A plain delete is stored as before, and one queued by an older build reads as plain.
    assert_eq!(
        serde_json::to_value(&plain).unwrap(),
        serde_json::json!({ "op": "delete" })
    );
    assert_eq!(
        serde_json::to_value(&keep).unwrap(),
        serde_json::json!({ "op": "delete", "keepOpenTasks": true })
    );
    assert_eq!(
        serde_json::from_value::<TreeOp>(serde_json::json!({ "op": "delete" })).unwrap(),
        plain
    );
}
