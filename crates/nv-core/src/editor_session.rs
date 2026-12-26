//! Editor sessions (docs/rewrite/EDITOR.md): one text box of a page open for editing, over the
//! `nv-editor` engine. The native view sends input (text, key chords, commands, IME
//! composition, clipboard) and draws what `state()` returns: the box's tree as ProseMirror-style
//! JSON, the selection, the open suggestion menu, the marked text and other people's carets.
//! Edits are written into the session's yrs doc of the page, so they sync.
//!
//! - `open_live(page, field, tasks)` opens a box of a `LivePage`: the session's edits go into the
//!   live page (and so to the server and the store) and others' changes on the live page reach
//!   the session, with no bytes through the app. The view redraws when the live page's listener
//!   says it changed (`on_change`), or whenever `revision()` moves.
//! - `open(update, field, tasks)` opens a box of a page document the app keeps in sync itself:
//!   send `encode_update_since(their_state_vector)` to the server, and feed other people's
//!   updates to `apply_update`.
//!
//! A native view draws one frame from one call, `view_render()` (EDITOR.md 10.1).
//!
//! Owned by the editor stream; core owns `lib.rs`, which has `mod editor_session;` and
//! `pub use editor_session::*;` for it.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use nv_editor::bind::{Clock, REMOTE};
use nv_editor::input::ViewText;
use nv_editor::suggest::{slash_details, Trigger};
use nv_editor::{Editor, Focus, Node, Selection, TaskHost};
use nv_model::yrs::updates::decoder::Decode;
use nv_model::yrs::{Doc, Origin, ReadTxn, StateVector, Transact, Update};

use crate::LivePage;

/// Why an editor call failed.
#[derive(Debug, Clone, PartialEq, uniffi::Error)]
pub enum EditorError {
    /// The bytes aren't a page document or update this core can read.
    InvalidPage { message: String },
    /// The page has no such box (`box:<id>` needs the box's geometry, or use `default`).
    NoSuchBox { field: String },
    /// A command name the engine doesn't know.
    UnknownCommand { name: String },
    /// A command's arguments aren't a JSON object.
    InvalidArgs { message: String },
}

impl std::fmt::Display for EditorError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            EditorError::InvalidPage { message } => write!(f, "invalid page: {message}"),
            EditorError::NoSuchBox { field } => write!(f, "no box {field} on the page"),
            EditorError::UnknownCommand { name } => write!(f, "unknown command {name}"),
            EditorError::InvalidArgs { message } => write!(f, "invalid arguments: {message}"),
        }
    }
}
impl std::error::Error for EditorError {}

fn invalid(e: impl std::fmt::Display) -> EditorError {
    EditorError::InvalidPage {
        message: e.to_string(),
    }
}

/// The task store behind a box's task lines, implemented by the app (over the core's task
/// calls). Called on the thread that called the session, with the session locked: don't call
/// back into the session from here.
#[uniffi::export(with_foreign)]
pub trait TaskCallbacks: Send + Sync {
    /// A new task id (tasks get their ids on the client).
    fn new_id(&self) -> String;
    fn create(&self, id: String, title: String, done: bool);
    fn delete(&self, id: String);
    /// Bring back a task this session deleted (undo put its line back). False if it can't.
    fn restore(&self, id: String) -> bool;
    /// The task's title, if the task exists.
    fn title(&self, id: String) -> Option<String>;
    fn set_title(&self, id: String, title: String);
}

/// "The new task takes the old one's settings" (Enter on a task line), left for an app whose task
/// store is its own: `EditorSession::take_task_copies`, carried out with `Core::copy_task_settings`.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct TaskSettingsCopy {
    /// The task whose line Enter was pressed on.
    pub from: String,
    /// The task Enter made.
    pub to: String,
}

type TaskCopies = Arc<Mutex<Vec<TaskSettingsCopy>>>;

/// At most this many copies wait for an app that never takes them (the oldest go first).
const TASK_COPIES_KEPT: usize = 64;

/// The app's task store, the page the box is on (for nesting changes, `set_parent`), and the
/// settings copies no page store took (`take_task_copies`).
struct Host(Arc<dyn TaskCallbacks>, Option<String>, TaskCopies);

impl TaskHost for Host {
    fn new_id(&mut self) -> String {
        self.0.new_id()
    }
    fn create(&mut self, id: &str, title: &str, done: bool) {
        self.0.create(id.into(), title.into(), done)
    }
    fn delete(&mut self, id: &str) {
        self.0.delete(id.into())
    }
    fn restore(&mut self, id: &str) -> bool {
        self.0.restore(id.into())
    }
    fn title(&self, id: &str) -> Option<String> {
        self.0.title(id.into())
    }
    fn set_title(&mut self, id: &str, title: &str) {
        self.0.set_title(id.into(), title.into())
    }
    fn set_parent(&mut self, id: &str, parent: Option<&str>) {
        if let Some(page) = &self.1 {
            crate::tasks::set_parent_on_page(page, id, parent);
        }
    }
    fn copy_settings(&mut self, from: &str, to: &str) {
        // The core's own store for the page (`Core::page_tasks`) does it in order after its
        // create; without one (the app's own store, or no page) the app is told instead.
        let sent = self
            .1
            .as_ref()
            .is_some_and(|page| crate::tasks::copy_settings_on_page(page, from, to));
        if !sent {
            let mut list = self.2.lock().unwrap_or_else(|e| e.into_inner());
            if list.len() >= TASK_COPIES_KEPT {
                list.remove(0);
            }
            list.push(TaskSettingsCopy {
                from: from.into(),
                to: to.into(),
            });
        }
    }
}

/// What a copy or cut puts on the clipboard (or what a paste brings).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ClipboardData {
    pub html: String,
    pub text: String,
}

/// Positions count as ProseMirror does (one per character in UTF-16 units, one for each node
/// boundary), the same as `doc_json`'s tree.
#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
pub enum EditorSelection {
    /// A caret (`anchor == head`) or a range of text.
    Text { anchor: u32, head: u32 },
    /// One selected node (a task line, an image, a rule): `pos` is the position before it.
    Node { pos: u32 },
    /// Everything in the box.
    All,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum SuggestionTrigger {
    /// `/`: the engine's own items (`slash_items`); pick with command `pickSlash {title}`.
    Slash,
    /// `[[`: pages from the core; pick with `pickPage {pageId}`.
    PageLink,
    /// `@`: people; pick with `pickMention {id, label}`.
    Mention,
}

/// A row of the slash menu.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SuggestionItem {
    /// What `pickSlash {title}` takes (the item's title).
    pub id: String,
    pub label: String,
    pub description: String,
    /// Today's icon, by its Lucide name (`heading-1`, `list-ordered`, ...): the view maps it to
    /// its own symbols.
    pub icon: String,
}

/// An open suggestion menu at the caret.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct EditorSuggestion {
    pub trigger: SuggestionTrigger,
    pub query: String,
    /// The range a pick replaces (the trigger characters and the query), as positions.
    pub from: u32,
    pub to: u32,
    /// The same range as offsets in `text_for_view()`: anchor the popup at `view_from`'s rect.
    pub view_from: u32,
    pub view_to: u32,
    /// For `/`: the matching items' titles, in menu order.
    pub slash_items: Vec<String>,
    /// For `/`: the matching items, in menu order.
    pub items: Vec<SuggestionItem>,
    /// For `/`: the highlighted row (an index into `items`); ArrowUp / ArrowDown move it and
    /// Enter / Tab pick it (through `key`), or `move_suggestion_highlight` and
    /// `pick_suggestion`. For `[[` and `@` the view lists pages or people and keeps its own
    /// highlight. None when nothing matches.
    pub highlighted: Option<u32>,
}

/// A range or selection as offsets in `text_for_view()` (UTF-16 units).
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct ViewRange {
    pub anchor: u32,
    pub head: u32,
}

/// One line of `text_for_view()`: where it is, and what to draw it as.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ViewLine {
    /// Where the line starts in the view's string, and its length (UTF-16 units, no line feed).
    pub offset: u32,
    pub len: u32,
    /// For a text line, the position where its block's content starts; for an object line
    /// (one U+FFFC), the position before its node.
    pub pos: u32,
    /// False for an object line (a rule, an image, a task's title line).
    pub is_text: bool,
    /// The block's node type (`paragraph`, `heading`, `codeBlock`, `horizontalRule`,
    /// `image`, `taskRef`, ...).
    pub kind: String,
    /// A heading's level, 0 otherwise.
    pub level: u8,
    /// The nodes the line sits in, from the box down (`bulletList`, `listItem`, `blockquote`,
    /// `callout`, `taskRef` for a task's notes, ...): indentation, quote bars, list depth.
    pub containers: Vec<String>,
    /// On a list item's first line: a bullet, or the item's number as exports write it (`1.`).
    pub marker: Option<String>,
    /// On a checklist item's first line: whether it is ticked.
    pub checked: Option<bool>,
    /// On a task's title line: the task's id (its title comes from the task list).
    pub task_id: Option<String>,
    /// A text line's formatting. The runs cover the line's text contiguously and in order
    /// (unmarked stretches are runs with empty `marks`; an empty line has no runs). Empty on
    /// object lines. Changes only with `text_revision`.
    pub runs: Vec<ViewRun>,
    /// The inline atoms (one U+FFFC each) of a text line. Empty on object lines.
    pub atoms: Vec<ViewAtom>,
    /// On an object line (rule, image, file attachment, task reference, ...): the node's
    /// attributes as a JSON object. None on text lines.
    pub attrs_json: Option<String>,
    /// On the first line inside a callout: its emoji (💡 when the callout has none), None
    /// elsewhere. Set it with `command("setCalloutEmoji", {emoji})`. Changes only with
    /// `text_revision`.
    #[uniffi(default = None)]
    pub callout_emoji: Option<String>,
    /// On a code block's line: its language id from `code_languages()` ("" = auto-detect),
    /// None elsewhere. Set it with `command("setCodeLanguage", {language})`.
    #[uniffi(default = None)]
    pub code_language: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum ViewMarkKind {
    Bold,
    Italic,
    Underline,
    Strike,
    Code,
    Link,
    TextColor,
    Highlight,
    Comment,
    Unknown,
}

/// One mark. `value`: the href of a link; the colour name of a text colour or highlight (None
/// on a highlight: the default one); the thread id of a comment; the mark's name for
/// `Unknown`. Marks of one kind can overlap (several comments): all appear.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ViewMark {
    pub kind: ViewMarkKind,
    pub value: Option<String>,
}

/// A stretch of a line's text with one set of marks. `from` and `len` are UTF-16 units,
/// relative to the line's start. An atom (U+FFFC) in the line is covered too, with its own
/// marks.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ViewRun {
    pub from: u32,
    pub len: u32,
    pub marks: Vec<ViewMark>,
}

/// An inline atom in a text line. "Is me" for a mention and "missing" for a page link are the
/// app's to decide (it knows its user id and its page tree).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ViewAtom {
    /// Line-relative UTF-16 offset of the atom's U+FFFC.
    pub offset: u32,
    /// The node type: `mention`, `pageLink`, `image`, ...
    pub kind: String,
    /// A mention's label; a page link's title if the node stores one, else its page id; an
    /// image's alt text; otherwise the kind.
    pub label: String,
    /// The node's attributes as a JSON object (`id`/`label` of a mention, `pageId`, ...).
    pub attrs_json: String,
}

/// What is on at the selection, for a ribbon's pressed states.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ViewActive {
    /// A caret: the stored marks (a toggle waiting for the next typed text) if any, else the
    /// marks before the caret. A range: the marks present on all its text.
    pub marks: Vec<ViewMark>,
    /// The node type of the selection's block (`paragraph`, `heading`, `codeBlock`, ...; the
    /// selected node's type for a node selection).
    pub block: String,
    /// The heading's level, 0 when the block is not a heading.
    pub heading_level: u8,
    /// The innermost list around the block: `bulletList`, `orderedList` or `taskList`.
    pub list: Option<String>,
    pub in_quote: bool,
    pub in_code: bool,
}

/// The marked text while composing, as offsets in `text_for_view()`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct ViewMarked {
    /// `markedTextRange`.
    pub from: u32,
    pub to: u32,
    /// The selection inside it (absolute offsets, within `from..=to`).
    pub sel_from: u32,
    pub sel_to: u32,
}

/// The box as the platform's text input and layout see it (EDITOR.md 10.1).
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ViewState {
    /// `text_for_view()`: a line per block, joined by line feeds; U+FFFC for atoms and object
    /// lines.
    pub text: String,
    /// Its length in UTF-16 units.
    pub len: u32,
    pub lines: Vec<ViewLine>,
    /// `selectedTextRange`: the selection as offsets (a node selection is its U+FFFC,
    /// select-all is `0..len`).
    pub selection: ViewRange,
    pub marked: Option<ViewMarked>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct TextRange {
    pub from: u32,
    pub to: u32,
}

/// Someone else's caret or selection in this box.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct RemoteCursor {
    pub user_id: String,
    pub anchor: u32,
    pub head: u32,
}

/// One choice of the code block language select.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CodeLanguage {
    /// What `language` holds ("" for auto-detect).
    pub id: String,
    pub label: String,
}

/// The table around the caret, for a table ribbon tab: which of its buttons are on or can work.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct TableState {
    /// The first row is made of header cells.
    pub header_row: bool,
    /// More than one cell is selected (the caret and the other end of the selection are in
    /// different cells): `mergeCells` works.
    pub can_merge: bool,
    /// The caret's cell spans columns or rows: `splitCell` works.
    pub can_split: bool,
}

/// What to draw.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct EditorState {
    /// The box's tree as ProseMirror JSON (`{"type":"doc","content":[...]}`).
    pub doc_json: String,
    pub selection: EditorSelection,
    /// The task line whose title has the keyboard, when not the box's text.
    pub focus_task_id: Option<String>,
    pub suggestion: Option<EditorSuggestion>,
    /// The IME's marked text, while composing (draw it underlined).
    pub composing: Option<TextRange>,
    pub remote_cursors: Vec<RemoteCursor>,
    /// For the view's `UndoManager` (`canUndo`, `canRedo`) and the undo buttons.
    pub can_undo: bool,
    pub can_redo: bool,
}

fn pos(p: usize) -> u32 {
    p.min(u32::MAX as usize) as u32
}

/// Someone else's caret in this box, as offsets in the view's text.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ViewCursor {
    pub user_id: String,
    pub anchor: u32,
    pub head: u32,
}

/// Everything a native view needs for one frame, in view offsets (EDITOR.md 10.1): one call
/// per redraw. Skip the work when `revision` hasn't moved since the last frame, and the text
/// layout when `text_revision` hasn't.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct ViewRender {
    /// `revision()` when this was read.
    pub revision: u64,
    /// Moves only when `text` or `lines` changed (relayout); a selection move doesn't move it.
    pub text_revision: u64,
    /// The text, its length (UTF-16 units), the line table, the selection and the marked text,
    /// as `view_state()` gives them.
    pub view: ViewState,
    /// The open suggestion menu (`view_from` / `view_to` anchor the popup).
    pub suggestion: Option<EditorSuggestion>,
    /// The task line whose title has the keyboard, when not the box's text.
    pub focus_task_id: Option<String>,
    pub remote_cursors: Vec<ViewCursor>,
    pub can_undo: bool,
    pub can_redo: bool,
    /// Marks and block type at the selection. Moves with `revision`, not `text_revision`
    /// (a caret move or a stored-mark toggle changes it with no text change).
    pub active: ViewActive,
}

fn origin_is(txn: &nv_model::yrs::TransactionMut, name: &[u8]) -> bool {
    txn.origin().map(|o| o.as_ref()) == Some(name)
}

fn locked<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// The bridge between the session's doc and a live page's doc. Others' changes on the page are
/// queued by an observer (on whatever thread made them, the sync thread mostly) and merged into
/// the editor at the start of the next session call; the session's own writes are queued by an
/// observer on its doc and written into the page at the end of the call. Each side skips what
/// came from the other, so nothing echoes.
struct Live {
    page: Doc,
    doc: Doc,
    /// The observers' key, and the origin of the session's writes into the page
    /// (`nv-editor-live:<n>`, one per session: other sessions on the page take them as others'
    /// changes; nv-sync sends them like any local edit).
    key: Origin,
    inbox: Arc<Mutex<Vec<Vec<u8>>>>,
    outbox: Arc<Mutex<Vec<Vec<u8>>>>,
}

impl Live {
    fn start(page: Doc, doc: Doc) -> Result<Live, EditorError> {
        static NEXT: AtomicU64 = AtomicU64::new(1);
        let key = Origin::from(
            format!("nv-editor-live:{}", NEXT.fetch_add(1, Ordering::Relaxed)).as_str(),
        );
        let inbox: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
        let outbox: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
        {
            let (inbox, mine) = (inbox.clone(), key.clone());
            page.observe_update_v1(key.clone(), move |txn, e| {
                if !origin_is(txn, mine.as_ref()) {
                    locked(&inbox).push(e.update.clone());
                }
            })
            .map_err(invalid)?;
        }
        {
            let outbox = outbox.clone();
            let observed = doc.observe_update_v1(key.clone(), move |txn, e| {
                if !origin_is(txn, REMOTE.as_bytes()) {
                    locked(&outbox).push(e.update.clone());
                }
            });
            if let Err(e) = observed {
                let _ = page.unobserve_update_v1(key.clone());
                return Err(invalid(e));
            }
        }
        Ok(Live {
            page,
            doc,
            key,
            inbox,
            outbox,
        })
    }

    /// Others' changes since the last call, as one update.
    fn take_inbox(&self) -> Option<Vec<u8>> {
        let updates = std::mem::take(&mut *locked(&self.inbox));
        match updates.len() {
            0 => None,
            1 => updates.into_iter().next(),
            _ => nv_model::yrs::merge_updates_v1(&updates).ok(),
        }
    }

    /// Write the session's new changes into the page.
    fn flush(&self) {
        let updates = std::mem::take(&mut *locked(&self.outbox));
        if updates.is_empty() {
            return;
        }
        let mut txn = self.page.transact_mut_with(self.key.clone());
        for u in updates {
            if let Ok(u) = Update::decode_v1(&u) {
                let _ = txn.apply_update(u);
            }
        }
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        let _ = self.page.unobserve_update_v1(self.key.clone());
        let _ = self.doc.unobserve_update_v1(self.key.clone());
    }
}

struct Inner {
    ed: Editor,
    live: Option<Live>,
    /// The box (`box:<id>` or `default`) and, open live, the page: for `task_place`.
    field: String,
    page_id: Option<String>,
    /// The note's bulk selection of task lines.
    task_picks: nv_editor::task_model::TaskPicks,
    revision: u64,
    text_revision: u64,
    /// The last view text, the tree it was built from, and the revision it was checked at.
    view: Option<(u64, Node, Arc<ViewText>)>,
}

impl Inner {
    /// Others' changes on the live page, into the editor.
    fn pull(&mut self) {
        if let Some(update) = self.live.as_ref().and_then(Live::take_inbox) {
            let _ = self.ed.apply_update(&update);
            self.revision += 1;
        }
    }

    /// The view text, built again only when the tree changed.
    fn view(&mut self) -> Arc<ViewText> {
        if let Some((rev, tree, v)) = &mut self.view {
            if *rev == self.revision {
                return v.clone();
            }
            if *tree == self.ed.doc {
                *rev = self.revision;
                return v.clone();
            }
        }
        let v = Arc::new(self.ed.text_for_view());
        if self.view.as_ref().is_none_or(|(_, _, old)| **old != *v) {
            self.text_revision += 1;
        }
        self.view = Some((self.revision, self.ed.doc.clone(), v.clone()));
        v
    }
}

/// Blocks taken out of a box (`take_block`, `take_picks`, `copy_block`), to put in a box
/// (`insert_block_at`). `json` is what `insert_block_at` reads (keep it as it is); `html` and
/// `text` are the same blocks as clipboard forms, for a drag preview or a plain-text fallback.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct BlockSlice {
    pub json: String,
    pub html: String,
    pub text: String,
}

/// What a point is on (`pick_hit`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum PickHit {
    /// Neither a pick nor the live selection.
    Outside,
    /// A picked range.
    Pick,
    /// The live selection.
    Selection,
}

/// A row a dragged line can drop next to (`EditorSession::line_drop_rows`): its own line as
/// view offsets (`offset..end`: a list line's first paragraph, a task's title line, any other
/// block whole) and the containers that line sits in (as `ViewLine::containers`; the app
/// indents it the same way, to know where its text starts).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct LineDropRow {
    pub offset: u32,
    pub end: u32,
    pub containers: Vec<String>,
}

/// A place a dragged line can go at a gap (`EditorSession::line_drop_spots`): the containers
/// its text would sit in (the app measures where that starts, as for a view line with these
/// containers), whether it gets a new list of its own there, and the hint to show beside the
/// indicator (`Subtask of “…”`, `Note of “…”`, `Under “…”`), if any.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct LineDropSpot {
    pub containers: Vec<String>,
    pub new_list: bool,
    pub hint: Option<String>,
}

/// Which gap the pointer's height picks (`line_drop_gap`): `gap` lies between rows `gap - 1`
/// and `gap` (0: above the first row; the row count: below the last); `hovered` is the row at
/// the pointer's height (or the nearest one).
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct LineDropGap {
    pub gap: u32,
    pub hovered: u32,
}

/// Line drag, the pointer's height (docs/design/drag-drop-rules.md 2): the rows' own lines on
/// screen (`tops`, `bottoms`, in row order, any unit), the pointer's `y`. Its x plays no part.
/// None without rows.
#[uniffi::export]
pub fn line_drop_gap(tops: Vec<f64>, bottoms: Vec<f64>, y: f64) -> Option<LineDropGap> {
    nv_editor::line_drop::drop_gap(&tops, &bottoms, y).map(|(g, h)| LineDropGap {
        gap: g as u32,
        hovered: h as u32,
    })
}

/// Line drag, the pointer's x (drag-drop-rules.md 4): `xs` is where each spot's text would start
/// on screen (points), `hovered_x` where the hovered row's text starts, `x` the pointer. Starts
/// at the spot nearest the hovered row's level; 24 pt past a deeper level's text goes there,
/// more than 48 pt left goes one level out and one more each further 24 pt. Never outside the
/// spots. The index of the spot to drop at; None without spots.
#[uniffi::export]
pub fn line_drop_pick(xs: Vec<f64>, hovered_x: f64, x: f64) -> Option<u32> {
    nv_editor::line_drop::drop_pick(&xs, hovered_x, x).map(|i| i as u32)
}

/// How far left of a box its gutter counts as the box for a line drag (points).
#[uniffi::export]
pub fn line_drop_gutter() -> f64 {
    nv_editor::line_drop::GUTTER
}

/// Join slices taken from several boxes (`take_picks` in each, in reading order) into one, to
/// put in the target with a single `insert_block_at`. The blocks keep their order; lists of
/// different boxes stay separate lists. `InvalidArgs` when a slice's JSON isn't a slice.
#[uniffi::export]
pub fn merge_block_slices(slices: Vec<BlockSlice>) -> Result<BlockSlice, EditorError> {
    let mut nodes = Vec::new();
    for s in &slices {
        let value: serde_json::Value =
            serde_json::from_str(&s.json).map_err(|e| EditorError::InvalidArgs {
                message: e.to_string(),
            })?;
        nodes.extend(
            nv_editor::blocks::BlockSlice::from_json(&value)
                .map_err(|message| EditorError::InvalidArgs { message })?
                .nodes,
        );
    }
    Ok(slice_record(nv_editor::blocks::BlockSlice { nodes }))
}

fn slice_record(s: nv_editor::blocks::BlockSlice) -> BlockSlice {
    BlockSlice {
        json: s.to_json().to_string(),
        html: s.html(),
        text: s.text(),
    }
}

fn view_ranges(v: &ViewText, ranges: &[nv_editor::picks::RangePick]) -> Vec<ViewRange> {
    ranges
        .iter()
        .map(|r| ViewRange {
            anchor: pos(v.to_offset(r.from)),
            head: pos(v.to_offset(r.to)),
        })
        .collect()
}

/// One text box of a page, open for editing.
#[derive(uniffi::Object)]
pub struct EditorSession {
    inner: Mutex<Inner>,
    task_copies: TaskCopies,
}

impl EditorSession {
    fn new(
        ed: Editor,
        live: Option<Live>,
        field: String,
        page_id: Option<String>,
        task_copies: TaskCopies,
    ) -> Arc<EditorSession> {
        let inner = Inner {
            ed,
            live,
            field,
            page_id,
            task_picks: Default::default(),
            revision: 1,
            text_revision: 0,
            view: None,
        };
        if let Some(l) = &inner.live {
            l.flush();
        }
        Arc::new(EditorSession {
            inner: Mutex::new(inner),
            task_copies,
        })
    }

    /// Every undo (or redo) step's stamp, oldest first, for linking steps across boxes.
    pub(crate) fn page_stamps(&self, undo: bool) -> Vec<u64> {
        self.read(|i| i.ed.page_stamps(undo))
    }

    /// The stamp of the newest undo (or redo) step, for the page's undo.
    pub(crate) fn page_top(&self, undo: bool) -> Option<u64> {
        self.read(|i| {
            if undo {
                i.ed.top_undo_seq()
            } else {
                i.ed.top_redo_seq()
            }
        })
    }

    /// The next edit starts a new undo step (see `LivePage::mark_undo_step`).
    pub(crate) fn stop_page_capture(&self) {
        self.lock().ed.checkpoint();
    }

    /// The session, with others' changes on a live page brought in.
    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        let mut inner = locked(&self.inner);
        inner.pull();
        inner
    }

    /// The engine position of a view offset.
    fn pos_of(&self, offset: u32) -> usize {
        self.read(|i| i.view().to_pos(offset as usize))
    }

    /// A call that only reads.
    fn read<R>(&self, f: impl FnOnce(&mut Inner) -> R) -> R {
        f(&mut self.lock())
    }

    /// A call that may change something: the revision moves, and a live page gets the edits.
    fn with<R>(&self, f: impl FnOnce(&mut Editor) -> R) -> R {
        let mut inner = self.lock();
        // Where the caret is now (moved since the last change, maybe) is what undo of a change
        // made by this call puts back.
        inner.ed.note_selection();
        let r = f(&mut inner.ed);
        inner.revision += 1;
        if let Some(l) = &inner.live {
            l.flush();
        }
        r
    }

    /// Run a local edit: an open composition is committed first, and the result is written.
    fn edit<R>(&self, f: impl FnOnce(&mut Editor) -> R) -> R {
        self.with(|ed| {
            ed.end_composition();
            let r = f(ed);
            ed.finish();
            r
        })
    }
}

fn check_field(doc: &Doc, field: &str) -> Result<(), EditorError> {
    if field != "default" {
        let page = nv_model::Page::read(doc);
        let known = field
            .strip_prefix("box:")
            .is_some_and(|id| page.boxes.iter().any(|b| b.id == id));
        if !known {
            return Err(EditorError::NoSuchBox {
                field: field.into(),
            });
        }
    }
    Ok(())
}

impl EditorSession {
    /// `open` with the clock undo groups by (`Clock::manual()` in tests; `open` uses the
    /// monotonic clock). Not in the foreign API.
    pub fn open_with_clock(
        update: Vec<u8>,
        field: String,
        tasks: Arc<dyn TaskCallbacks>,
        clock: Clock,
    ) -> Result<Arc<EditorSession>, EditorError> {
        let doc = nv_model::doc_from_update(&update).map_err(invalid)?;
        check_field(&doc, &field)?;
        let copies = TaskCopies::default();
        let ed = Editor::open(
            doc,
            &field,
            Box::new(Host(tasks, None, copies.clone())),
            clock,
        );
        Ok(EditorSession::new(ed, None, field, None, copies))
    }

    /// `open_live` with the clock undo groups by. Not in the foreign API.
    pub fn open_live_with_clock(
        page: &LivePage,
        field: String,
        tasks: Arc<dyn TaskCallbacks>,
        clock: Clock,
    ) -> Result<Arc<EditorSession>, EditorError> {
        let page_undo = &page.page_undo;
        let page_id = page.page_id();
        let page = page.doc().clone();
        // The session works on its own copy of the page, so the engine's tree never moves under
        // it mid-call: others' changes come in at its calls. Observe first, then copy: a change
        // in between is in both, and applying it twice changes nothing.
        let doc = nv_model::new_doc();
        let live = Live::start(page.clone(), doc.clone())?;
        let full = page
            .transact()
            .encode_state_as_update_v1(&StateVector::default());
        let u = Update::decode_v1(&full).map_err(invalid)?;
        doc.transact_mut_with(REMOTE)
            .apply_update(u)
            .map_err(invalid)?;
        check_field(&doc, &field)?;
        let copies = TaskCopies::default();
        let ed = Editor::open(
            doc,
            &field,
            Box::new(Host(tasks, Some(page_id.clone()), copies.clone())),
            clock,
        );
        let session = EditorSession::new(ed, Some(live), field, Some(page_id), copies);
        // Join the page's undo: this session's steps are stamped from its counter from now on.
        locked(&session.inner)
            .ed
            .set_page_seq(page_undo.seq.clone());
        page_undo.register(&session);
        Ok(session)
    }
}

/// The task model in a box (docs/design/task-model.md; `nv_editor::task_model`): where pasted
/// tasks go, the tasks a selection covers, link chips, subtask ↔ checklist item, the note's bulk
/// selection of task lines. The moves and copies themselves are the Core's (`move_tasks`,
/// `paste_task_clip`); the server puts the lines in and a live box gets them.
#[uniffi::export]
impl EditorSession {
    /// Where tasks pasted (or dropped) at the caret go, with this box (and, open live, its page;
    /// else set `page_id`). Pass it to `Core::paste_task_clip` or `Core::move_tasks`.
    pub fn task_place(&self) -> crate::TaskPlace {
        self.read(|i| {
            let s = i.ed.task_place();
            let box_id = i.field.strip_prefix("box:").map(str::to_string);
            crate::TaskPlace {
                page_id: if s.parent_task_id.is_some() {
                    None
                } else {
                    i.page_id.clone()
                },
                box_id: if s.parent_task_id.is_some() {
                    None
                } else {
                    box_id
                },
                index: s.index.map(|x| x as u32),
                after_task_id: s.after_task_id,
                parent_task_id: s.parent_task_id,
            }
        })
    }

    /// The task lines the selection (and picks) cover, top-level ones in order; a caret in a
    /// task's title counts. For Cmd/Ctrl+X/C on tasks and the line menu.
    pub fn selected_task_ids(&self) -> Vec<String> {
        self.read(|i| i.ed.selected_task_ids())
    }

    /// Every task line in the box, in order (subtasks too).
    pub fn box_task_ids(&self) -> Vec<String> {
        self.read(|i| nv_editor::tasks::task_ids(&i.ed.doc))
    }

    /// The selection's whole blocks as editor JSON (a task clipboard's `fragment_json`).
    pub fn selection_json(&self) -> String {
        self.read(|i| i.ed.selection_json().to_string())
    }

    /// After a task cut took the selection (`TaskModel::clip` with `fragment_json`): delete the
    /// selected text around the task lines, which stay until a paste moves them. The text is on
    /// the task clipboard and comes back with the paste, so it must not stay here as well. One
    /// undo step. False when there was nothing but task lines.
    pub fn cut_around_tasks(&self) -> bool {
        self.edit(|ed| ed.cut_around_tasks())
    }

    /// Paste editor JSON blocks at the caret (a task clipboard's `fragment_without_tasks`).
    pub fn paste_fragment_json(&self, json: String) -> bool {
        let Ok(v) = serde_json::from_str::<serde_json::Value>(&json) else {
            return false;
        };
        self.edit(|ed| ed.paste_json(&v))
    }

    /// "Copy link" pasted: a `taskLink` chip per task at the caret. The view draws a chip
    /// (`ViewAtom` kind `taskLink`, label the task id) with the task's live title and a tick box.
    pub fn insert_task_links(&self, task_ids: Vec<String>) -> bool {
        self.edit(|ed| ed.insert_task_links(&task_ids))
    }

    /// "Make checklist item": the task line becomes a checklist line (`checked`: the task was
    /// done); its task goes to Trash with the usual delete (Undo brings it back).
    pub fn task_to_checklist_item(&self, task_id: String, checked: bool) -> bool {
        self.edit(|ed| ed.task_to_checklist_item(&task_id, checked))
    }

    /// "Make subtask": the checklist line at the caret (in a task's notes) becomes a subtask
    /// line, a new task. Returns its id.
    pub fn checklist_item_to_subtask(&self) -> Option<String> {
        self.edit(|ed| ed.checklist_item_to_subtask())
    }

    /// The line's "Add subtask": an empty subtask line at the end of the task's notes, its
    /// title focused. Returns its id.
    pub fn add_subtask(&self, parent_task_id: String) -> Option<String> {
        self.edit(|ed| ed.add_subtask(&parent_task_id))
    }

    /// Take task lines out without deleting their tasks (after `Core::detach_tasks` or a move
    /// away, for a box that isn't live; a live box gets the server's change).
    pub fn drop_task_lines(&self, task_ids: Vec<String>) -> bool {
        self.edit(|ed| ed.drop_task_lines(&task_ids))
    }

    /// The note's bulk selection: the selected task lines, in order (lines gone are dropped).
    pub fn task_picks(&self) -> Vec<String> {
        self.read(|i| {
            let doc = i.ed.doc.clone();
            i.task_picks.prune(&doc);
            i.task_picks.ids.clone()
        })
    }

    /// Cmd/Ctrl-click a task's tick-box gutter, or a tap in selection mode: in or out.
    pub fn task_pick_toggle(&self, task_id: String) {
        self.with_picks(|p, doc| p.toggle(doc, &task_id));
    }

    /// Shift-click: every task line from the last one clicked to this one.
    pub fn task_pick_extend(&self, task_id: String) {
        self.with_picks(|p, doc| p.extend_to(doc, &task_id));
    }

    /// "Select all tasks" (Cmd/Ctrl+Shift+A, box menu).
    pub fn task_pick_all(&self) {
        self.with_picks(|p, doc| p.all(doc));
    }

    pub fn task_pick_clear(&self) {
        self.with_picks(|p, _| p.clear());
    }
}

impl EditorSession {
    fn with_picks(&self, f: impl FnOnce(&mut nv_editor::task_model::TaskPicks, &Node)) {
        let mut inner = self.lock();
        let doc = inner.ed.doc.clone();
        f(&mut inner.task_picks, &doc);
        inner.revision += 1;
    }
}

#[uniffi::export]
impl EditorSession {
    /// Open `field` (`box:<id>`, or `default` on an old single-column page) of a page document
    /// (a full Yjs update). Opening writes nothing: a box without a trailing
    /// paragraph shows one, and it goes into the document with the first edit.
    #[uniffi::constructor]
    pub fn open(
        update: Vec<u8>,
        field: String,
        tasks: Arc<dyn TaskCallbacks>,
    ) -> Result<Arc<EditorSession>, EditorError> {
        EditorSession::open_with_clock(update, field, tasks, Clock::default())
    }

    /// Open `field` of a page open live (`Core::open_live_page`), once the box is there (after
    /// `Synced`, or a stored copy). The session's edits go into the live page as they are made,
    /// so they are sent and kept like `LivePage::apply_update`'s, and others' changes on the
    /// live page come into the session at its next call (the selection follows its text): on
    /// the live page's `on_change`, redraw from `view_render()`. No `apply_update` or
    /// `encode_update_since` round trips. Undo takes back only this session's edits. Other
    /// sessions on the page take this one's edits as others' changes, and the other way round.
    #[uniffi::constructor]
    pub fn open_live(
        page: Arc<LivePage>,
        field: String,
        tasks: Arc<dyn TaskCallbacks>,
    ) -> Result<Arc<EditorSession>, EditorError> {
        EditorSession::open_live_with_clock(&page, field, tasks, Clock::default())
    }

    /// Moves whenever something to draw may have changed: a call that edits, moves the
    /// selection or composes, or others' changes arriving on a live page. Cheap: a view polls
    /// it, or compares `view_render().revision`, and skips the frame when it hasn't moved.
    pub fn revision(&self) -> u64 {
        self.read(|i| i.revision)
    }

    /// One frame: text, line table, selection, marked text, suggestion menu, remote carets and
    /// undo state, all in view offsets (EDITOR.md 10.1). The line table is built again only
    /// when the text changed (`text_revision`).
    pub fn view_render(&self) -> ViewRender {
        self.read(|i| {
            let v = i.view();
            let ed = &i.ed;
            ViewRender {
                revision: i.revision,
                text_revision: i.text_revision,
                view: view_state(ed, &v),
                suggestion: suggestion(ed, &v),
                focus_task_id: focus_task(ed),
                remote_cursors: ed
                    .remote_cursors
                    .iter()
                    .map(|c| ViewCursor {
                        user_id: c.user_id.clone(),
                        anchor: pos(v.to_offset(c.anchor)),
                        head: pos(v.to_offset(c.head)),
                    })
                    .collect(),
                can_undo: ed.can_undo(),
                can_redo: ed.can_redo(),
                active: view_active(ed),
            }
        })
    }

    /// Typed text (runs input rules). While composing, it replaces the marked text (as an IME
    /// commit does).
    pub fn insert_text(&self, text: String) {
        self.with(|ed| {
            if ed.is_composing() {
                ed.commit_composition(&text);
            } else {
                ed.insert_text(&text);
            }
            ed.finish();
        })
    }

    /// A key chord (`Enter`, `Shift+Tab`, `Mod+b`, ...). False when the engine didn't use it
    /// (the view's: Tab to the next box, say).
    pub fn key(&self, chord: String) -> bool {
        self.edit(|ed| ed.key(&chord))
    }

    /// A command by name, with its arguments as a JSON object (`""` for none). The names are
    /// the editor suite's (`toggleMark {mark}`, `setHeading {level}`, `insertTask {title}`, ...)
    /// plus the views' (`pickSlash`, `pickPage`, `pickMention`, `focusTitle {id}`, ...);
    /// see `nv_editor::command`.
    pub fn command(&self, name: String, args_json: String) -> Result<bool, EditorError> {
        let args: serde_json::Value = if args_json.trim().is_empty() {
            serde_json::json!({})
        } else {
            serde_json::from_str(&args_json).map_err(|e| EditorError::InvalidArgs {
                message: e.to_string(),
            })?
        };
        if !args.is_object() {
            return Err(EditorError::InvalidArgs {
                message: "not a JSON object".into(),
            });
        }
        self.edit(|ed| ed.command(&name, &args))
            .map_err(|_| EditorError::UnknownCommand { name })
    }

    /// The task lines the view hides now ("Show completed tasks" off: a completed task without an
    /// open task under it), by task id; what is under them is hidden too. Call it whenever that
    /// changes. Tab, Shift+Tab, Enter, Backspace, moving lines and drags then act on the lines on
    /// screen and never put anything under a hidden one. Changes no text and no revision, and
    /// leaves a composition open.
    pub fn set_hidden_tasks(&self, ids: Vec<String>) {
        locked(&self.inner).ed.hidden_tasks = ids;
    }

    /// Enter on a task line made a new task that takes the old one's settings, and the page has
    /// no core task store (`Core::page_tasks`) to do it: the copies still to make, oldest first,
    /// each returned once. An app with its own `TaskCallbacks` calls this after a key and, once
    /// its create of `to` is through, `Core::copy_task_settings(from, to)`. Always empty for a
    /// box opened with the core's store.
    pub fn take_task_copies(&self) -> Vec<TaskSettingsCopy> {
        std::mem::take(&mut *self.task_copies.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// The tasks whose notes hold the caret, or the task line whose title is focused, outermost
    /// first. After Tab the app unfolds these, so the line doesn't vanish into a folded task.
    pub fn enclosing_tasks(&self) -> Vec<String> {
        self.read(|i| i.ed.enclosing_tasks())
    }

    /// A tap or click on a checklist item's box: ticks or unticks the item whose line holds view
    /// offset `offset` (a line's `offset` in `text_for_view()`), as the web's checkbox does (the
    /// item's `checked` attribute, saved and synced like any edit). The caret doesn't move. False
    /// when the offset is not on a checklist item.
    pub fn toggle_checked(&self, offset: u32) -> bool {
        let pos = self.read(|i| i.view().to_pos(offset as usize));
        self.edit(|ed| ed.set_checked(pos, None))
    }

    /// Drag a block (the web's drag handle): the block holding view offset `from` moves before
    /// (`after` false) or after the block holding view offset `to`, both offsets in
    /// `text_for_view()` (any offset on one of the block's lines, e.g. a line's `offset`). A block
    /// is a list item when the offset is in a list (its sub-points go with it), else the
    /// top-level block (a task moves with its notes). A list item dropped on another list's item
    /// of the same kind joins that list; otherwise it keeps its own list type in a list of its
    /// own. Blocks move within the box only (the web has no drag between boxes). False when
    /// nothing moved (same place, `to` inside the moved block, an offset in no block). One
    /// undo step; the caret ends in the moved block. Same as `command("moveBlockTo", ...)` with
    /// engine positions.
    pub fn move_block(&self, from: u32, to: u32, after: bool) -> bool {
        let (f, t) = self.read(|i| {
            let v = i.view();
            (v.to_pos(from as usize), v.to_pos(to as usize))
        });
        self.edit(|ed| ed.move_block_to(f, t, after))
    }

    // ───────────── Dragging a line (docs/design/drag-drop-rules.md) ─────────────
    //
    // The same rules on every app and the web (`lineDropCore.ts`): the dragged line is the row
    // holding view offset `from` (a list line, a task's own line, a note's paragraph, any other
    // block). The app measures the rows (`line_drop_rows`), lets the pointer's height pick a gap
    // (`line_drop_gap`), measures the spots there (`line_drop_spots`), lets the pointer's x pick
    // one (`line_drop_pick`), shows one indicator line at that indent with the spot's hint, and on
    // drop calls `line_drop`. A task dropped mid-list goes under the list line above (the list
    // stays one); dropped in a task's notes it becomes that task's subtask, its parent going to
    // the task store as for Tab.

    /// The rows the line dragged from `from` can drop between, top to bottom (its own rows left
    /// out). Empty when there is nothing to drag there.
    pub fn line_drop_rows(&self, from: u32) -> Vec<LineDropRow> {
        let f = self.pos_of(from);
        self.read(|i| {
            let Some(src) = i.ed.line_source(f) else {
                return Vec::new();
            };
            let rows = i.ed.line_drop_rows(&src);
            let v = i.view();
            rows.iter()
                .filter_map(|r| {
                    let first = v.lines.iter().find(|l| l.pos >= r.pos)?;
                    let last = v
                        .lines
                        .iter()
                        .rev()
                        .find(|l| l.pos < r.line_end.max(r.pos + 1))?;
                    Some(LineDropRow {
                        offset: pos(first.offset),
                        end: pos((last.offset + last.len).max(first.offset)),
                        containers: r.containers.clone(),
                    })
                })
                .collect()
        })
    }

    /// The spots at the gap between rows `above` and `below` (indices into `line_drop_rows`;
    /// None: the top or the bottom of the box), deepest first.
    pub fn line_drop_spots(
        &self,
        from: u32,
        above: Option<u32>,
        below: Option<u32>,
    ) -> Vec<LineDropSpot> {
        let f = self.pos_of(from);
        self.read(|i| {
            let Some(src) = i.ed.line_source(f) else {
                return Vec::new();
            };
            let rows = i.ed.line_drop_rows(&src);
            let a = above.and_then(|k| rows.get(k as usize));
            let b = below.and_then(|k| rows.get(k as usize));
            i.ed.line_drop_spots(&src, a, b)
                .into_iter()
                .map(|s| LineDropSpot {
                    containers: s.containers,
                    new_list: s.wrap.is_some(),
                    hint: s.hint,
                })
                .collect()
        })
    }

    /// Drop the line dragged from `from` at spot `spot` of the gap between rows `above` and
    /// `below` (as `line_drop_spots` gave them). One undo step; the caret lands in the moved
    /// line. False when nothing moved (dropped where it is, or a stale index).
    pub fn line_drop(&self, from: u32, above: Option<u32>, below: Option<u32>, spot: u32) -> bool {
        let f = self.pos_of(from);
        self.edit(|ed| {
            let Some(src) = ed.line_source(f) else {
                return false;
            };
            let rows = ed.line_drop_rows(&src);
            let a = above.and_then(|k| rows.get(k as usize));
            let b = below.and_then(|k| rows.get(k as usize));
            let spots = ed.line_drop_spots(&src, a, b);
            match spots.get(spot as usize) {
                Some(s) => ed.line_drop(&src, s),
                None => false,
            }
        })
    }

    // ───────────── Picked lines (Word-style multi-selection) ─────────────
    //
    // Picks are exact ranges of this box's text kept beside the selection (the web's
    // `linePicks.ts`): Ctrl/Cmd-click, -drag, -double-click and -triple-click keep the earlier
    // selection as a pick while the new selection is made as usual. All offsets are view offsets
    // (`text_for_view()`). Picks move with their text through edits (others' too), are merged when
    // they touch, and are dropped when their text is gone. They are per box: the app combines the
    // boxes of a page. The operations below act on the picks plus the live selection.

    /// The picked ranges and the live selection, merged and in order (`anchor` < `head`): what
    /// to draw as picked, and what the pick operations act on. Redraw when `revision()` moves.
    pub fn pick_ranges(&self) -> Vec<ViewRange> {
        self.read(|i| {
            let ranges = i.ed.pick_ranges();
            let v = i.view();
            view_ranges(&v, &ranges)
        })
    }

    /// The picks only, without the live selection: what Ctrl/Cmd gestures have kept so far.
    pub fn picks(&self) -> Vec<ViewRange> {
        self.read(|i| {
            let ranges = i.ed.picks();
            let v = i.view();
            view_ranges(&v, &ranges)
        })
    }

    /// How many ranges are picked (not counting the live selection).
    pub fn pick_count(&self) -> u32 {
        self.read(|i| i.ed.pick_count() as u32)
    }

    /// First press of a Ctrl/Cmd gesture (click, drag, double- or triple-click): the selection
    /// made so far becomes a pick and the caret goes to `offset`; the app then makes the new
    /// selection from there with `set_view_selection` as usual (the live one). A click without
    /// a drag adds nothing but keeps what was picked. A Ctrl/Cmd-click on a link should not call it.
    pub fn pick_click(&self, offset: u32) {
        let p = self.pos_of(offset);
        self.with(|ed| {
            ed.end_composition();
            ed.pick_click(p)
        })
    }

    /// Turn the live selection into a pick and leave a caret at its end (before a right-click
    /// menu on picked text, so the last selection is not forgotten). False when there was none.
    pub fn pick_commit_selection(&self) -> bool {
        self.with(|ed| ed.pick_commit_live())
    }

    /// Add `from..to` (view offsets) as a pick: Ctrl-drag, Ctrl-double-click on a word. A range
    /// that touches or overlaps another is merged with it; a caret, whitespace alone, or a range
    /// ending at the start of the next line (a triple-click) is cut to the text it holds. False
    /// when nothing visible is in it.
    pub fn pick_add(&self, from: u32, to: u32) -> bool {
        let (f, t) = (self.pos_of(from), self.pos_of(to));
        self.with(|ed| ed.pick_add(f, t))
    }

    /// Pick the line (text block) holding `offset`: Ctrl-triple-click.
    pub fn pick_line(&self, offset: u32) -> bool {
        let p = self.pos_of(offset);
        self.with(|ed| ed.pick_line(p))
    }

    /// Toggle the line holding `offset`: picked text on it is unpicked, else the whole line is
    /// picked. True when the line is picked afterwards (a Word-style click on a line's margin).
    pub fn pick_toggle_line(&self, offset: u32) -> bool {
        let p = self.pos_of(offset);
        self.with(|ed| ed.pick_toggle_line(p))
    }

    /// Drop every pick: call it on a plain click (no Ctrl/Cmd, Alt or Shift). `collapse` also
    /// turns the live selection into a caret at its end (Escape; `key("Escape")` does this
    /// itself when anything is picked and no menu is open).
    pub fn pick_clear(&self, collapse: bool) {
        self.with(|ed| ed.pick_clear(collapse))
    }

    /// What `offset` is on: a picked range, the live selection, or neither (a right-click uses it).
    pub fn pick_hit(&self, offset: u32) -> PickHit {
        let p = self.pos_of(offset);
        self.read(|i| match i.ed.pick_hit(p) {
            nv_editor::picks::PickHit::Pick => PickHit::Pick,
            nv_editor::picks::PickHit::Selection => PickHit::Selection,
            nv_editor::picks::PickHit::None => PickHit::Outside,
        })
    }

    /// The picks as plain text, one range per line, in document order.
    pub fn pick_text(&self) -> String {
        self.read(|i| i.ed.pick_text())
    }

    /// Copy the picks: the text and the HTML (each range cut at both ends, formatting kept,
    /// numbered lists continuing their numbers). Nothing changes in the box.
    pub fn pick_copy(&self) -> ClipboardData {
        self.read(|i| {
            let c = i.ed.pick_copy();
            ClipboardData {
                html: c.html,
                text: c.text,
            }
        })
    }

    /// Copy, then delete the picked text (task lines keep their tasks). One undo step.
    pub fn pick_cut(&self) -> ClipboardData {
        let c = self.edit(|ed| ed.pick_cut());
        ClipboardData {
            html: c.html,
            text: c.text,
        }
    }

    /// Delete every picked range (and the live selection). One undo step; the picks clear and
    /// the caret goes where the first range was. False when nothing is picked.
    pub fn pick_delete(&self) -> bool {
        self.edit(|ed| ed.pick_delete())
    }

    /// Tab on every picked line (list items go one level in; a task line nests under the task
    /// above). One undo step; the picks stay on their text. False when nothing changed.
    pub fn pick_indent(&self) -> bool {
        self.edit(|ed| ed.pick_indent())
    }

    /// Shift+Tab on every picked line. One undo step; the picks stay on their text.
    pub fn pick_outdent(&self) -> bool {
        self.edit(|ed| ed.pick_outdent())
    }

    /// Alt+Shift+Up/Down for the picks: each picked block (list item with its nested lines, or
    /// top-level block) moves past the unpicked neighbour above (`up`) or below; a run of picked
    /// blocks moves together. The blocks must be in one list (or all top level). One undo step;
    /// the picks and the selection stay on their text. False when they can't move.
    pub fn pick_move(&self, up: bool) -> bool {
        self.edit(|ed| ed.move_picks(up))
    }

    /// Drag the picks within this box: their blocks (a picked line's list item with its nested
    /// lines, or the top-level block) go before (`after` false) or after the block holding
    /// view offset `to`, as `move_block` does for one block (same list rules). One undo step;
    /// the picks clear and the caret lands in the first block moved. False when nothing is
    /// picked, `to` is in no block or inside a picked block, or nothing would change (the picks
    /// stay). To drop in another box use `take_picks` here and `insert_block_at` there.
    pub fn pick_move_to(&self, to: u32, after: bool) -> bool {
        let t = self.pos_of(to);
        self.edit(|ed| ed.move_picks_to(t, after))
    }

    // ───────────── Blocks between boxes ─────────────

    /// The view-offset range of the text of the block holding `offset` (its list item with its
    /// nested lines, or the top-level block): from its first line's start to its last line's
    /// end. For highlighting what a drag handle would take.
    pub fn block_extent(&self, offset: u32) -> Option<ViewRange> {
        let p = self.pos_of(offset);
        self.read(|i| {
            let (a, b) = i.ed.block_text_range_at(p)?;
            let v = i.view();
            Some(ViewRange {
                anchor: pos(v.to_offset(a)),
                head: pos(v.to_offset(b)),
            })
        })
    }

    /// A copy of the block holding `offset`, leaving the box as it is.
    pub fn copy_block(&self, offset: u32) -> Option<BlockSlice> {
        let p = self.pos_of(offset);
        self.read(|i| i.ed.copy_block(p).map(slice_record))
    }

    /// Take the block holding `offset` out of this box: a list item with its nested lines, or
    /// the top-level block (a task with its notes). One undo step in this box; the caret stays
    /// near. Task lines taken keep their tasks. Pair it with `insert_block_at` in the target
    /// box (or in this one); if the drop is cancelled after taking, `undo()` puts it back.
    pub fn take_block(&self, offset: u32) -> Option<BlockSlice> {
        let p = self.pos_of(offset);
        self.edit(|ed| ed.take_block(p).map(slice_record))
    }

    /// Take the blocks of the picked lines (and the live selection) out of this box as one
    /// slice, in document order. One undo step; the picks clear. None when nothing is picked.
    pub fn take_picks(&self) -> Option<BlockSlice> {
        self.edit(|ed| ed.take_picks().map(slice_record))
    }

    /// The index among the box's top-level blocks of the block holding view offset `offset`
    /// (a line's `offset` in `text_for_view()`), for `LivePage::move_image`: the picture's own
    /// block, or the block a drop line sits before (`after` false) or after (`after` true, the
    /// index past it). None when the offset is in no block.
    pub fn block_index_at(&self, offset: u32, after: bool) -> Option<u32> {
        self.read(|i| {
            let p = i.view().to_pos(offset as usize);
            let mut start = 0usize;
            for (k, n) in i.ed.doc.content.iter().enumerate() {
                let end = start + n.node_size();
                if p >= start && p < end.max(start + 1) {
                    return Some((k + usize::from(after)) as u32);
                }
                start = end;
            }
            None
        })
    }

    /// Put blocks taken from this box or another before (`after` false) or after the block
    /// holding view offset `offset`, with the web's list-drop rules: an item dropped among
    /// list items joins that list; next to a list of its own type it joins that list (numbering
    /// carries on); anywhere else it gets a new list of its own type (an ordered list starts at
    /// 1). Nested lines travel inside their item and keep their own types. One undo step in this
    /// box; the caret lands in the first block put in. False when the slice has no blocks or
    /// `offset` is in no block; `InvalidArgs` when `slice.json` isn't a slice's JSON.
    pub fn insert_block_at(
        &self,
        offset: u32,
        slice: BlockSlice,
        after: bool,
    ) -> Result<bool, EditorError> {
        let value: serde_json::Value =
            serde_json::from_str(&slice.json).map_err(|e| EditorError::InvalidArgs {
                message: e.to_string(),
            })?;
        let slice = nv_editor::blocks::BlockSlice::from_json(&value)
            .map_err(|message| EditorError::InvalidArgs { message })?;
        let p = self.pos_of(offset);
        Ok(self.edit(|ed| ed.insert_blocks(p, slice, after)))
    }

    /// The table the caret is in, or none outside tables. Table commands (`command`): `insertTable
    /// {rows, cols, header}`, `addRowBefore`, `addRowAfter`, `addColumnBefore`, `addColumnAfter`,
    /// `deleteRow`, `deleteColumn`, `deleteTable`, `toggleHeaderRow`, `mergeCells`, `splitCell`.
    /// Rows, columns, merge and split work on the selected cells: the caret's cell, or the
    /// rectangle between the two ends of a selection that lie in different cells; `mergeCells`
    /// also takes `{top, left, bottom, right}` (inclusive grid slots of the caret's table) for a
    /// view with its own cell selection.
    pub fn table_state(&self) -> Option<TableState> {
        self.read(|i| {
            let header_row = i.ed.table_state()?;
            Some(TableState {
                header_row,
                can_merge: i.ed.can_merge_cells(),
                can_split: i.ed.can_split_cell(),
            })
        })
    }

    /// The caret's table's column widths in points, one per grid column, 0 for a column with
    /// none (the document's `colwidth`, as the web's column drag writes it); none outside tables.
    /// Set one with `command("setColumnWidth", {col, width})` (width 0 or missing clears it).
    pub fn column_widths(&self) -> Option<Vec<f64>> {
        self.read(|i| i.ed.column_widths())
    }

    /// The language of the code block at the caret ("" = auto-detect), none outside code
    /// blocks. Set it with `command("setCodeLanguage", {language})` for the code blocks in the
    /// selection. The choices are `code_languages()`.
    pub fn code_language(&self) -> Option<String> {
        self.read(|i| i.ed.code_language())
    }

    /// The code language choices in the web's order, first "Auto-detect" (empty id).
    pub fn code_languages(&self) -> Vec<CodeLanguage> {
        nv_editor::editor::CODE_LANGUAGES
            .iter()
            .map(|(id, label)| CodeLanguage {
                id: id.to_string(),
                label: label.to_string(),
            })
            .collect()
    }

    /// Paste what the clipboard holds (HTML preferred, then plain text).
    pub fn paste(&self, html: String, text: String) -> bool {
        self.edit(|ed| ed.paste(&nv_editor::clipboard::Clipboard { html, text }))
    }

    /// Insert Markdown at the caret (over the selection) as formatted blocks: headings, lists,
    /// tasks (checkboxes), code, tables, quotes, rules, images, links and marks (the web's Import
    /// Markdown reader, `nv_editor::markdown`). One undo step. Use it to import into a box that
    /// is already open (an empty first box of a new page); `LivePage::import_markdown_file`
    /// adds a new box instead. In a code block the text goes in as it is. False when nothing was
    /// put in.
    pub fn insert_markdown(&self, markdown: String) -> bool {
        self.edit(|ed| ed.paste_markdown(&markdown))
    }

    pub fn copy(&self) -> ClipboardData {
        self.with(|ed| {
            ed.end_composition();
            let c = ed.copy();
            ClipboardData {
                html: c.html,
                text: c.text,
            }
        })
    }

    /// Copy, then delete the selection (task lines keep their tasks).
    pub fn cut(&self) -> ClipboardData {
        let c = self.edit(|ed| ed.cut());
        ClipboardData {
            html: c.html,
            text: c.text,
        }
    }

    /// Undo this session's newest change (others' changes aren't undone). False when the box
    /// isn't bound (never for a session).
    pub fn undo(&self) -> bool {
        self.with(|ed| ed.undo())
    }

    pub fn redo(&self) -> bool {
        self.with(|ed| ed.redo())
    }

    /// Whether `undo` would change something. Typing within 500 ms of the last change (on a
    /// monotonic clock) is one step with it.
    pub fn can_undo(&self) -> bool {
        self.read(|i| i.ed.can_undo())
    }

    pub fn can_redo(&self) -> bool {
        self.read(|i| i.ed.can_redo())
    }

    /// Put the caret or a text selection in the box's text (positions are clamped).
    pub fn set_selection(&self, anchor: u32, head: u32) {
        self.with(|ed| {
            ed.end_composition();
            let size = ed.doc.content_size();
            ed.sel = Selection::text((anchor as usize).min(size), (head as usize).min(size));
            ed.stored_marks = None;
            ed.focus = Focus::Doc;
        })
    }

    /// Select one node (a task line, an image, a rule) at `pos`, the position before it.
    pub fn select_node(&self, pos: u32) {
        self.with(|ed| {
            ed.end_composition();
            let p = (pos as usize).min(ed.doc.content_size());
            ed.sel = if nv_editor::editor::node_after(&ed.doc, p).is_some() {
                Selection::Node { pos: p }
            } else {
                Selection::caret(nv_editor::editor::near_text(&ed.doc, p, 1))
            };
            ed.stored_marks = None;
            ed.focus = Focus::Doc;
        })
    }

    /// The IME's marked text, replacing the selection the composition started on; `sel_start`
    /// and `sel_end` are the selection inside it (UTF-16 offsets). Nothing is written to the
    /// page until `commit_composition`.
    pub fn set_composition(&self, text: String, sel_start: u32, sel_end: u32) {
        self.with(|ed| ed.set_composition(&text, Some((sel_start as usize, sel_end as usize))))
    }

    /// End the composition with its final text: typed once (one change to the page).
    pub fn commit_composition(&self, text: String) {
        self.with(|ed| {
            ed.commit_composition(&text);
            ed.finish();
        })
    }

    /// End the composition with the marked text as it stands (`unmarkText`,
    /// `finishComposingText`, `CompositionCompleted`, losing focus).
    pub fn finish_composition(&self) {
        self.with(|ed| ed.end_composition())
    }

    /// End the composition without typing: the marked text (and the selection it replaced) go.
    pub fn cancel_composition(&self) {
        self.with(|ed| {
            ed.cancel_composition();
            ed.finish();
        })
    }

    /// Replace `from..to` (positions) with `text` without moving the selection there first:
    /// autocorrect, spell-check and dictation results. Keeps the marks of the replaced text, runs
    /// no input rules, is one undo step; the selection is mapped past it. In a task title,
    /// `from..to` are offsets in the title. False when the range isn't in text.
    pub fn replace_range(&self, from: u32, to: u32, text: String) -> bool {
        self.edit(|ed| ed.replace_range(from as usize, to as usize, &text))
    }

    /// The box's text as the platform's text input sees it: one string, a line per text block
    /// (joined by line feeds), U+FFFC for nodes without text. Offsets in it are UTF-16 units; map them
    /// with `view_offset_to_pos` and `pos_to_view_offset` (EDITOR.md 10).
    pub fn text_for_view(&self) -> String {
        self.read(|i| i.view().text.clone())
    }

    pub fn view_offset_to_pos(&self, offset: u32) -> u32 {
        self.read(|i| pos(i.view().to_pos(offset as usize)))
    }

    pub fn pos_to_view_offset(&self, pos_: u32) -> u32 {
        self.read(|i| pos(i.view().to_offset(pos_ as usize)))
    }

    /// The view's text with its line table, the selection and the marked text, all in view
    /// offsets: what a UITextInput / TextKit 2 view lays out and answers the input system from.
    /// Rects are the view's (its layout of these lines). `view_render()` has this and the rest
    /// of a frame.
    pub fn view_state(&self) -> ViewState {
        self.read(|i| {
            let v = i.view();
            view_state(&i.ed, &v)
        })
    }

    /// The selection as offsets in `text_for_view()` (`selectedTextRange`'s getter).
    pub fn view_selection(&self) -> ViewRange {
        self.read(|i| {
            let v = i.view();
            let (a, h) = i.ed.view_selection_in(&v);
            ViewRange {
                anchor: pos(a),
                head: pos(h),
            }
        })
    }

    /// Set the selection from offsets in `text_for_view()` (`selectedTextRange`'s setter, taps,
    /// handles). Exactly one object line's U+FFFC selects its node; the whole string is
    /// select-all; a caret on an object line goes to the nearest text. Ends a composition.
    pub fn set_view_selection(&self, anchor: u32, head: u32) {
        self.with(|ed| ed.set_view_selection(anchor as usize, head as usize))
    }

    /// `replace_range` with offsets in `text_for_view()` (`replace(_:withText:)`).
    pub fn replace_view_range(&self, from: u32, to: u32, text: String) -> bool {
        let (f, t) = self.read(|i| {
            let v = i.view();
            (v.to_pos(from as usize), v.to_pos(to as usize))
        });
        self.edit(|ed| ed.replace_range(f, t, &text))
    }

    /// Move the slash menu's highlight by `delta` rows, wrapping. False when no slash menu is
    /// open.
    pub fn move_suggestion_highlight(&self, delta: i32) -> bool {
        self.with(|ed| ed.move_slash_highlight(delta as i64))
    }

    /// Run the slash menu's highlighted item. False when no slash menu is open (for `[[` and
    /// `@`, pick with `pickPage` / `pickMention`).
    pub fn pick_suggestion(&self) -> bool {
        self.edit(|ed| ed.pick_highlighted_slash())
    }

    /// Close the open menu (Escape, a tap elsewhere); it stays closed for this trigger.
    pub fn dismiss_suggestion(&self) -> bool {
        self.with(|ed| ed.dismiss_suggestion())
    }

    /// What to draw now, in positions (`view_render()` is the same in view offsets).
    pub fn state(&self) -> EditorState {
        self.read(|i| {
            let v = i.view();
            let ed = &i.ed;
            let selection = match ed.sel {
                Selection::Text { anchor, head } => EditorSelection::Text {
                    anchor: pos(anchor),
                    head: pos(head),
                },
                Selection::Node { pos: p } => EditorSelection::Node { pos: pos(p) },
                Selection::All => EditorSelection::All,
            };
            EditorState {
                doc_json: ed.doc.to_json().to_string(),
                selection,
                focus_task_id: focus_task(ed),
                suggestion: suggestion(ed, &v),
                composing: ed.composition.as_ref().map(|c| TextRange {
                    from: pos(c.from),
                    to: pos(c.to),
                }),
                remote_cursors: remote_cursors(ed),
                can_undo: ed.can_undo(),
                can_redo: ed.can_redo(),
            }
        })
    }

    /// Apply someone else's change (a Yjs update for the page). The selection and remote
    /// cursors follow the text they were in; an open composition stays open. A session from
    /// `open_live` doesn't need it (others' changes come from the live page), and what it
    /// applies doesn't go to the live page.
    pub fn apply_update(&self, update: Vec<u8>) -> Result<(), EditorError> {
        self.with(|ed| ed.apply_update(&update)).map_err(invalid)
    }

    /// The page doc's state vector (for a peer to answer with what this session lacks).
    pub fn state_vector(&self) -> Vec<u8> {
        self.read(|i| match &i.ed.binding {
            Some(b) => {
                use nv_model::yrs::updates::encoder::Encode;
                b.doc.transact().state_vector().encode_v1()
            }
            None => Vec::new(),
        })
    }

    /// What this session has that a peer with `state_vector` lacks (empty bytes: everything),
    /// as a Yjs update: the local edits to send.
    pub fn encode_update_since(&self, state_vector: Vec<u8>) -> Result<Vec<u8>, EditorError> {
        let sv = if state_vector.is_empty() {
            StateVector::default()
        } else {
            StateVector::decode_v1(&state_vector).map_err(invalid)?
        };
        Ok(self.read(|i| match &i.ed.binding {
            Some(b) => b.doc.transact().encode_state_as_update_v1(&sv),
            None => Vec::new(),
        }))
    }

    /// Set the other people's carets to show in this box (positions are clamped). They are
    /// carried across remote changes until set again.
    pub fn set_remote_cursors(&self, cursors: Vec<RemoteCursor>) {
        self.with(|ed| {
            ed.set_remote_cursors(
                cursors
                    .into_iter()
                    .map(|c| nv_editor::remote::RemoteCursor {
                        user_id: c.user_id,
                        anchor: c.anchor as usize,
                        head: c.head as usize,
                    })
                    .collect(),
            )
        })
    }

    pub fn remote_cursors(&self) -> Vec<RemoteCursor> {
        self.read(|i| remote_cursors(&i.ed))
    }
}

fn view_mark(m: &nv_editor::input::ViewMark) -> ViewMark {
    use nv_editor::input::ViewMarkKind as K;
    ViewMark {
        kind: match m.kind {
            K::Bold => ViewMarkKind::Bold,
            K::Italic => ViewMarkKind::Italic,
            K::Underline => ViewMarkKind::Underline,
            K::Strike => ViewMarkKind::Strike,
            K::Code => ViewMarkKind::Code,
            K::Link => ViewMarkKind::Link,
            K::TextColor => ViewMarkKind::TextColor,
            K::Highlight => ViewMarkKind::Highlight,
            K::Comment => ViewMarkKind::Comment,
            K::Unknown => ViewMarkKind::Unknown,
        },
        value: m.value.clone(),
    }
}

fn view_active(ed: &Editor) -> ViewActive {
    let a = ed.view_active();
    ViewActive {
        marks: a.marks.iter().map(view_mark).collect(),
        block: a.block,
        heading_level: a.heading_level,
        list: a.list,
        in_quote: a.in_quote,
        in_code: a.in_code,
    }
}

fn view_state(ed: &Editor, v: &ViewText) -> ViewState {
    let (anchor, head) = ed.view_selection_in(v);
    ViewState {
        len: pos(v.len()),
        lines: v
            .lines
            .iter()
            .map(|l| ViewLine {
                offset: pos(l.offset),
                len: pos(l.len),
                pos: pos(l.pos),
                is_text: l.text,
                kind: l.kind.clone(),
                level: l.level,
                containers: l.containers.clone(),
                marker: l.marker.clone(),
                checked: l.checked,
                task_id: l.task_id.clone(),
                runs: l
                    .runs
                    .iter()
                    .map(|r| ViewRun {
                        from: pos(r.from),
                        len: pos(r.len),
                        marks: r.marks.iter().map(view_mark).collect(),
                    })
                    .collect(),
                atoms: l
                    .atoms
                    .iter()
                    .map(|a| ViewAtom {
                        offset: pos(a.offset),
                        kind: a.kind.clone(),
                        label: a.label.clone(),
                        attrs_json: a.attrs_json.clone(),
                    })
                    .collect(),
                attrs_json: l.attrs_json.clone(),
                callout_emoji: l.callout_emoji.clone(),
                code_language: l.code_language.clone(),
            })
            .collect(),
        text: v.text.clone(),
        selection: ViewRange {
            anchor: pos(anchor),
            head: pos(head),
        },
        marked: ed
            .view_composition_in(v)
            .map(|((f, t), (a, b))| ViewMarked {
                from: pos(f),
                to: pos(t),
                sel_from: pos(a),
                sel_to: pos(b),
            }),
    }
}

fn suggestion(ed: &Editor, v: &ViewText) -> Option<EditorSuggestion> {
    ed.suggestion().map(|s| {
        let titles = if s.trigger == Trigger::Slash {
            ed.slash_items()
        } else {
            Vec::new()
        };
        EditorSuggestion {
            trigger: match s.trigger {
                Trigger::Slash => SuggestionTrigger::Slash,
                Trigger::PageLink => SuggestionTrigger::PageLink,
                Trigger::Mention => SuggestionTrigger::Mention,
            },
            items: titles
                .iter()
                .map(|t| {
                    let (description, icon) = slash_details(t);
                    SuggestionItem {
                        id: t.to_string(),
                        label: t.to_string(),
                        description: description.into(),
                        icon: icon.into(),
                    }
                })
                .collect(),
            slash_items: titles.into_iter().map(String::from).collect(),
            highlighted: ed.slash_highlight().map(pos),
            query: s.query,
            view_from: pos(v.to_offset(s.from)),
            view_to: pos(v.to_offset(s.to)),
            from: pos(s.from),
            to: pos(s.to),
        }
    })
}

fn focus_task(ed: &Editor) -> Option<String> {
    match &ed.focus {
        Focus::Doc => None,
        Focus::TaskTitle(id) => Some(id.clone()),
    }
}

fn remote_cursors(ed: &Editor) -> Vec<RemoteCursor> {
    ed.remote_cursors
        .iter()
        .map(|c| RemoteCursor {
            user_id: c.user_id.clone(),
            anchor: pos(c.anchor),
            head: pos(c.head),
        })
        .collect()
}
