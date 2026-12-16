import Foundation
import NotiveloCore

/// The place last visited in each workspace, per signed-in user, on this device (docs/design/remember-page-per-workspace.md).
/// The rules and the stored shape live in the core (`ws_memory.rs`, the web's `wsMem`); this is the storage and the
/// mapping between them and the shell's routes.
enum WsMemoryStore {
    static let key = "noteapp.sidebar.wsMem"

    static func load(user: String?, workspace: String) -> WsMemory? {
        wsMemoryLoad(allJson: UserDefaults.standard.string(forKey: key) ?? "", key: wsMemoryKey(userId: user, workspaceId: workspace))
    }

    static func remember(user: String?, workspace: String, _ patch: WsMemory) {
        let all = UserDefaults.standard.string(forKey: key) ?? ""
        if let json = wsMemoryPatch(allJson: all, key: wsMemoryKey(userId: user, workspaceId: workspace), patch: patch) {
            UserDefaults.standard.set(json, forKey: key)
        }
    }
}

extension Shell {
    /// Writes what the route now shows into this workspace's memory (view, and the Notes or Tasks place).
    func rememberPlace(_ session: SessionModel) {
        guard !session.preview, LookData.state == nil, session.phase == .signedIn, let ws = session.workspaceId else { return }
        // Right after a workspace switch the old workspace's route is still up: it is not this workspace's place.
        if pendingPlace != nil {
            if route == .notes { return }
            pendingPlace = nil // the person went somewhere themselves: that is the place now
        }
        var patch = WsMemory(view: nil, notes: nil, tasks: nil, nb: nil, sec: nil)
        switch route {
        case let .page(id):
            guard let tree = session.tree, let page = tree.pages.first(where: { $0.id == id }) else { return }
            patch.view = "notes"
            patch.notes = wsPagePath(workspaceId: ws, pageId: id)
            patch.sec = page.sectionId
            patch.nb = tree.sections.first { $0.id == page.sectionId }?.notebookId
        case let .section(id):
            guard let tree = session.tree, let section = tree.sections.first(where: { $0.id == id }) else { return }
            patch.view = "notes"
            patch.notes = wsNotesPath(workspaceId: ws, sectionId: id, notebookId: nil)
            patch.sec = id
            patch.nb = section.notebookId
        case .notes:
            patch.view = "notes"
            patch.notes = wsNotesPath(workspaceId: ws, sectionId: nil, notebookId: nil)
        case let .tasks(list):
            patch.view = "tasks"
            patch.tasks = wsTasksPath(workspaceId: ws, list: list.rawValue)
        case .calendar:
            patch.view = "tasks"
            patch.tasks = wsTasksPath(workspaceId: ws, list: "calendar")
        case .trashedPage, .settings:
            return
        }
        WsMemoryStore.remember(user: session.user?.id, workspace: ws, patch)
    }

    /// A workspace was entered with no target of its own (a switch, or the app opening into it): take its remembered
    /// view and place once its tree is there. A pending link wins and is left alone.
    func workspaceEntered(_ session: SessionModel) {
        guard !session.preview, LookData.state == nil, let ws = session.workspaceId else { return }
        pendingPlace = nil
        guard session.pendingLink == nil, route != .settings else { return }
        let device: String? = {
            switch route {
            case .tasks, .calendar: return "tasks"
            case .notes, .page, .section: return "notes"
            default: return nil
            }
        }()
        let mem = WsMemoryStore.load(user: session.user?.id, workspace: ws)
        pendingPlace = (ws, mem, device)
        applyPendingPlace(session)
    }

    /// Opens the pending place when the tree of its workspace is loaded (called again when the tree arrives).
    func applyPendingPlace(_ session: SessionModel) {
        guard let (ws, mem, device) = pendingPlace, ws == session.workspaceId, let tree = session.tree else { return }
        pendingPlace = nil
        guard session.pendingLink == nil, route != .settings else { return }
        if wsMemoryViewFor(mem: mem, lastView: device) == "tasks" {
            if let path = mem?.tasks, let list = wsTasksList(workspaceId: ws, path: path) {
                route = list == "calendar" ? .calendar : .tasks(TaskList(rawValue: list) ?? .today)
            } else {
                switch route {
                case .tasks, .calendar: break
                default: route = .tasks(.today)
                }
            }
            return
        }
        let has = WsExistence(pages: tree.pages.map(\.id), sections: tree.sections.map(\.id), notebooks: tree.notebooks.map(\.id))
        let target = wsMemoryResolveNotes(mem: mem, workspaceId: ws, has: has)
        menu = nil
        switch target {
        case let .path(path):
            if let page = wsPathPage(path: path) {
                open(page: page)
            } else if let sec = tree.sections.first(where: { path.hasSuffix("?sec=\($0.id)") }) {
                route = .section(sec.id)
            } else if let nb = tree.notebooks.first(where: { path.hasSuffix("?nb=\($0.id)") }) {
                notebookId = nb.id
                route = .notes
            } else {
                route = .notes
            }
        case let .section(id):
            // The section's first page, else its empty screen.
            if let first = tree.pages.filter({ $0.sectionId == id }).min(by: { $0.position < $1.position }) { open(page: first.id) } else { route = .section(id) }
        case let .notebook(id):
            notebookId = id
            route = .notes
        case nil:
            route = .notes
        }
    }
}
