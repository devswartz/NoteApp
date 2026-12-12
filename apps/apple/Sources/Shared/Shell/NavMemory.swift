import Foundation
import NotiveloCore
import SwiftUI

// Where things reopen on this device (Devon's request, 2026-12-09; the web's sidebarState `lastLoc` / `lastPage` and its task
// view state): the main area last used (Notes, Tasks, Calendar), the last notebook / section / page in Notes, the page last
// open in each notebook, and the Tasks view with its filters, search, group and sort. Kept in UserDefaults only: there is no
// server store for preferences (and the database schema is frozen). Corpus mode (the look shots) never reads or writes it.

/// "When opening a notebook" (Settings → Opening), per device.
enum NotebookOpening: String, CaseIterable {
    case last, overview, first

    var label: String {
        switch self {
        case .last: return "Last page I had open"
        case .overview: return "Notebook overview"
        case .first: return "First page"
        }
    }

    var detail: String {
        switch self {
        case .last: return "The page you had open in that notebook, in any section (default)."
        case .overview: return "The notebook itself, with its sections."
        case .first: return "The first page of the notebook’s first section."
        }
    }

    static let key = "noteapp.notebookOpening"

    static var current: NotebookOpening {
        get { NotebookOpening(rawValue: UserDefaults.standard.string(forKey: key) ?? "") ?? .last }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: key) }
    }
}

enum NavMemory {
    static let areaKey = "noteapp.lastArea"
    static let notesKey = "noteapp.lastNotes"
    static let notebookPagesKey = "noteapp.notebookLastPage"

    /// Off in corpus mode (look shots and UI tests start where their state says).
    static var enabled: Bool { !UserDefaults.standard.bool(forKey: "previewSignedIn") }

    /// The main area last used: notes, tasks or calendar.
    static var area: String? { UserDefaults.standard.string(forKey: areaKey) }

    /// What Notes showed last: kind (page, section, notes), id, and the notebook picked (iPad sidebar, phone list).
    static var lastNotes: [String: String] { (UserDefaults.standard.dictionary(forKey: notesKey) as? [String: String]) ?? [:] }

    /// Notebook id → the page last open in it.
    static var notebookPages: [String: String] {
        (UserDefaults.standard.dictionary(forKey: notebookPagesKey) as? [String: String]) ?? [:]
    }

    /// Remember the route that just opened (and the notebook shown on the Notes overview).
    static func record(_ route: Shell.Route, notebook: String?, phoneNotebook: String?, session: SessionModel) {
        guard enabled else { return }
        let d = UserDefaults.standard
        switch route {
        case let .page(id):
            d.set("notes", forKey: areaKey)
            d.set(["kind": "page", "id": id], forKey: notesKey)
            if let tree = session.tree, let page = tree.pages.first(where: { $0.id == id }),
               let nb = tree.sections.first(where: { $0.id == page.sectionId })?.notebookId {
                var map = notebookPages
                map[nb] = id
                // Notebooks that are gone drop out now and then.
                if map.count > 200 {
                    let live = Set(tree.notebooks.map(\.id))
                    map = map.filter { live.contains($0.key) }
                }
                d.set(map, forKey: notebookPagesKey)
            }
        case let .section(id):
            d.set("notes", forKey: areaKey)
            d.set(["kind": "section", "id": id], forKey: notesKey)
        case .notes:
            d.set("notes", forKey: areaKey)
            var entry = ["kind": "notes"]
            if let notebook { entry["notebook"] = notebook }
            if let phoneNotebook { entry["phoneNotebook"] = phoneNotebook }
            d.set(entry, forKey: notesKey)
        case .tasks:
            d.set("tasks", forKey: areaKey)
        case .calendar:
            d.set("calendar", forKey: areaKey)
        case .settings, .trashedPage:
            break
        }
    }

    /// The Notes route to reopen: the page or section last open while it still exists (once the tree is known), else the overview.
    static func notesRoute(_ session: SessionModel) -> (route: Shell.Route, notebook: String?, phoneNotebook: String?) {
        let last = lastNotes
        let tree = session.tree
        switch last["kind"] {
        case "page":
            if let id = last["id"], tree == nil || tree!.pages.contains(where: { $0.id == id }) || session.sharedPages.contains(where: { $0.id == id }) {
                return (.page(id), nil, nil)
            }
        case "section":
            if let id = last["id"], tree == nil || tree!.sections.contains(where: { $0.id == id }) { return (.section(id), nil, nil) }
        case "notes":
            let live: (String?) -> String? = { id in
                guard let id else { return nil }
                return tree == nil || tree!.notebooks.contains(where: { $0.id == id }) ? id : nil
            }
            return (.notes, live(last["notebook"]), live(last["phoneNotebook"]))
        default:
            break
        }
        return (.notes, nil, nil)
    }

    /// The page to open for a notebook by the "When opening a notebook" setting; nil: the notebook's overview.
    static func pageToOpen(notebook nb: String, _ session: SessionModel) -> String? {
        guard let tree = session.shownTree else { return nil }
        let sectionNb = Dictionary(tree.sections.map { ($0.id, $0.notebookId) }, uniquingKeysWith: { a, _ in a })
        switch NotebookOpening.current {
        case .overview:
            return nil
        case .last:
            guard let id = notebookPages[nb], let page = tree.pages.first(where: { $0.id == id }), sectionNb[page.sectionId] == nb else { return nil }
            return id
        case .first:
            let index = TreeIndex(tree)
            guard let notebook = index.notebooks.first(where: { $0.id == nb }) else { return nil }
            // The first section (in the tree's order, a section before its subsections) that has a page.
            func walk(_ list: [CoreSection]) -> String? {
                for s in list {
                    if let page = index.pages(in: s).first { return page.id }
                    if let deeper = walk(index.sections(in: s)) { return deeper }
                }
                return nil
            }
            return walk(index.sections(in: notebook))
        }
    }
}

extension Shell {
    /// The rail's, the tab bar's and the Mac menu's Notes: the notebook, section or page last open, not the overview.
    func showNotes(_ session: SessionModel) {
        guard NavMemory.enabled else {
            route = .notes
            return
        }
        let last = NavMemory.notesRoute(session)
        if let nb = last.notebook { notebookId = nb }
        phoneNotebook = last.phoneNotebook
        if case let .page(id) = last.route { open(page: id) } else { route = last.route }
    }

    /// The rail's, the tab bar's and the Mac menu's Tasks: the view last open (built-in or saved, with its filters, search,
    /// group and sort), else Today.
    func showTasks(_ session: SessionModel) {
        if case .tasks = route { return }
        if NavMemory.enabled, let list = TaskViewMemory.restore(into: self, session) {
            views.opening = true
            route = .tasks(list)
        } else {
            route = .tasks(.today)
        }
    }

    /// Open a notebook (the notebook picker, the phone's notebook list): its last page, its first page or its overview, as
    /// Settings → Opening says.
    func openNotebook(_ nb: String, _ session: SessionModel, phone: Bool) {
        menu = nil
        notebookId = nb
        if NavMemory.enabled, let page = NavMemory.pageToOpen(notebook: nb, session) {
            if phone { phoneNotebook = nb }
            open(page: page)
            return
        }
        if phone { phoneNotebook = nb }
        route = .notes
    }

    /// At launch: the main area last used (Notes reopens its last page or section; Tasks its view; Calendar).
    func restoreLaunchRoute() {
        guard NavMemory.enabled else { return }
        switch NavMemory.area {
        case "tasks":
            if let list = TaskViewMemory.storedList {
                route = .tasks(list)
                launchTasks = true
            }
        case "calendar":
            route = .calendar
        default:
            let last = NavMemory.lastNotes
            switch last["kind"] {
            case "page": if let id = last["id"] { route = .page(id); launchCheck = true }
            case "section": if let id = last["id"] { route = .section(id); launchCheck = true }
            case "notes":
                notebookId = last["notebook"]
                phoneNotebook = last["phoneNotebook"]
                launchCheck = phoneNotebook != nil || notebookId != nil
            default: break
            }
        }
    }

    /// Once the tree is known after launch: a page or section reopened from last time that is gone falls back to the overview;
    /// one that is there makes its workspace the open one.
    func checkLaunchRoute(_ session: SessionModel) {
        guard launchCheck, let tree = session.tree else { return }
        launchCheck = false
        switch route {
        case let .page(id):
            if tree.pages.contains(where: { $0.id == id }) {
                if let ws = session.workspaceOf(page: id) { session.focusWorkspace(ws) }
            } else if !session.sharedPages.contains(where: { $0.id == id }) {
                route = .notes
            }
        case let .section(id):
            if tree.sections.contains(where: { $0.id == id }) {
                if let ws = session.workspaceOf(section: id) { session.focusWorkspace(ws) }
            } else {
                route = .notes
            }
        default:
            break
        }
        if let nb = phoneNotebook, !tree.notebooks.contains(where: { $0.id == nb }) { phoneNotebook = nil }
        if let nb = notebookId, !tree.notebooks.contains(where: { $0.id == nb }) { notebookId = nil }
    }
}

/// The Tasks view last open, on this device: the list, the saved view (if one), how it opened and what is on screen now.
enum TaskViewMemory {
    static let key = "noteapp.lastTaskView"

    /// The list the stored view is on (launch picks the route from it before the session is known).
    static var storedList: Shell.TaskList? {
        guard let s = stored?["list"] as? String else { return nil }
        return Shell.TaskList(rawValue: s)
    }

    private static var stored: [String: Any]? {
        guard let data = UserDefaults.standard.string(forKey: key)?.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    /// What is saved for the view on screen (also what the screen watches to know when to save).
    static func snapshot(_ shell: Shell, _ session: SessionModel) -> String? {
        guard case let .tasks(list) = shell.route, let user = session.shownUser?.id else { return nil }
        var current = ViewQuery(shell.tv)
        current.workspaces = shell.tv.workspaces.sorted()
        var opened = shell.tv.opened
        opened.workspaces = shell.tv.savedWorkspaces?.sorted()
        var root: [String: Any] = ["user": user, "list": list.rawValue, "current": current.json, "opened": opened.json]
        if let id = shell.views.openedId { root["view"] = id }
        guard let data = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys]) else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ snapshot: String?) {
        guard NavMemory.enabled, let snapshot else { return }
        UserDefaults.standard.set(snapshot, forKey: key)
    }

    /// Put the stored view back on `shell.tv` (and the saved view's id); answers its list, or nil when nothing is stored for
    /// this account.
    static func restore(into shell: Shell, _ session: SessionModel) -> Shell.TaskList? {
        guard NavMemory.enabled, let root = stored, let user = session.shownUser?.id, root["user"] as? String == user,
              let raw = root["list"] as? String, let list = Shell.TaskList(rawValue: raw) else { return nil }
        let opened = ViewQuery(json: root["opened"] as? String ?? "{}")
        let current = ViewQuery(json: root["current"] as? String ?? "{}")
        shell.bulk.end()
        if let id = root["view"] as? String {
            shell.tv.open(list, saved: opened)
            shell.views.openedId = id
        } else {
            shell.openTaskView(list, session)
        }
        let keepOrder = shell.tv.order
        current.apply(to: shell.tv)
        if shell.tv.order.isEmpty { shell.tv.order = keepOrder }
        if let ws = current.workspaces {
            let live = Set(session.workspaces.map(\.id))
            shell.tv.workspaces = Set(ws.filter { live.isEmpty || live.contains($0) })
        }
        if list == .team || !shell.tv.teams.isEmpty || shell.tv.group == .team { session.loadAllDetails() }
        return list
    }
}
