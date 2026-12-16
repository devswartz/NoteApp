import Foundation
import NotiveloCore
import Observation

/// What a task line shows, from the task list (live) or the corpus case's `input.json`.
enum TaskLine: Equatable {
    case shown(title: String, done: Bool, due: String?)
    /// Left out with its notes (the task is not visible to this person).
    case hidden
}

/// A box with its content, as the page view draws it.
struct ShownBox {
    let box: PageBox
    let content: [ContentNode]
}

/// One state of a page: everything the page view needs to draw it.
/// A page the `[[` menu can link to: its title and where it lives ("Notebook › Section").
struct PageChoice: Equatable {
    let id: String
    let title: String
    let crumb: String
}

/// A person the `@` menu can mention.
struct PageMember: Equatable {
    let id: String
    let name: String
    let email: String
    let color: String
}

struct PageSnapshot {
    let id: String
    let title: String
    let info: PageInfo
    /// Task id → what its line shows. A task not in here shows its notes only.
    let tasks: [String: TaskLine]
    /// Page id → title, for page links.
    let pageTitles: [String: String]
    /// The page document (a Yjs update), for the Mac's Markdown preview.
    let document: Data?
    /// Pages the `[[` menu offers (newest first), without this page.
    var pageChoices: [PageChoice] = []
    /// People the `@` menu offers.
    var people: [PageMember] = []
    /// PDF printouts: pages of a PDF shown as images under the boxes (`LivePage.printouts()`, docs/design/pdf-printout.md).
    var printouts: [PagePrintout] = []

    /// The boxes in reading order with their content (core's typed box content).
    var boxes: [ShownBox] {
        switch info.kind {
        case .canvas:
            return info.boxes.map { box in
                ShownBox(box: box, content: info.content.first { $0.boxId == box.id }?.nodes ?? [])
            }
        case .document:
            // An old single-column page: one wide box at the origin, as the web app shows it.
            return [ShownBox(box: PageBox(id: "default", x: 0, y: 0, w: 686, z: 0, wide: true),
                             content: info.content.first { $0.boxId == nil }?.nodes ?? [])]
        }
    }

    /// True when the page has nothing on it: no text, task, ink, or non-text content (image, table, file...). An empty box the
    /// person has just made still counts as empty; an old single-column page keeps its content in `default`, not in `info.boxes`,
    /// so the box list alone is not a test.
    ///
    /// `typed`: what the box editors hold now (`BoxFill`), box id (`default` for the single-column fragment) → has content. The
    /// stored `info` is the page as last read and does not see local typing; a box in here is judged by its editor instead.
    /// Boxes not on the page any more are ignored (a deleted box's editor said nothing about the page).
    var isBlank: Bool { isBlank(typed: [:]) }

    func isBlank(typed: [String: Bool]) -> Bool {
        guard info.taskIds.isEmpty, !info.hasInk else { return false }
        func plain(_ n: ContentNode) -> Bool {
            switch n.kind {
            case .paragraph, .text, .hardBreak:
                return n.children.allSatisfy(plain) && n.runs.allSatisfy { $0.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
            default: return false
            }
        }
        // The boxes on the page now (a box made a moment ago may have no content fragment yet), and the single-column fragment.
        var onPage = Set(info.boxes.map(\.id))
        for fragment in info.content { onPage.insert(fragment.boxId ?? "default") }
        if info.kind == .document { onPage.insert("default") }
        let judged = typed.filter { onPage.contains($0.key) }
        if judged.values.contains(true) { return false }
        let judgedByEditor = !judged.isEmpty
        for fragment in info.content where judged[fragment.boxId ?? "default"] == nil {
            if !fragment.nodes.allSatisfy(plain) { return false }
        }
        // The stored searchable text is a test only while no box is judged by its editor (it may hold text since deleted).
        return judgedByEditor || info.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The page as Markdown, from the core (the Mac preview shows this).
    func markdown() -> String {
        guard let document else { return info.text }
        var lines: [String: TaskLineInput] = [:]
        for (id, line) in tasks {
            switch line {
            case .hidden: lines[id] = .hidden
            case let .shown(title, done, due): lines[id] = .shown(title: title, done: done, due: due)
            }
        }
        return (try? pageMarkdown(update: document, title: title, tasks: lines)) ?? info.text
    }
}

/// Where a page's content comes from: a live page on the server (`LivePageModel`) or a bundled
/// corpus page (`CorpusPage`). Nil while there is nothing to show yet.
protocol PageSource {
    var snapshot: PageSnapshot? { get }
}

extension SessionModel {
    /// Task lines for live pages, from the workspace's task list.
    var taskLines: [String: TaskLine] {
        var out: [String: TaskLine] = [:]
        for t in (Bdd.on ? shownTasks : tasks) {
            out[t.id] = t.locked ? .hidden : .shown(title: t.title, done: isDone(t), due: t.dueDate)
        }
        return out
    }

    var pageTitles: [String: String] {
        var out: [String: String] = [:]
        for p in tree?.pages ?? [] { out[p.id] = p.title.isEmpty ? "Untitled" : p.title }
        return out
    }
}

/// A page open live: `Core.openLivePage` (local first) with a listener; every change (anyone's edit, e.g. in the
/// web app) replaces `info` and the view redraws. The core reconnects by itself and keeps edits made offline on the device
/// until the server has them. As a `PageEditHost` it gives box editors the page document and sends their edits
/// (`LivePage.applyUpdate`, on `editQueue`).
@Observable
final class LivePageModel: PageSource {
    enum State: Equatable {
        case connecting
        case live
        case offline(String)
        case ended(String)
        /// Made offline: the server doesn't have the page yet, so it isn't opened live until the sync gives it the server's id.
        case waiting
    }

    let pageId: String
    let title: String
    private(set) var info: PageInfo?
    private(set) var state: State = .connecting
    /// Everyone else who has the page open (the page bar's avatars): polled from the core's presence while the page is live.
    private(set) var people: [PagePerson] = []
    @ObservationIgnored private var presenceToken = 0
    @ObservationIgnored private var carets: [BoxCursor] = []
    @ObservationIgnored var onCursors: (([BoxCursor]) -> Void)?
    @ObservationIgnored private var cursorPending: (boxId: String, anchor: UInt32, head: UInt32)?
    @ObservationIgnored private var cursorSent: (boxId: String, anchor: UInt32, head: UInt32)?

    @ObservationIgnored private weak var session: SessionModel?
    @ObservationIgnored private var live: LivePage?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var attempts = 0
    @ObservationIgnored private var isClosed = false
    /// Whether the page was in sync since it opened.
    @ObservationIgnored private var wasSynced = false
    /// Moves bytes between box editors and the live page, off the main thread: `LivePage` calls
    /// take the page's lock, which `close()` holds while it waits for the socket thread.
    @ObservationIgnored private let editQueue = DispatchQueue(label: "com.devswartz.notivelo.page-edits", qos: .userInitiated)
    /// The editor's task store: the core's own (`Core.pageTasks`), so a task made on the iPad is
    /// made on the server, renamed there and deleted there; `LocalTaskCallbacks` without a server.
    @ObservationIgnored private let tasksStore: PageTaskStore
    /// Moves when this page changed a task (the page redraws its task lines).
    private(set) var tasksRevision = 0
    @ObservationIgnored var onRemoteChange: (() -> Void)?
    @ObservationIgnored var onSynced: (() -> Void)?
    /// What the box editors hold now, ahead of `info`: local typing goes into the page without coming back as a change, so
    /// `info` is the page as last read (on open, a box call, a remote change, a sync). Cleared whenever the page is read whole again.
    @ObservationIgnored let fill = BoxFill()

    init(pageId: String, title: String, session: SessionModel) {
        self.pageId = pageId
        self.title = title
        self.session = session
        tasksStore = PageTaskStore(inner: session.coreTasks(pageId: pageId) ?? LocalTaskCallbacks())
        tasksStore.onChange = { [weak self] in
            DispatchQueue.main.async {
                self?.tasksRevision += 1
                self?.session?.scheduleTaskRefresh()
            }
        }
    }

    var snapshot: PageSnapshot? {
        guard let info else { return nil }
        _ = tasksRevision
        let lines = tasksStore.overlay(session?.taskLines ?? [:])
        (tasksStore.inner as? LocalTaskCallbacks)?.update(from: lines)
        #if os(macOS)
        let document = live?.document()
        #else
        let document: Data? = nil
        #endif
        return PageSnapshot(id: pageId, title: title, info: info, tasks: lines,
                            pageTitles: session?.pageTitles ?? [:], document: document,
                            pageChoices: session?.pageChoices(excluding: pageId) ?? [], people: session?.people ?? [],
                            printouts: live?.printouts() ?? [])
    }

    /// The page's outline (`LivePage.outline()`), read on the page's queue; `done` on the main thread.
    func outlineRead(_ done: @escaping ([OutlineItem]) -> Void) {
        guard let page = live else { return done([]) }
        editQueue.async {
            let items = page.outline()
            DispatchQueue.main.async { done(items) }
        }
    }

    /// Open the page live, local first (M7): `Core.openLivePage` answers at once, also offline, and keeps reconnecting by itself.
    /// Edits made meanwhile are kept on the device and sent when the page is back in sync (even after a restart). Until the
    /// server's copy arrives the page shows the copy this device stored last time (the core starts from it). A page made offline that the
    /// server doesn't have yet is not opened live (`.waiting`): it opens once the sync gave it the server's id.
    func open() {
        guard let session, live == nil, !isClosed else { return }
        generation += 1
        let gen = generation
        let listener = Listener(model: self, generation: gen)
        if case .offline = state {} else { state = .connecting }
        let pageId = self.pageId
        // Aside: not behind a sync or a slow server read on the core's serial queue. The core starts the page from its stored copy
        // (also offline), so what it reads at once is shown at once.
        session.call(localFirst: true, aside: true, { core -> (LivePage, PageInfo?)? in
            if core.isLocalNode(nodeId: pageId) { return nil }
            let page = try core.openLivePage(pageId: pageId, listener: listener)
            if Bdd.on { Bdd.seed(page, pageId: pageId) }
            let stored = core.cachedPageDocument(pageId: pageId) != nil || Bdd.on ? page.info() : nil
            return (page, stored)
        }) { [weak self] result in
            guard let self, !self.isClosed, gen == self.generation else {
                if case let .success((page, _)?) = result { Self.closeInBackground(page) }
                return
            }
            switch result {
            case let .success((page, stored)?):
                self.live = page
                if self.info == nil {
                    if self.state == .live {
                        // Synced may have been heard before this hop (an empty page sends no change).
                        self.info = page.info()
                    } else if let stored {
                        // The copy this device stored: shown while the server's arrives (or the network is gone).
                        self.info = stored
                        self.fill.reset()
                        self.onRemoteChange?()
                    }
                }
            case .success(nil):
                self.state = .waiting
            case let .failure(e):
                if e is CancellationError { return }
                if case let .Server(status, _, _)? = e as? CoreError, status == 403 || status == 404 {
                    self.state = .ended(status == 404 ? "This page was deleted." : "You don't have access to this page.")
                    return
                }
                self.state = .offline(CoreBridge.message(e))
                self.retryLater()
            }
        }
    }

    /// Leave the page: close the connection (off the main thread; it may wait for the socket).
    func close() {
        isClosed = true
        presenceToken += 1
        tasksStore.flush()
        generation += 1
        // BDD mode: the page as it is now opens again next time (the offline core has no stored copy of a sample page).
        if Bdd.on, let live { BddStore.shared.docs[pageId] = live.document() }
        if let live { Self.closeInBackground(live) }
        live = nil
        session?.refreshPending()
    }

    private static func closeInBackground(_ page: LivePage) {
        DispatchQueue.global(qos: .utility).async { page.close() }
    }

    private func retryLater() {
        attempts += 1
        let delay = min(30, pow(2, Double(min(attempts, 5))))
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, !self.isClosed, self.live == nil else { return }
            self.open()
        }
    }

    private func dropConnection() {
        if let live { Self.closeInBackground(live) }
        live = nil
        generation += 1
    }

    /// The live page's connection (`LiveStatus`). It reconnects by itself; edits keep working while it is offline.
    fileprivate func heard(_ status: LiveStatus, generation gen: Int) {
        guard gen == generation, !isClosed else { return }
        switch status {
        case let .connecting(attempt):
            if attempt > 0 { wentOffline(nil) }
        case .connected:
            break
        case .synced:
            attempts = 0
            wasSynced = true
            state = .live
            if let live {
                info = live.info()
                fill.reset()
            }
            startPresence()
            onSynced?()
            session?.refreshPending()
        case let .reconnecting(_, _, code, reason):
            // 4401: the access token expired; the core refreshes it and reconnects at once.
            if code == 4401 { return }
            wentOffline(reason)
        case let .ended(reason, _):
            switch reason {
            case .closed:
                break
            case .noAccess:
                dropConnection()
                state = .ended("You no longer have access to this page.")
            case .signedOut:
                dropConnection()
                state = .ended("You were signed out. Sign in again.")
            }
        }
    }

    /// The connection dropped (or never came): keep editing on the device; others' carets and avatars go.
    private func wentOffline(_ reason: String?) {
        presenceToken += 1
        if !people.isEmpty { people = [] }
        if !carets.isEmpty {
            carets = []
            onCursors?([])
        }
        state = .offline(reason ?? "")
    }

    /// Show this person to the others on the page, and read who is there every 3 seconds (on the edit queue: the core's page
    /// lock is held while a call runs). Stops when the page closes or the connection drops (the next sync starts it again).
    private func startPresence() {
        guard let live, let session else { return }
        presenceToken += 1
        let token = presenceToken
        let canEdit = session.workspace?.role != "viewer"
        editQueue.async { live.announcePresence(canEdit: canEdit) }
        pollPresence(token, generation)
    }

    private func pollPresence(_ token: Int, _ gen: Int) {
        guard let live, token == presenceToken, gen == generation, !isClosed else { return }
        let me = session?.user?.id
        editQueue.async { [weak self] in
            let list = PagePerson.from(states: live.presence(), excluding: me)
            let carets = live.remoteCursors()
            DispatchQueue.main.async {
                guard let self, token == self.presenceToken, gen == self.generation, !self.isClosed else { return }
                if list != self.people { self.people = list }
                if carets != self.carets {
                    self.carets = carets
                    self.onCursors?(carets)
                }
                // Faster while someone else is here (their carets move), as the web follows awareness.
                let delay = list.isEmpty ? 3.0 : 0.5
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in self?.pollPresence(token, gen) }
            }
        }
    }

    fileprivate func changed(_ page: PageInfo, generation gen: Int) {
        guard gen == generation, !isClosed else { return }
        info = page
        fill.reset()
        if state == .connecting { state = .live }
        onRemoteChange?()
    }
}

extension LivePageModel {
    /// Put an earlier version back (`Core.restoreVersion`): the core saves the page as it is now ("before restore"), then
    /// replaces its content in one edit. `done` gets the id of that "before restore" version (the way to undo), nil for an
    /// empty page. The page shows the restored content at once.
    func restore(versionId: String, then done: @escaping (Result<String?, Error>) -> Void) {
        guard let session, let live, !isClosed else {
            done(.failure(BoxError.Closed))
            return
        }
        session.call({ core -> (String?, PageInfo) in
            let before = try core.restoreVersion(page: live, versionId: versionId)
            return (before, live.info())
        }) { [weak self] result in
            switch result {
            case let .success((before, info)):
                if let self, !self.isClosed, self.live === live {
                    self.info = info
                    self.fill.reset()
                    self.onRemoteChange?()
                }
                done(.success(before))
            case let .failure(e):
                done(.failure(e))
            }
        }
    }
}

extension LivePageModel: PageEditHost {
    var taskCallbacks: TaskCallbacks { tasksStore }

    func fetchDocument(_ done: @escaping (Data?) -> Void) {
        guard let live, !isClosed else {
            done(nil)
            return
        }
        editQueue.async {
            let document = live.document()
            DispatchQueue.main.async { done(document) }
        }
    }

    var savesBoxes: Bool { true }

    func loadInk(_ done: @escaping ([InkStrokeInfo]?) -> Void) {
        guard let live, !isClosed else {
            done(nil)
            return
        }
        editQueue.async {
            let strokes = live.inkStrokes()
            DispatchQueue.main.async { done(strokes) }
        }
    }

    var pageToken: ObjectIdentifier? { live.map { ObjectIdentifier($0) } }

    func openLiveSession(field: String, _ done: @escaping (Result<EditorSession?, Error>) -> Void) {
        guard let live, !isClosed else {
            done(.failure(BoxEditorError.noDocument))
            return
        }
        let tasks = tasksStore
        // On the page's queue: a box made a moment ago is there by then, as for any box call.
        editQueue.async {
            let result: Result<EditorSession?, Error>
            do { result = .success(try EditorSession.openLive(page: live, field: field, tasks: tasks)) } catch { result = .failure(error) }
            DispatchQueue.main.async { done(result) }
        }
    }

    func pageFlags(_ done: @escaping ((Bool, Bool)) -> Void) {
        guard let live, !isClosed else { return }
        editQueue.async {
            let flags = (live.canUndo(), live.canRedo())
            DispatchQueue.main.async { done(flags) }
        }
    }

    func boxCall(_ call: @escaping (LivePage) throws -> Void, _ done: @escaping (Error?) -> Void) {
        guard let live, !isClosed else {
            done(BoxError.Closed)
            return
        }
        editQueue.async {
            var failure: Error?
            do { try call(live) } catch { failure = error }
            // A local call doesn't tell the page's listener: show the page as it is now.
            let page = live.info()
            // Every box call is a write (or a read the flags don't care about): the undo flags come with it.
            let flags = (live.canUndo(), live.canRedo())
            DispatchQueue.main.async { [weak self] in
                if let self, !self.isClosed, self.live === live {
                    self.info = page
                    if PageHistory.shared.host === self { PageHistory.shared.set(undo: flags.0, redo: flags.1) }
                }
                done(failure)
            }
        }
    }

    func send(_ update: Data, _ done: @escaping (Bool) -> Void) {
        guard let live, !isClosed else {
            done(false)
            return
        }
        editQueue.async {
            let ok = (try? live.applyUpdate(update: update)) != nil
            DispatchQueue.main.async { done(ok) }
        }
    }
}

/// Hears a live page on the core's sync thread and hands over to the main thread. Changes are
/// coalesced: while one is waiting for the main thread, a newer one replaces it.
private final class Listener: LivePageListener, @unchecked Sendable {
    private weak var model: LivePageModel?
    private let generation: Int
    private let lock = NSLock()
    private var pending: PageInfo?

    init(model: LivePageModel, generation: Int) {
        self.model = model
        self.generation = generation
    }

    func onStatus(status: LiveStatus) {
        let gen = generation
        DispatchQueue.main.async { [weak self] in
            self?.flush()
            self?.model?.heard(status, generation: gen)
        }
    }

    func onChange(page: PageInfo) {
        lock.lock()
        let schedule = pending == nil
        pending = page
        lock.unlock()
        if schedule {
            DispatchQueue.main.async { [weak self] in self?.flush() }
        }
    }

    /// Main thread: deliver the newest change, if any.
    private func flush() {
        lock.lock()
        let page = pending
        pending = nil
        lock.unlock()
        if let page { model?.changed(page, generation: generation) }
    }
}

extension LivePageModel {
    /// BDD mode's readout (`BddProbe`): the page as it is now, its ink strokes and printouts, read on the page's queue.
    /// The last value is the number of picture boxes (core's `pictureBoxIds()`).
    func bddRead(_ done: @escaping (PageInfo?, Int, Int, Int) -> Void) {
        guard let live, !isClosed else { return done(info, 0, 0, 0) }
        editQueue.async {
            let info = live.info()
            let ink = live.inkStrokes().count
            let printouts = live.printouts().count
            let pictures = live.pictureBoxIds().count
            DispatchQueue.main.async { done(info, ink, printouts, pictures) }
        }
    }

    /// The page's picture boxes (core's `pictureBoxIds()`: non-wide boxes holding only one picture, drawn without a frame;
    /// docs/design/images.md phase B), read on the page's queue in order with the edits before it. Unlike `boxCall` it doesn't
    /// show the page again (the canvas reads this from `show`). Empty when the page isn't open. Main thread; `done` too.
    func readPictureBoxIds(_ done: @escaping (Set<String>) -> Void) {
        guard let live, !isClosed else { return done([]) }
        editQueue.async {
            let ids = Set(live.pictureBoxIds())
            DispatchQueue.main.async { done(ids) }
        }
    }

    /// Our caret for the others' screens: sent at most every 100 ms (the latest wins), on the page's queue.
    func setLocalCursor(boxId: String, anchor: UInt32, head: UInt32) {
        guard live != nil, !isClosed else { return }
        let schedule = cursorPending == nil
        cursorPending = (boxId, anchor, head)
        guard schedule else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
            guard let self, let live = self.live, !self.isClosed, let c = self.cursorPending else { return }
            self.cursorPending = nil
            if let sent = self.cursorSent, sent == c { return }
            self.cursorSent = c
            self.editQueue.async { live.setLocalCursor(boxId: c.boxId, anchor: c.anchor, head: c.head) }
        }
    }

    /// Editing stopped: take the caret off the others' screens.
    func clearLocalCursor() {
        cursorPending = nil
        cursorSent = nil
        guard let live, !isClosed else { return }
        editQueue.async { live.clearLocalCursor() }
    }
}
