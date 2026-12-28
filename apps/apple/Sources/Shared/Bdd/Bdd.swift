import Foundation
import NotiveloCore
import Observation
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// BDD test mode (docs/testing/bdd.md, section 6): the shared scenarios (features/*.feature) drive the app on the sample data.
///
/// Launch arguments (the XCUITest runtime, apps/apple/BddTests, passes them):
///   -previewSignedIn YES -bddFixture YES   corpus mode on `BDDFixtures/` (features/fixtures + the page documents made by
///                                          scripts/bdd-fixtures.ts), bundled only when the BDD CI job made the folder
///   -bddSession <uuid>                     this scenario's UserDefaults and store folder; a relaunch with the same uuid keeps
///                                          them ("I restart the app"), a new uuid starts from nothing
///   -bddPicks sample.png,Quarterly report.pdf   what the next file pickers return, in order (no system dialog)
///
/// Debug builds only: `Bdd.on` is the constant false in Release (TestFlight, App Store), and the fixture folder is never in
/// those builds (it is gitignored and made only by .github/workflows/bdd.yml). Nothing here changes how the app looks.
///
/// What runs for real: the shell, the tree, menus, the ribbon, the inbox, the canvas and its editor. Pages open live on a core
/// with its own store in the session folder and no server (`Core.withStore` + `resumeOffline`, unreachable), started from the
/// sample page documents, so typing, lists, tables, images, task lines and ink go through the same calls as on a real page and
/// stay on the device. The tree, tasks, notifications and the locked-pages password come from `BddStore` (corpus mode has no
/// server for them).
enum Bdd {
    #if DEBUG
    static let on: Bool = UserDefaults.standard.bool(forKey: "bddFixture") && UserDefaults.standard.bool(forKey: "previewSignedIn")
    #else
    static let on = false
    #endif

    /// Nothing listens here: the core tries it once, briefly, and stays offline.
    static let server = "http://127.0.0.1:9"
    static let startPage = "p-welcome"

    static var session: String {
        let s = UserDefaults.standard.string(forKey: "bddSession") ?? ""
        return s.isEmpty ? "default" : s
    }

    /// Application Support/BDD: one folder per session.
    static var root: URL? {
        try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            .appendingPathComponent("BDD", isDirectory: true)
    }

    static var sessionDir: URL? { root?.appendingPathComponent(session, isDirectory: true) }

    /// First thing at launch: a new session starts from nothing (this app's stored settings and every other session's folder
    /// go); the same session again (a restart) keeps them. Animations off.
    static func prepare() {
        guard on else { return }
        let defaults = UserDefaults.standard
        if defaults.string(forKey: "bdd.session") != session {
            if let bundle = Bundle.main.bundleIdentifier { defaults.removePersistentDomain(forName: bundle) }
            defaults.set(session, forKey: "bdd.session")
            if let root, let names = try? FileManager.default.contentsOfDirectory(atPath: root.path) {
                for name in names where name != session { try? FileManager.default.removeItem(at: root.appendingPathComponent(name)) }
            }
        }
        if let dir = sessionDir { try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true) }
        #if canImport(UIKit)
        UIView.setAnimationsEnabled(false)
        #endif
    }

    /// The session's core: a store in the session folder and no server. Pages open live on it, offline, and keep their edits.
    static func makeCore() -> Core {
        let file = (sessionDir ?? URL(fileURLWithPath: NSTemporaryDirectory())).appendingPathComponent("store.sqlite")
        let core = Core.withStore(serverUrl: server, dbPath: file.path)
        core.setNetworkReachable(reachable: false)
        core.resumeOffline(refreshToken: "bdd-offline", user: BddStore.shared.user)
        return core
    }

    /// A page just opened live: it gets its document (the sample one, or the page as it was when last closed, so edits stay
    /// across leaving and reopening it). Applying a Yjs update twice changes nothing, so this is safe on every open.
    static func seed(_ page: LivePage, pageId: String) {
        guard let doc = BddStore.shared.docs[pageId] else { return }
        try? page.applyUpdate(update: doc)
    }

    /// The bundled fixture folder.
    static var fixtures: URL? { Bundle.main.url(forResource: "BDDFixtures", withExtension: nil) }

    /// The next file a picker returns (`-bddPicks`), as a temporary copy; nil when none is queued (the picker then shows).
    static func nextPick() -> URL? {
        guard on else { return nil }
        let store = BddStore.shared
        guard !store.picks.isEmpty, let dir = fixtures else { return nil }
        let name = store.picks.removeFirst()
        let src = dir.appendingPathComponent(name)
        let dst = URL(fileURLWithPath: NSTemporaryDirectory()).appendingPathComponent(name)
        try? FileManager.default.removeItem(at: dst)
        guard (try? FileManager.default.copyItem(at: src, to: dst)) != nil else { return nil }
        return dst
    }
}

/// The sample data (features/fixtures/sample-data.json) as the shell shows it, and what the scenarios change in it.
@Observable
final class BddStore {
    static let shared = BddStore()

    private(set) var tree = Tree(notebooks: [], sections: [], pages: [])
    var tasks: [CoreTask] = []
    let user: User
    let workspace: Workspace
    @ObservationIgnored private(set) var password = ""
    @ObservationIgnored private(set) var notifications: [AppNotification] = []
    @ObservationIgnored private(set) var people: [String: String] = [:]
    @ObservationIgnored var docs: [String: Data] = [:]
    @ObservationIgnored var picks: [String] = []
    @ObservationIgnored private var made = 0

    private init() {
        var json: [String: Any] = [:]
        if let dir = Bdd.fixtures, let data = try? Data(contentsOf: dir.appendingPathComponent("sample-data.json")),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            json = obj
        }
        let u = json["user"] as? [String: Any] ?? [:]
        user = User(id: u["id"] as? String ?? "u-sample", email: u["email"] as? String ?? "sample@bdd.test",
                    name: u["name"] as? String ?? "Sample User", color: "#3b82f6", emailVerified: true)
        let w = json["workspace"] as? [String: Any] ?? [:]
        let wsId = w["id"] as? String ?? "ws-sample"
        workspace = Workspace(id: wsId, name: w["name"] as? String ?? "Sample Team", role: "owner", createdAt: "2026-12-01T00:00:00Z")
        password = json["lockedNotesPassword"] as? String ?? ""
        for p in json["people"] as? [[String: Any]] ?? [] {
            if let id = p["id"] as? String { people[id] = p["name"] as? String ?? id }
        }
        let now = ISO8601DateFormatter().string(from: Date())
        var notebooks: [Notebook] = []
        var sections: [CoreSection] = []
        var pages: [PageMeta] = []
        for (i, nb) in (json["notebooks"] as? [[String: Any]] ?? []).enumerated() {
            let nbId = nb["id"] as? String ?? "nb\(i)"
            notebooks.append(Notebook(id: nbId, name: nb["name"] as? String ?? "", color: "#6366f1", visibility: "shared", position: Double(i + 1)))
            for (j, s) in (nb["sections"] as? [[String: Any]] ?? []).enumerated() {
                let sId = s["id"] as? String ?? "s\(j)"
                // A section with "parent" (an earlier section's id) is a subsection of it.
                sections.append(CoreSection(id: sId, notebookId: nbId, parentId: s["parent"] as? String, name: s["name"] as? String ?? "",
                                            color: (s["private"] as? Bool ?? false) ? "#8b5cf6" : "#14b8a6", position: Double(j + 1)))
                for (k, p) in (s["pages"] as? [[String: Any]] ?? []).enumerated() {
                    pages.append(PageMeta(id: p["id"] as? String ?? "p\(k)", sectionId: sId, title: p["title"] as? String ?? "", icon: nil,
                                          position: Double(k + 1), updatedAt: now, locked: p["locked"] as? Bool ?? false))
                }
            }
        }
        tree = Tree(notebooks: notebooks, sections: sections, pages: pages)
        for t in json["tasks"] as? [[String: Any]] ?? [] {
            let done = t["done"] as? Bool ?? false
            tasks.append(CoreTask(id: t["id"] as? String ?? "", workspaceId: wsId, title: t["title"] as? String ?? "", description: "",
                                  done: done, priority: 4, dueDate: nil, dueTime: nil, assigneeId: t["assignee"] as? String,
                                  pageId: t["page"] as? String, parentId: nil, tagIds: [], checklistDone: nil, checklistTotal: nil,
                                  completedAt: done ? now : nil, createdAt: now, updatedAt: now, locked: false))
        }
        for n in json["notifications"] as? [[String: Any]] ?? [] {
            let read = n["read"] as? Bool ?? false
            notifications.append(AppNotification(id: n["id"] as? String ?? "", kind: n["kind"] as? String ?? "mention", workspaceId: wsId,
                                                 actorId: n["from"] as? String, title: n["text"] as? String ?? "", body: "", link: nil,
                                                 pageId: n["page"] as? String, taskId: n["task"] as? String, createdAt: now,
                                                 readAt: read ? now : nil, isRead: read))
        }
        if let dir = Bdd.fixtures, let data = try? Data(contentsOf: dir.appendingPathComponent("pages.json")),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: String] {
            for (id, b64) in obj { docs[id] = Data(base64Encoded: b64) }
        }
        let list = UserDefaults.standard.string(forKey: "bddPicks") ?? ""
        picks = list.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
    }

    var notebookId: String? { tree.notebooks.first?.id }
    func sectionOf(page id: String) -> String? { tree.pages.first { $0.id == id }?.sectionId }

    func setDone(_ id: String, _ done: Bool) {
        guard let i = tasks.firstIndex(where: { $0.id == id }) else { return }
        tasks[i].done = done
        tasks[i].completedAt = done ? ISO8601DateFormatter().string(from: Date()) : nil
    }

    func unlock(_ given: String) -> Bool { !password.isEmpty && given == password }

    /// The tree changes a scenario makes (corpus mode has no server for them). Others say they aren't in BDD mode.
    func run(_ op: TreeOp, name: String?, shell: Shell) {
        let text = (name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let now = ISO8601DateFormatter().string(from: Date())
        switch op {
        case let .newPage(section):
            made += 1
            let id = "p-made-\(made)"
            let position = (tree.pages.filter { $0.sectionId == section }.map(\.position).max() ?? 0) + 1
            tree.pages.append(PageMeta(id: id, sectionId: section, title: "", icon: nil, position: position, updatedAt: now, locked: false))
            shell.expanded.insert(section)
            shell.open(page: id)
        case let .rename(kind, id):
            guard !text.isEmpty else { return }
            switch kind {
            case .page: if let i = tree.pages.firstIndex(where: { $0.id == id }) { tree.pages[i].title = text; tree.pages[i].updatedAt = now }
            case .section: if let i = tree.sections.firstIndex(where: { $0.id == id }) { tree.sections[i].name = text }
            case .notebook: if let i = tree.notebooks.firstIndex(where: { $0.id == id }) { tree.notebooks[i].name = text }
            }
        default:
            shell.say("\(op.label) isn’t in BDD mode.")
        }
    }

    /// Pages dragged to a section: to its end, or to place `at` among the pages that stay there; they keep the order given.
    func move(pages ids: [String], to section: String, at: Int?) {
        let moving = Set(ids)
        var order = tree.pages.filter { $0.sectionId == section && !moving.contains($0.id) }.sorted { $0.position < $1.position }.map(\.id)
        order.insert(contentsOf: ids, at: min(max(at ?? order.count, 0), order.count))
        for (k, id) in order.enumerated() {
            guard let i = tree.pages.firstIndex(where: { $0.id == id }) else { continue }
            tree.pages[i].sectionId = section
            tree.pages[i].position = Double(k + 1)
        }
    }

    /// A page imported from a PDF (Import PDF…): a page in the section, named after the file.
    func addPage(section: String, title: String) -> String {
        made += 1
        let id = "p-made-\(made)"
        let position = (tree.pages.filter { $0.sectionId == section }.map(\.position).max() ?? 0) + 1
        tree.pages.append(PageMeta(id: id, sectionId: section, title: title, icon: nil, position: position,
                                   updatedAt: ISO8601DateFormatter().string(from: Date()), locked: false))
        return id
    }
}

// MARK: The model readout (`bdd-page-state`, docs/testing/bdd.md section 6)

/// BDD only: where the open page drew what XCUITest has no element for, so a step can aim its click (`titleEnds=` in the
/// page state). Set by the page's canvas; nil where a platform has real elements to aim by.
enum BddGeometry {
    /// `<taskId>~<boxId>~<dx>~<dy>|…`: just inside the end of each drawn task title's text, in points from the top-left corner
    /// of the element `box:<boxId>`.
    static var titleEnds: (() -> String)?
}

/// BDD only: what the page's undo path did lately (`trace=` in the page state a failed step prints).
enum BddTrace {
    private(set) static var text = ""
    static func note(_ s: String) {
        guard Bdd.on else { return }
        DispatchQueue.main.async { text = String((text.isEmpty ? s : text + "," + s).suffix(400)) }
    }

    /// The class of the responder that has the keyboard now ("none": no one).
    static var firstResponder: String {
        #if os(iOS)
        BddFirstResponder.found = nil
        UIApplication.shared.sendAction(#selector(UIResponder.bddNoteFirst(_:)), to: nil, from: nil, for: nil)
        return BddFirstResponder.found.map { String(describing: type(of: $0)) } ?? "none"
        #elseif os(macOS)
        // The key window's (typing goes there): a field being edited has the shared field editor, so the field's class too.
        guard let window = NSApp.keyWindow else { return NSApp.mainWindow == nil ? "nowindow" : "nokeywindow" }
        guard let r = window.firstResponder else { return "none" }
        var name = String(describing: type(of: r))
        if let t = r as? NSTextView, t.isFieldEditor, let d = t.delegate { name += ">" + String(describing: type(of: d)) }
        return name
        #else
        return "n/a"
        #endif
    }
}

#if os(iOS)
enum BddFirstResponder {
    static weak var found: UIResponder?
}

extension UIResponder {
    @objc func bddNoteFirst(_ sender: Any?) { BddFirstResponder.found = self }
}
#endif

/// What the open page holds now, for the scenarios' counts, caret, scroll and save state. Read from the live page every
/// quarter second while BDD mode is on.
@Observable
final class BddProbe {
    static let shared = BddProbe()
    private(set) var value = "title=;boxes=0"
    @ObservationIgnored private var started = false
    @ObservationIgnored weak var shell: Shell?

    func start(_ shell: Shell) {
        self.shell = shell
        guard Bdd.on, !started else { return }
        started = true
        tick()
    }

    private func tick() {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            guard let self else { return }
            self.read { self.tick() }
        }
    }

    private func read(_ next: @escaping () -> Void) {
        guard let shell, case let .page(id) = shell.route else {
            value = "title=;boxes=0;bullets=0;numbered=0;tables=0;images=0;pictureBoxes=0;tasks=0;printouts=0;ink=0;saved=1;scrollY=0;caret=none;caretTask=none"
            next()
            return
        }
        let title = BddStore.shared.tree.pages.first { $0.id == id }?.title ?? ""
        guard let live = shell.openLive, live.pageId == id else {
            value = "title=\(Self.clean(title));boxes=0;bullets=0;numbered=0;tables=0;images=0;pictureBoxes=0;tasks=0;printouts=0;ink=0;saved=0;scrollY=0;caret=none;caretTask=none"
            next()
            return
        }
        live.bddRead { [weak self] info, ink, printouts, pictures in
            guard let self else { return }
            self.value = Self.format(title: title, info: info, ink: ink, printouts: printouts, pictureBoxes: pictures, live: live)
            next()
        }
    }

    /// The id of the box view that has the caret (its `boxId`, as in `lines`).
    private static func caretBoxId(_ target: EditorTarget?) -> String? {
        #if os(macOS)
        return (target as? MacBoxView)?.boxId
        #else
        return (target as? BoxTextView)?.boxId
        #endif
    }

    private static func clean(_ s: String) -> String {
        s.replacingOccurrences(of: ";", with: ",").replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "|", with: "/")
    }

    private static func attr(_ n: ContentNode, _ name: String) -> String? {
        guard let a = n.attrs.first(where: { $0.name == name }) else { return nil }
        if case let .text(value) = a.value { return value }
        return nil
    }

    private static func text(_ n: ContentNode) -> String {
        if case .text = n.kind { return n.runs.map(\.text).joined() }
        return n.children.map(text).joined()
    }

    static func format(title: String, info: PageInfo?, ink: Int, printouts: Int, pictureBoxes: Int = 0, live: LivePageModel) -> String {
        var bullets = 0, numbered = 0, tables = 0, images = 0
        var taskIds: [String] = []
        var lines: [String] = []
        func walk(_ n: ContentNode) {
            switch n.kind {
            case .bulletList: bullets += n.children.filter { if case .listItem = $0.kind { return true } else { return false } }.count
            case .orderedList: numbered += n.children.filter { if case .listItem = $0.kind { return true } else { return false } }.count
            case .table: tables += 1
            case .image: images += 1
            case .taskRef: if let id = attr(n, "taskId") { taskIds.append(id) }
            default: break
            }
            n.children.forEach(walk)
        }
        func taskTitle(_ id: String) -> String {
            live.taskCallbacks.title(id: id) ?? BddStore.shared.tasks.first { $0.id == id }?.title ?? ""
        }
        /// A box's block lines: paragraphs and headings, each list item, each task line (its title), an image as "[image]".
        func blockLines(_ nodes: [ContentNode]) -> [String] {
            var out: [String] = []
            for n in nodes {
                switch n.kind {
                case .bulletList, .orderedList, .taskList:
                    for item in n.children { out.append(text(item.children.first ?? item)) }
                case .taskRef:
                    out.append(attr(n, "taskId").map(taskTitle) ?? "")
                case .image:
                    out.append("[image]")
                default:
                    out.append(text(n))
                }
            }
            return out
        }
        let content = info?.content ?? []
        for box in content {
            box.nodes.forEach(walk)
            let id = box.boxId ?? "default"
            let l = blockLines(box.nodes).map { clean($0.trimmingCharacters(in: .whitespaces)) }
            lines.append("\(id)~" + l.joined(separator: "~"))
        }
        let done: (String) -> Bool = { id in
            if let t = BddStore.shared.tasks.first(where: { $0.id == id }) { return t.done }
            return false
        }
        let taskList = taskIds.map { "\($0)~\(clean(taskTitle($0)))~\(done($0) ? 1 : 0)" }.joined(separator: "|")
        let focus = EditorFocus.shared
        // A task line's title has its own field: the caret there counts as in the box too.
        let taskWithCaret = focus.box?.currentTaskId()
        // The box with the caret by its id (docs/testing/bdd.md: `caret=<boxId>…`), "box" when the view isn't known.
        let caret = focus.active || taskWithCaret != nil ? (caretBoxId(focus.box) ?? "box") : "none"
        let caretTask = taskWithCaret ?? "none"
        // The task whose title field has the keyboard: typing goes into that title.
        #if os(macOS)
        let titleBox = focus.box as? MacBoxView
        let titleFocus = titleBox?.titleFieldHasKeyboard == true ? (titleBox?.focusedTitleId ?? "none") : "none"
        #else
        let titleFocus = (focus.box as? BoxTextView)?.focusedTitleId ?? "none"
        #endif
        let boxes = info?.boxes.count ?? 0
        return "title=\(clean(title));boxes=\(boxes);bullets=\(bullets);numbered=\(numbered);tables=\(tables);images=\(images);"
            + "pictureBoxes=\(pictureBoxes);tasks=\(taskIds.count);printouts=\(printouts);ink=\(ink);saved=1;scrollY=0;caret=\(caret);caretTask=\(caretTask);titleFocus=\(titleFocus);titleEnds=\(BddGeometry.titleEnds?() ?? "");trace=\(clean(BddTrace.text));fr=\(clean(BddTrace.firstResponder));canUndo=\(PageHistory.shared.canUndo);"
            + "taskList=\(taskList);lines=\(lines.joined(separator: "|"))"
    }
}

/// The readout as a hidden accessibility element (BDD mode only): `bdd-page-state`, its value the string above.
struct BddReadout: View {
    @Environment(Shell.self) private var shell
    var body: some View {
        if Bdd.on {
            Text(BddProbe.shared.value)
                .font(.system(size: 1))
                .opacity(0.01)
                .frame(width: 1, height: 1)
                .allowsHitTesting(false)
                .accessibilityIdentifier("bdd-page-state")
                .accessibilityValue(BddProbe.shared.value)
                .onAppear { BddProbe.shared.start(shell) }
        }
    }
}

extension View {
    /// An accessibility identifier when there is one (UI tests, docs/testing/bdd.md section 7); never shown.
    @ViewBuilder func optionalIdentifier(_ id: String?) -> some View {
        if let id { accessibilityIdentifier(id) } else { self }
    }
}
