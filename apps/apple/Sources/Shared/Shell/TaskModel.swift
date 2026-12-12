import NotiveloCore
import Observation
import SwiftUI
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

// The task model on Apple (docs/design/task-model.md, phase 5; the core's `task_model.rs`; the web's
// src/editor/taskClipboard.ts, NoteBulkBar.tsx and TaskRef.tsx's line menu):
// - Cut works like Excel: the task lines fade (dashed) and nothing changes until a paste, which is a server move. Esc, a new
//   copy or cut, or another app taking the clipboard cancels it.
// - Copy then paste duplicates; "Copy link" pastes a chip (`taskLink`); Break free detaches; Promote lifts a subtask out.
// - One delete to Trash with Undo; bulk selection of task lines in notes, with a bar.
// Against a server without `tasks2` the old behaviour stays (a cut deletes the lines, a paste brings the text).

/// This device's task-model state (never synced): whether the server has it, the pending cut, the note's bulk selection.
@Observable
final class NoteTasks {
    static let shared = NoteTasks()

    /// The server has the task model's calls (`tasks2` in `/api/health`); false until known.
    var supported = false
    /// The pending cut: these task lines and rows are drawn faded until a paste or Esc.
    var cut: Set<String> = []
    /// The note's bulk selection: its page and the picked task lines (in the order picked).
    var pickPage: String?
    var picked: [String] = []
    /// Phones: a long-press started selection mode, where a tap on a line toggles it.
    var selecting = false
    /// The Task menu's "Select tasks": selection mode that stays on (a tap or click anywhere on a line toggles it, the bar
    /// shows with nothing picked) until Done or Esc (docs/design/notes-task-dropdown.md).
    var sticky = false
    /// "Move to page…" from the Task menu: these tasks, while the page picker is open.
    var moving: [String]?
    /// The line toggled last (picked or let go): Shift-click selects from here.
    @ObservationIgnored var anchor: String?
    /// The pasteboard's change count when the cut was made (another app's copy ends the cut).
    @ObservationIgnored var cutChange = -1

    private init() {}

    func isPicked(_ id: String) -> Bool { picked.contains(id) }

    /// Cmd/Ctrl-click, "Select" in the line menu, or a tap in selection mode.
    func toggle(_ id: String, page: String) {
        if pickPage != page { picked = []; pickPage = page }
        if let i = picked.firstIndex(of: id) { picked.remove(at: i) } else { picked.append(id) }
        anchor = id
        if picked.isEmpty && !sticky { selecting = false }
    }

    /// Shift-click in selection mode: every line from the one toggled last to `id` (on-screen order) is picked.
    func extend(to id: String, in all: [String], page: String) {
        guard pickPage == page, let last = anchor ?? picked.last, let a = all.firstIndex(of: last), let b = all.firstIndex(of: id) else {
            toggle(id, page: page)
            return
        }
        for x in all[min(a, b)...max(a, b)] where !picked.contains(x) { picked.append(x) }
        anchor = id
    }

    /// Selection mode is on for this page (the Task menu's sticky mode, or a phone's long-press mode).
    func selectMode(on page: String) -> Bool { pickPage == page && (sticky || selecting) }

    /// The Task menu's "Select tasks": the mode starts with nothing picked.
    func startSelectMode(page: String) {
        if pickPage != page { picked = [] }
        pickPage = page
        sticky = true
        selecting = true
    }

    /// After a bulk-bar action: the lines are let go; the sticky mode stays on for the next pick.
    func afterAction() {
        if sticky { picked = [] } else { clearPicks() }
    }

    /// "Select all tasks" in a note.
    func selectAll(_ ids: [String], page: String) {
        pickPage = page
        picked = ids
    }

    /// Esc, Done, or a plain clear: no picks, selection mode off.
    func clearPicks() {
        picked = []
        anchor = nil
        selecting = false
        sticky = false
    }

    /// The picks of this page.
    func picks(on page: String) -> [String] { pickPage == page ? picked : [] }
}

/// The task clipboard on the system pasteboard: the payload JSON as `com.notivelo.clip`, HTML carrying the same payload in
/// `data-nv-clip` (what every app of ours reads), and plain text for other apps.
enum TaskPasteboard {
    static let type = "com.notivelo.clip"

    /// Write the three forms; answers the pasteboard's change count after the write.
    @discardableResult
    static func put(_ d: TaskClipData) -> Int {
        #if canImport(UIKit)
        let item: [String: Any] = [type: Data(d.json.utf8), "public.html": d.html, "public.utf8-plain-text": d.text]
        UIPasteboard.general.items = [item]
        return UIPasteboard.general.changeCount
        #else
        let b = NSPasteboard.general
        b.clearContents()
        b.setString(d.text, forType: .string)
        b.setString(d.html, forType: .html)
        b.setString(d.json, forType: NSPasteboard.PasteboardType(type))
        return b.changeCount
        #endif
    }

    static var changeCount: Int {
        #if canImport(UIKit)
        UIPasteboard.general.changeCount
        #else
        NSPasteboard.general.changeCount
        #endif
    }

    /// Our task clipboard type is on the pasteboard (checked without reading it: no paste prompt on iOS).
    static var hasClip: Bool {
        #if canImport(UIKit)
        UIPasteboard.general.contains(pasteboardTypes: [type])
        #else
        NSPasteboard.general.types?.contains(NSPasteboard.PasteboardType(type)) ?? false
        #endif
    }

    /// The task clipboard on the pasteboard, if there is one (ours, the web's, Windows' or Android's).
    static func read() -> TaskClip? {
        #if canImport(UIKit)
        let b = UIPasteboard.general
        let json = b.data(forPasteboardType: type).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        let html = b.data(forPasteboardType: "public.html").flatMap { String(data: $0, encoding: .utf8) } ?? ""
        #else
        let b = NSPasteboard.general
        let json = b.string(forType: NSPasteboard.PasteboardType(type)) ?? ""
        let html = b.string(forType: .html) ?? ""
        #endif
        guard !json.isEmpty || html.contains("data-nv-clip") else { return nil }
        return readTaskClip(json: json, html: html)
    }
}

#if os(macOS)
extension TaskPasteboard {
    /// The three forms as an item provider, for SwiftUI's Edit menu commands (`onCopyCommand`, `onCutCommand`).
    static func providers(_ d: TaskClipData) -> [NSItemProvider] {
        let p = NSItemProvider()
        for (t, s) in [(type, d.json), ("public.html", d.html), ("public.utf8-plain-text", d.text)] {
            p.registerDataRepresentation(forTypeIdentifier: t, visibility: .all) { done in
                done(Data(s.utf8), nil)
                return nil
            }
        }
        return [p]
    }
}
#endif

/// Cut, Copy and Paste on the task list (Cmd+X/C/V, and the Mac's Edit menu): the selected rows, or the focused one.
/// A paste here takes cut tasks off their pages and makes copies of their own.
struct TaskListClipboard: ViewModifier {
    let ids: () -> [String]
    let canEdit: Bool
    let session: SessionModel
    let shell: Shell

    func body(content: Content) -> some View {
        #if os(macOS)
        content
            .onCopyCommand { NoteTasks.shared.supported ? clip(.copy) : [] }
            .onCutCommand { NoteTasks.shared.supported && canEdit ? clip(.cut) : [] }
            .onPasteCommand(of: [.html, .plainText]) { _ in _ = paste() }
        #else
        content
        #endif
    }

    #if os(macOS)
    private func clip(_ op: TaskClipOp) -> [NSItemProvider] {
        guard let d = session.clipTasks(op, ids(), fromPage: nil, write: false) else { return [] }
        shell.bulk.clear()
        return TaskPasteboard.providers(d)
    }
    #endif

    /// Cmd+X / C / V from the row's keys (iPad with a keyboard; the Mac when the menu leaves the key to the row).
    static func key(_ key: KeyEquivalent, ids: [String], canEdit: Bool, session: SessionModel, shell: Shell) -> Bool {
        guard NoteTasks.shared.supported else { return false }
        switch key {
        case KeyEquivalent("x"):
            guard canEdit, session.clipTasks(.cut, ids, fromPage: nil) != nil else { return false }
        case KeyEquivalent("c"):
            guard session.clipTasks(.copy, ids, fromPage: nil) != nil else { return false }
        case KeyEquivalent("v"):
            guard let clip = TaskPasteboard.read() else { return false }
            session.pasteTasks(clip, to: nil, shell: shell)
        default:
            return false
        }
        shell.bulk.clear()
        return true
    }

    private func paste() -> Bool {
        guard NoteTasks.shared.supported, let clip = TaskPasteboard.read() else { return false }
        session.pasteTasks(clip, to: nil, shell: shell)
        return true
    }
}

/// The page canvas's way into its boxes, for the line menu and the note bulk bar (set by the canvas on screen).
enum TaskLineHub {
    /// Run `work` on the session of the box holding task `id` (opening that box for editing), as an edit. Main thread.
    static var edit: ((String, @escaping (EditorSession) -> Void) -> Void)?
    /// Every task line on the page on screen, in box order.
    static var pageTaskIds: (() -> [String])?
}

extension SessionModel {
    /// Ask once whether the server has the task model (`Core.taskModelSupported`); off the main thread.
    func checkTaskModel() {
        guard !preview else { return }
        call(aside: true, { $0.taskModelSupported() }) { result in
            if case let .success(on) = result { NoteTasks.shared.supported = on }
        }
    }

    /// Put tasks on the clipboard (`Core.taskClipboard`). A cut leaves them where they are, faded, until a paste moves them.
    /// `fragment`: the editor JSON of the copied range when copied from a note, so the text around them pastes too.
    /// `write` false: only make it (the Mac's Edit menu hands it to SwiftUI, which writes it).
    @discardableResult
    func clipTasks(_ op: TaskClipOp, _ ids: [String], fromPage: String?, fragment: String? = nil, write: Bool = true) -> TaskClipData? {
        guard !ids.isEmpty, let d = local({ $0.taskClipboard(op: op, taskIds: ids, fromPageId: fromPage, fragmentJson: fragment) }) else { return nil }
        let change = write ? TaskPasteboard.put(d) : -1
        let nt = NoteTasks.shared
        if op == .cut {
            nt.cut = Set(ids)
            nt.cutChange = change
            // Written by someone else (SwiftUI): note the count once it has.
            if !write { DispatchQueue.main.async { nt.cutChange = TaskPasteboard.changeCount } }
        } else {
            nt.cut = []
        }
        return d
    }

    /// Esc, or another app took the clipboard: the cut is off; nothing changes.
    func cancelTaskCut() {
        guard !NoteTasks.shared.cut.isEmpty else { return }
        NoteTasks.shared.cut = []
        _ = local { $0.cancelTaskCut() }
    }

    /// The cut ends when something else was copied since (here or in another app).
    func checkTaskCut() {
        let nt = NoteTasks.shared
        if !nt.cut.isEmpty, nt.cutChange >= 0, TaskPasteboard.changeCount != nt.cutChange { cancelTaskCut() }
    }

    /// Paste a task clipboard at `to` (a spot in a note, or a task's notes), or where there is no page (nil: the Tasks
    /// view). A cut moves, a copy duplicates, a link answers its ids for the editor's chips (`linked`).
    func pasteTasks(_ clip: TaskClip, to: TaskPlace?, shell: Shell, linked: (([String]) -> Void)? = nil) {
        if clip.op == .link {
            linked?(clip.taskIds)
            return
        }
        call({ try $0.pasteTaskClip(clip: clip, to: to) }) { result in
            switch result {
            case let .success(r):
                if r.kind == .moved || r.kind == .detached { NoteTasks.shared.cut = [] }
                let n = r.taskIds.count
                let what = n == 1 ? "Task" : "\(n) tasks"
                var text: String
                switch r.kind {
                case .moved: text = "\(what) moved"
                case .detached: text = "\(what) taken off \(n == 1 ? "its page" : "their pages")"
                case .duplicated: text = "\(what) copied"
                case .linked: text = ""
                }
                if r.result.queued { text += " · will sync when online" }
                if !r.result.changes.isEmpty { text += " · " + r.result.changes.joined(separator: ", ") }
                let undo = r.result.undo
                shell.say(text) { [weak self] in self?.undoTasks(undo) }
                self.scheduleTaskRefresh()
            case let .failure(e):
                if !(e is CancellationError) { shell.say(CoreBridge.message(e)) }
            }
        }
    }

    /// Run a task change (move, detach, bulk) and say so with Undo.
    func taskChange(_ text: String, shell: Shell, _ work: @escaping (Core) throws -> TaskChangeResult) {
        call(work) { result in
            switch result {
            case let .success(r):
                let undo = r.undo
                shell.say(text + (r.queued ? " · will sync when online" : "") + (r.changes.isEmpty ? "" : " · " + r.changes.joined(separator: ", "))) { [weak self] in
                    self?.undoTasks(undo)
                }
                self.refreshTasks()
            case let .failure(e):
                if !(e is CancellationError) { shell.say(CoreBridge.message(e)) }
                self.refreshTasks()
            }
        }
    }

    /// Take a task change back (`Core.undoTasks`).
    func undoTasks(_ undo: TaskUndo) {
        call({ try $0.undoTasks(undo: undo) }) { result in
            if case let .failure(e) = result { self.reportTaskError(e) }
            self.refreshTasks()
        }
    }

    /// Promote subtasks to tasks of their own, right after their parents' lines.
    func promoteTasks(_ ids: [String], shell: Shell) {
        let subs = tasks.filter { ids.contains($0.id) && $0.parentId != nil }
        guard let first = subs.first, let parent = tasks.first(where: { $0.id == first.parentId }) else {
            shell.say("Only subtasks can be promoted")
            return
        }
        let to = parent.pageId.map { TaskPlace(pageId: $0, boxId: parent.boxId, afterTaskId: parent.id) }
        let list = subs.filter { $0.parentId == parent.id }.map(\.id)
        taskChange(list.count == 1 ? "Promoted to a task of its own" : "\(list.count) subtasks promoted", shell: shell) { core in
            if let to { return try core.moveTasks(taskIds: list, to: to) }
            return try core.detachTasks(taskIds: list)
        }
    }

    /// Break free from their pages (the notes go onto the tasks).
    func detachTasks(_ ids: [String], shell: Shell) {
        taskChange(ids.count == 1 ? "Task taken off the page" : "\(ids.count) tasks taken off their pages", shell: shell) {
            try $0.detachTasks(taskIds: ids)
        }
    }

    /// Move tasks with their lines to the end of a page's first box.
    func moveTasks(_ ids: [String], toPage pageId: String, shell: Shell) {
        let title = shownTree?.pages.first(where: { $0.id == pageId })?.title ?? ""
        taskChange("\(ids.count == 1 ? "Task" : "\(ids.count) tasks") moved to \(title.isEmpty ? "Untitled" : title)", shell: shell) {
            try $0.moveTasks(taskIds: ids, to: TaskPlace(pageId: pageId))
        }
    }

    /// The bulk bar's Complete or Reopen: one request, one Undo (subtasks ticked with a parent come back too).
    func bulkTasks(_ ids: [String], _ action: TaskBulkAction, _ text: String, shell: Shell) {
        call({ try $0.bulkTasks(taskIds: ids, action: action) }) { result in
            switch result {
            case let .success(r):
                let undo = r.undo
                shell.say("\(text) · \(ids.count) task\(ids.count == 1 ? "" : "s")") { [weak self] in self?.undoTasks(undo) }
            case let .failure(e):
                if !(e is CancellationError) { shell.say(CoreBridge.message(e)) }
            }
            self.refreshTasks()
        }
    }
}

// MARK: The task line's ⋯ menu (TaskRef.tsx)

/// The menu of a task line in a note: Cut, Copy, Copy link, Select, Break free, Promote, Make checklist item, Delete.
struct TaskLineMenu: View {
    let palette: Palette
    let taskId: String
    let pageId: String?
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    @Environment(\.phoneLayout) private var phone

    private static let mod = "⌘"

    var body: some View {
        let p = palette
        let task = session.tasks.first { $0.id == taskId }
        let editable = task.map { session.canEdit(task: $0) && !$0.locked } ?? false
        let on = NoteTasks.shared.supported
        let sub = task?.parentId != nil
        MenuCard(palette: p, width: phone ? 300 : 230) {
            if on {
                if editable {
                    MenuItem(palette: p, title: "Cut", icon: "scissors", hint: phone ? nil : "\(Self.mod)X") { run { _ = session.clipTasks(.cut, [taskId], fromPage: pageId) } }
                }
                MenuItem(palette: p, title: "Copy", icon: "copy", hint: phone ? nil : "\(Self.mod)C") { run { _ = session.clipTasks(.copy, [taskId], fromPage: pageId) } }
                MenuItem(palette: p, title: "Copy link", icon: "link-2") {
                    run {
                        if session.clipTasks(.link, [taskId], fromPage: pageId) != nil { shell.say("Link copied: paste it into a note") }
                    }
                }
            }
            MenuItem(palette: p, title: "Select", icon: "square-check-big", hint: phone ? nil : "⇧\(Self.mod)A") {
                run {
                    guard let pageId else { return }
                    NoteTasks.shared.toggle(taskId, page: pageId)
                    if phone { NoteTasks.shared.selecting = true }
                }
            }
            if on && editable {
                MenuItem(palette: p, title: "Break free from page", icon: "link-2-off") { run { session.detachTasks([taskId], shell: shell) } }
            }
            if on && editable && sub {
                MenuItem(palette: p, title: "Promote to a task", icon: "arrow-up-left") { run { session.promoteTasks([taskId], shell: shell) } }
            }
            if editable && sub {
                MenuItem(palette: p, title: "Make checklist item", icon: "list-checks") {
                    run {
                        let done = task.map { session.isDone($0) } ?? false
                        let id = taskId
                        TaskLineHub.edit?(id) { s in _ = s.taskToChecklistItem(taskId: id, checked: done) }
                    }
                }
            }
            if editable {
                MenuSeparator(palette: p)
                MenuItem(palette: p, title: "Delete", icon: "trash", danger: true) {
                    run { session.deleteWithUndo([taskId]) { text, undo in shell.say(text, undo: undo) } }
                }
            }
        }
    }

    private func run(_ work: () -> Void) {
        shell.menu = nil
        work()
    }
}

// MARK: The note's bulk bar (NoteBulkBar.tsx)

/// The bar over a note while task lines are picked: Complete · Move… · Break free · Cut · Copy · Delete. In the Task menu's
/// "Select tasks" mode it shows with nothing picked ("Click tasks to select them", Select all, Done); after an action the lines
/// are let go but the mode stays on until Done or Esc.
struct NoteBulkBar: View {
    let palette: Palette
    let pageId: String
    @Environment(\.phoneLayout) private var phone
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var moving = false

    var body: some View {
        let p = palette
        let nt = NoteTasks.shared
        let ids = nt.picks(on: pageId)
        let list = session.tasks.filter { ids.contains($0.id) }
        let allDone = !list.isEmpty && list.allSatisfy { session.isDone($0) }
        let on = nt.supported
        let n = ids.count
        let sticky = nt.sticky && nt.pickPage == pageId
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                if n == 0 {
                    Text(phone ? "Tap tasks to select" : "Click tasks to select them").font(.web(13.5, 500)).foregroundStyle(p.textMuted.color)
                        .padding(.horizontal, 8)
                    button(p, "check-check", "Select all", words: true) { if let all = TaskLineHub.pageTaskIds?() { nt.selectAll(all, page: pageId) } }
                } else {
                    Text("\(n) selected").font(.web(13.5, 600)).foregroundStyle(p.text.color).padding(.horizontal, 8)
                    if let all = TaskLineHub.pageTaskIds?(), all.count > n {
                        button(p, "square-check-big", "All") { nt.selectAll(all, page: pageId) }
                    }
                    button(p, allDone ? "rotate-ccw" : "circle-check", allDone ? "Reopen" : "Complete") {
                        if on {
                            session.bulkTasks(ids, allDone ? .reopen : .complete, allDone ? "Reopened" : "Completed", shell: shell)
                        } else {
                            for t in list { session.setDone(t, !allDone) }
                        }
                        nt.afterAction()
                    }
                    if on {
                        button(p, "folder-input", "Move…") { moving = true }
                        button(p, "link-2-off", "Break free") {
                            session.detachTasks(ids, shell: shell)
                            nt.afterAction()
                        }
                        button(p, "scissors", "Cut") {
                            session.clipTasks(.cut, ids, fromPage: pageId)
                            nt.afterAction()
                        }
                        button(p, "copy", "Copy") {
                            session.clipTasks(.copy, ids, fromPage: pageId)
                            nt.afterAction()
                        }
                    }
                    button(p, "trash", "Delete", danger: true) {
                        session.deleteWithUndo(ids) { text, undo in shell.say(text, undo: undo) }
                        nt.afterAction()
                    }
                }
                if sticky {
                    // The web's primary "Done" (End selecting, Esc).
                    Button { nt.clearPicks() } label: {
                        Text("Done").font(.web(13, 600)).foregroundStyle(Color.white)
                            .padding(.horizontal, 12).frame(height: 30)
                            .background(p.accent.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Done selecting")
                    .padding(.leading, 4)
                } else {
                    button(p, "x", "Done") { nt.clearPicks() }
                }
            }
            .padding(.horizontal, 8)
        }
        .frame(height: 48)
        .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(p.border.color, lineWidth: 1))
        .shadowLg(p)
        .frame(maxWidth: phone ? .infinity : 640)
        .padding(.horizontal, phone ? 10 : 0).padding(.bottom, 12)
        .sheet(isPresented: $moving) {
            TaskMovePicker(palette: p, exclude: nil) { page in
                moving = false
                if let page {
                    session.moveTasks(ids, toPage: page, shell: shell)
                    nt.afterAction()
                }
            }
        }
    }

    private func button(_ p: Palette, _ icon: String, _ title: String, danger: Bool = false, words: Bool = false, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Icon(icon, 15, danger ? p.danger.color : p.text2.color)
                if !phone || words { Text(title).font(.web(13, 500)).foregroundStyle(danger ? p.danger.color : p.text2.color) }
            }
            .padding(.horizontal, 8).frame(height: 34)
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
        .accessibilityLabel(title)
    }
}

// MARK: Move to page…

/// "Move to page…": the pages of the tree, newest first, with a search; picking one moves the tasks to its end.
struct TaskMovePicker: View {
    let palette: Palette
    let exclude: String?
    let done: (String?) -> Void
    @Environment(SessionModel.self) private var session
    @State private var query = ""

    var body: some View {
        let p = palette
        let all = session.pageChoices(excluding: exclude ?? "")
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let shown = q.isEmpty ? all : all.filter { $0.title.lowercased().contains(q) || $0.crumb.lowercased().contains(q) }
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Move to page").font(.web(16, 650)).foregroundStyle(p.text.color)
                Spacer()
                Button { done(nil) } label: { Icon("x", 16, p.text2.color) }.buttonStyle(.plain).accessibilityLabel("Cancel")
            }
            .padding(14)
            TextField("Search pages", text: $query)
                .textFieldStyle(.plain).font(.web(14))
                .padding(.horizontal, 10).frame(height: 34)
                .background(p.bgSubtle.color, in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(p.border.color, lineWidth: 1))
                .padding(.horizontal, 14).padding(.bottom, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(shown, id: \.id) { c in
                        Button { done(c.id) } label: {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(c.title.isEmpty ? "Untitled" : c.title).font(.web(14)).foregroundStyle(p.text.color).lineLimit(1)
                                if !c.crumb.isEmpty { Text(c.crumb).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1) }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(.horizontal, 14).padding(.vertical, 8)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                    }
                    if shown.isEmpty {
                        Text("No pages").font(.web(13.5)).foregroundStyle(p.textMuted.color).padding(14)
                    }
                }
            }
        }
        .frame(minWidth: 320, idealWidth: 380, minHeight: 360, idealHeight: 480)
        .background(p.bgElevated.color)
    }
}
