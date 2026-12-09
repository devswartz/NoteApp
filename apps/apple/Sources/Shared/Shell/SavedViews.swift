import NotiveloCore
import Observation
import SwiftUI

// Saved task views (src/pages/tasks/savedViews.ts, viewSetup.ts): a starting view (its base: Today, Upcoming, My Tasks,
// All tasks, Team) plus its filters, search, sort, group and the Completed toggle, kept on the server (own ones, and ones an
// owner or admin shares with the workspace). The query is the web's JSON:
// {"base": "my", "layout": "list", "filters": {...}, "sort": "due", "group": "place", "showCompleted": false}, with
// `filters.workspaces` when "Remember workspaces" was ticked. Views saved before bases existed read as All tasks, their
// Status "All" as the Completed toggle. Every filter the web has is read and written.

/// The conditions of a view, in the app's own terms (`TaskViewState`), and the web's JSON for them.
struct ViewQuery: Equatable {
    var status: TaskStatusFilter = .open
    var assignee: Set<String> = []
    var assignedBy: Set<String> = []
    var tags: Set<String> = []
    var noTags: Set<String> = []
    var notebooks: Set<String> = []
    var sections: Set<String> = []
    var teams: Set<String> = []
    var priority: Set<Int> = []
    var due: TaskDueFilter = .any
    var source: Set<String> = []
    var includeSubteams = true
    /// The kinds saved as "is not" (the web's `not` on a pick).
    var negated: Set<TaskFilterKind> = []
    var q = ""
    var sort: TaskSort = .due
    /// The manual order (top-level task ids, at most `TaskOrder.limit`); kept when another sort is picked.
    var order: [String] = []
    var group: TaskGrouping = .none
    /// The view it starts from.
    var base: Shell.TaskList = .all
    /// Finished tasks are listed too (the Completed toggle).
    var showCompleted = false
    /// Page ids (the note's "Open in Tasks", the web's `pageId` pick).
    var pages: Set<String> = []
    /// The workspace chips the view remembers ([] = all workspaces); nil: it follows the chips.
    var workspaces: [String]?

    init() {}

    /// How a built-in view opens: Today and Upcoming grouped by date, My Tasks by workspace and page, Team by person.
    static func defaults(_ base: Shell.TaskList) -> ViewQuery {
        var q = ViewQuery()
        q.base = base
        q.group = base.defaultGroup
        return q
    }

    /// The same filters and search (what "narrowed" compares).
    func sameFilters(_ o: ViewQuery) -> Bool {
        status == o.status && assignee == o.assignee && assignedBy == o.assignedBy && tags == o.tags && noTags == o.noTags
            && notebooks == o.notebooks && sections == o.sections && teams == o.teams && priority == o.priority && due == o.due
            && source == o.source && pages == o.pages && includeSubteams == o.includeSubteams && negated == o.negated
            && q.trimmingCharacters(in: .whitespaces) == o.q.trimmingCharacters(in: .whitespaces)
    }

    /// The same setup: filters, sort, group and Completed (what "modified" compares; not the manual order or the chips).
    func sameSetup(_ o: ViewQuery) -> Bool {
        sameFilters(o) && sort == o.sort && group == o.group && showCompleted == o.showCompleted
    }

    private func hasValues(_ kind: TaskFilterKind) -> Bool {
        switch kind {
        case .assignee: return !assignee.isEmpty
        case .assignedBy: return !assignedBy.isEmpty
        case .priority: return !priority.isEmpty
        case .source: return !source.isEmpty
        case .team: return !teams.isEmpty
        case .notebook: return !notebooks.isEmpty
        case .section: return !sections.isEmpty
        case .page: return !pages.isEmpty
        default: return false
        }
    }

    init(_ tv: TaskViewState) {
        status = tv.status
        assignee = tv.assignee
        assignedBy = tv.assignedBy
        tags = tv.tags
        noTags = tv.noTags
        notebooks = tv.notebooks
        sections = tv.sections
        teams = tv.teams
        priority = tv.priority
        due = tv.due
        source = tv.source
        includeSubteams = tv.includeSubteams
        negated = tv.negated.filter { tv.isOn($0) }
        q = tv.q.trimmingCharacters(in: .whitespaces)
        sort = tv.sort
        order = tv.order
        group = tv.group
        base = tv.base
        showCompleted = tv.showCompleted
        pages = tv.pages
    }

    init(json: String) {
        guard let data = json.data(using: .utf8), let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        let f = root["filters"] as? [String: Any] ?? [:]
        func pick(_ key: String) -> [String] {
            if let s = f[key] as? String { return s == "any" ? [] : [s] }
            return ((f[key] as? [String: Any])?["values"] as? [String]) ?? []
        }
        assignee = Set(pick("assignee"))
        assignedBy = Set(pick("assignedBy"))
        priority = Set(pick("priority").compactMap { Int($0) }.filter { (1...4).contains($0) })
        source = Set(pick("source").filter { $0 == "notes" || $0 == "standalone" })
        teams = Set(pick("teamId"))
        notebooks = Set(pick("notebookId"))
        sections = Set(pick("sectionId"))
        pages = Set(pick("pageId"))
        let picks: [(String, TaskFilterKind)] = [("assignee", .assignee), ("assignedBy", .assignedBy), ("priority", .priority), ("source", .source), ("teamId", .team),
                                                  ("notebookId", .notebook), ("sectionId", .section), ("pageId", .page)]
        for (key, kind) in picks
        where ((f[key] as? [String: Any])?["not"] as? Bool) == true && hasValues(kind) { negated.insert(kind) }
        tags = Set((f["tagsAny"] as? [String]) ?? [])
        noTags = Set((f["tagsNone"] as? [String]) ?? [])
        if let b = f["includeSubteams"] as? Bool { includeSubteams = b }
        if let s = f["q"] as? String, s.count <= 200 { q = s.trimmingCharacters(in: .whitespaces) }
        if let s = f["due"] as? String, let d = TaskDueFilter(rawValue: s) { due = d }
        if let s = f["status"] as? String, let d = TaskStatusFilter(rawValue: s) { status = d }
        if let s = root["sort"] as? String, let d = TaskSort(rawValue: s) { sort = d }
        if let s = root["base"] as? String, let b = Shell.TaskList(rawValue: s) { base = b }
        if let s = root["group"] as? String, let d = TaskGrouping(rawValue: s) {
            group = d
        } else if base != .all {
            group = base.defaultGroup
        }
        if let o = root["order"] as? [String] { order = Array(o.prefix(TaskOrder.limit)) }
        showCompleted = (root["showCompleted"] as? Bool) == true
        // Views from before the Completed toggle: Status "All" is the toggle.
        if status == .any {
            status = .open
            showCompleted = true
        }
        if let w = f["workspaces"] as? [String] { workspaces = w }
    }

    var json: String {
        func pick(_ values: [String], _ kind: TaskFilterKind? = nil) -> [String: Any] {
            ["values": values.sorted(), "not": kind.map { negated.contains($0) && !values.isEmpty } ?? false]
        }
        let filters: [String: Any] = [
            "q": q, "assignee": pick(Array(assignee), .assignee), "assignedBy": pick(Array(assignedBy), .assignedBy), "priority": pick(priority.map { String($0) }, .priority),
            "due": due.rawValue, "source": pick(Array(source), .source), "notebookId": pick(Array(notebooks), .notebook), "sectionId": pick(Array(sections), .section),
            "teamId": pick(Array(teams), .team), "includeSubteams": includeSubteams, "tagsAny": tags.sorted(), "tagsNone": noTags.sorted(),
            "status": status.rawValue, "pageId": pick(Array(pages), .page),
        ]
        var withChips = filters
        if let workspaces { withChips["workspaces"] = workspaces }
        var root: [String: Any] = ["base": base.rawValue, "layout": "list", "filters": withChips, "sort": sort.rawValue, "group": group.rawValue,
                                   "showCompleted": showCompleted]
        if !order.isEmpty { root["order"] = Array(order.prefix(TaskOrder.limit)) }
        guard let data = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys]) else { return "{}" }
        return String(data: data, encoding: .utf8) ?? "{}"
    }

    func apply(to tv: TaskViewState) {
        tv.reset()
        tv.status = status
        tv.assignee = assignee
        tv.assignedBy = assignedBy
        tv.tags = tags
        tv.noTags = noTags
        tv.notebooks = notebooks
        tv.sections = sections
        tv.teams = teams
        tv.priority = priority
        tv.due = due
        tv.source = source
        tv.includeSubteams = includeSubteams
        tv.negated = negated
        tv.q = q
        tv.sort = sort
        tv.order = order
        tv.group = group
        tv.showCompleted = showCompleted
        tv.pages = pages
    }
}

enum SavedViewDialog: Equatable {
    case save
    case rename(String)
    case delete(String)
}

/// The workspace's saved views, loaded from the server when a task view is first opened.
@Observable
final class SavedViewsModel {
    private(set) var views: [TaskViewInfo] = []
    private(set) var loadedFor: String?
    /// The saved view that is open (stays while its filters are edited, as the web's ?view=); nil: a built-in view.
    var openedId: String?
    /// The route change that opens a saved view must not open the built-in view clean.
    var opening = false

    func reset() {
        views = []
        loadedFor = nil
        openedId = nil
    }

    func load(_ session: SessionModel, force: Bool = false) {
        if session.preview {
            if loadedFor == nil {
                loadedFor = "preview"
                views = LookData.state == "saved-views" ? LookData.savedViews : []
            }
            return
        }
        guard let ws = session.workspaceId, force || loadedFor != ws else { return }
        loadedFor = ws
        session.call({ try $0.taskViews(workspaceId: ws) }) { result in
            if case let .success(list) = result, ws == session.workspaceId { self.views = list.sorted { $0.position < $1.position } }
        }
    }

    /// "New view" (the panel): saves the view on screen, as the web's panel does.
    func startNew(_ shell: Shell) {
        shell.drawerOpen = false
        shell.sheet = .savedView(.save)
    }

    func view(_ id: String?) -> TaskViewInfo? { id.flatMap { id in views.first { $0.id == id } } }

    /// The saved view that is open, if any.
    func current(_ tv: TaskViewState) -> TaskViewInfo? { view(openedId) }

    /// The view the manage items are about: the one opened.
    func managed(_ tv: TaskViewState) -> TaskViewInfo? { view(openedId) }

    func canManage(_ v: TaskViewInfo, _ session: SessionModel) -> Bool { v.ownerId == session.shownUser?.id || session.isAdmin }

    /// Open a saved view in the view it starts from, exactly as stored.
    func open(_ v: TaskViewInfo, _ shell: Shell, _ session: SessionModel) {
        let q = ViewQuery(json: v.queryJson)
        shell.bulk.clear()
        shell.tv.open(q.base, saved: q)
        // A view this person can't change keeps their manual order on this device.
        if !canManage(v, session), let mine = TaskOrder.shared.deviceView(v.id) {
            shell.tv.order = mine.order
            if mine.on {
                shell.tv.sort = .manual
                shell.tv.opened.sort = .manual
            }
        }
        if !shell.tv.teams.isEmpty || shell.tv.group == .team { session.loadAllDetails() }
        openedId = v.id
        shell.menu = nil
        opening = shell.route != .tasks(q.base)
        shell.drawerOpen = false
        shell.route = .tasks(q.base)
    }

    /// Save over the open view: what is on screen becomes what it opens with (its remembered chips follow the chips now).
    func saveOpen(_ v: TaskViewInfo, _ shell: Shell, _ session: SessionModel) {
        var query = ViewQuery(shell.tv)
        let keep = shell.tv.savedWorkspaces
        if keep != nil { query.workspaces = shell.tv.workspaces.sorted() }
        if query.sort == .manual, query.order.isEmpty { query.order = Array(TaskOrder.shared.order(for: shell.tv.base, shell, session).prefix(TaskOrder.limit)) }
        shell.tv.savedNow(workspaces: query.workspaces)
        if session.preview { return }
        update(v.id, queryJson: query.json, shell, session, done: "View saved")
    }

    private func fail(_ e: Error, _ shell: Shell) {
        if !(e is CancellationError) { shell.say(SessionModel.plainMessage(e)) }
    }

    func create(name: String, shared: Bool = false, rememberWorkspaces: Bool = false, _ shell: Shell, _ session: SessionModel) {
        var query = ViewQuery(shell.tv)
        if rememberWorkspaces { query.workspaces = shell.tv.workspaces.sorted() }
        if query.sort == .manual, query.order.isEmpty { query.order = Array(TaskOrder.shared.order(for: shell.tv.base, shell, session).prefix(TaskOrder.limit)) }
        let remembered = query.workspaces
        if session.preview {
            let v = TaskViewInfo(id: UUID().uuidString, workspaceId: "look", ownerId: session.shownUser?.id ?? "", shared: shared, name: name,
                                 queryJson: query.json, position: Double(views.count + 1), createdAt: "")
            views.append(v)
            openedId = v.id
            shell.tv.savedNow(workspaces: remembered)
            return
        }
        guard let ws = session.workspaceId else { return }
        session.call({ try $0.createTaskView(workspaceId: ws, name: name, queryJson: query.json, shared: shared) }) { result in
            switch result {
            case let .success(v):
                self.views.append(v)
                self.openedId = v.id
                shell.tv.savedNow(workspaces: remembered)
                shell.say("View saved")
            case let .failure(e): self.fail(e, shell)
            }
        }
    }

    private func update(_ id: String, name: String? = nil, queryJson: String? = nil, shared: Bool? = nil, _ shell: Shell, _ session: SessionModel, done: String? = nil) {
        session.call({ try $0.updateTaskView(id: id, name: name, queryJson: queryJson, shared: shared, position: nil) }) { result in
            switch result {
            case let .success(v):
                if let i = self.views.firstIndex(where: { $0.id == id }) { self.views[i] = v }
                if let done { shell.say(done) }
            case let .failure(e): self.fail(e, shell)
            }
        }
    }

    /// A drop (or Move up / down) in an opened view: its stored query with sort "manual" and the new order, saved at once
    /// (fields this app doesn't know are kept). Views this person can't change keep the order on this device.
    func saveOrder(_ v: TaskViewInfo, _ order: [String], _ shell: Shell, _ session: SessionModel) {
        let clipped = Array(order.prefix(TaskOrder.limit))
        guard canManage(v, session), !session.preview else {
            TaskOrder.shared.setDeviceView(v.id, order: clipped, on: true)
            return
        }
        var root = (v.queryJson.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
        root["sort"] = TaskSort.manual.rawValue
        root["order"] = clipped
        guard let data = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys]), let json = String(data: data, encoding: .utf8) else { return }
        update(v.id, queryJson: json, shell, session)
    }

    func rename(_ v: TaskViewInfo, to name: String, _ shell: Shell, _ session: SessionModel) {
        if session.preview { return }
        update(v.id, name: name, shell, session)
    }

    func updateToCurrent(_ v: TaskViewInfo, _ shell: Shell, _ session: SessionModel) { saveOpen(v, shell, session) }

    func setShared(_ v: TaskViewInfo, _ shared: Bool, _ shell: Shell, _ session: SessionModel) {
        if session.preview { return }
        update(v.id, shared: shared, shell, session, done: shared ? "Shared with the workspace" : "Only you see this view")
    }

    func delete(_ v: TaskViewInfo, _ shell: Shell, _ session: SessionModel) {
        if session.preview {
            views.removeAll { $0.id == v.id }
            return
        }
        session.call({ try $0.deleteTaskView(id: v.id) }) { result in
            switch result {
            case .success:
                self.views.removeAll { $0.id == v.id }
                if self.openedId == v.id { self.openedId = nil }
                shell.say("View deleted")
            case let .failure(e): self.fail(e, shell)
            }
        }
    }
}

extension LookData {
    static let savedViews: [TaskViewInfo] = {
        func query(priority: Set<Int> = [], assignee: Set<String> = [], due: TaskDueFilter = .any, sort: TaskSort, group: TaskGrouping) -> String {
            var q = ViewQuery()
            q.priority = priority
            q.assignee = assignee
            q.due = due
            q.sort = sort
            q.group = group
            return q.json
        }
        return [
            TaskViewInfo(id: "v-urgent", workspaceId: "look", ownerId: "demo", shared: false, name: "Urgent this week",
                         queryJson: query(priority: [1, 2], due: .week, sort: .priority, group: .none), position: 1, createdAt: ""),
            TaskViewInfo(id: "v-mine", workspaceId: "look", ownerId: "demo", shared: true, name: "Mine, by page",
                         queryJson: query(assignee: ["me"], sort: .due, group: .note), position: 2, createdAt: ""),
            TaskViewInfo(id: "v-unassigned", workspaceId: "look", ownerId: "ana", shared: true, name: "Unassigned",
                         queryJson: query(assignee: ["unassigned"], sort: .created, group: .none), position: 3, createdAt: ""),
        ]
    }()
}

// MARK: Menu and dialog

/// The ribbon's "Saved views" menu (and the phone's sheet).
struct SavedViewsMenu: View {
    let palette: Palette
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        let p = palette
        let model = shell.views
        let current = model.current(shell.tv)
        let managed = model.managed(shell.tv)
        MenuCard(palette: p, width: 260, maxHeight: 420) {
            if model.views.isEmpty {
                Text("No saved views yet. Filter any view, then Save.").font(.web(12.5)).foregroundStyle(p.textMuted.color)
                    .padding(.horizontal, 10).padding(.vertical, 8).frame(width: 236, alignment: .leading)
            }
            ForEach(model.views, id: \.id) { v in
                MenuItem(palette: p, title: v.name, icon: v.shared ? "users" : "bookmark", checked: current?.id == v.id) { model.open(v, shell, session) }
            }
            if let managed, model.canManage(managed, session) {
                MenuSeparator(palette: p)
                MenuLabel(palette: p, text: managed.name)
                MenuItem(palette: p, title: "Save \u{201C}\(managed.name)\u{201D}", icon: "bookmark", disabled: !shell.tv.dirty) {
                    shell.menu = nil
                    model.saveOpen(managed, shell, session)
                }
                MenuItem(palette: p, title: "Rename…", icon: "pencil") { shell.menu = nil; shell.sheet = .savedView(.rename(managed.id)) }
                if session.isAdmin {
                    MenuItem(palette: p, title: "Shared with workspace", icon: "users", checked: managed.shared) {
                        shell.menu = nil
                        model.setShared(managed, !managed.shared, shell, session)
                    }
                }
                MenuSeparator(palette: p)
                MenuItem(palette: p, title: "Delete view", icon: "trash", danger: true) { shell.menu = nil; shell.sheet = .savedView(.delete(managed.id)) }
            }
        }
    }
}

/// Save view, rename and delete (the web's prompt and confirm dialogs).
struct SavedViewCard: View {
    let kind: SavedViewDialog
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var text = ""
    @State private var shared = false
    @State private var remember = false
    @FocusState private var focused: Bool
    let theme = Theme.shared

    private var existing: TaskViewInfo? {
        switch kind {
        case .save: return nil
        case let .rename(id), let .delete(id): return shell.views.view(id)
        }
    }

    @ViewBuilder
    var body: some View {
        let name = text.trimmingCharacters(in: .whitespaces)
        switch kind {
        case .save, .rename:
            nameCard(name)
        case .delete:
            DialogCard(title: "Delete view?", description: "Delete the saved view “\(existing?.name ?? "")”\(existing?.shared == true ? " for everyone" : "")?",
                       width: width, close: { shell.sheet = nil }, hasBody: false) {
                EmptyView()
            } foot: {
                DialogButton(title: "Cancel") { shell.sheet = nil }
                DialogButton(title: "Delete", style: .danger) {
                    if let v = existing { shell.views.delete(v, shell, session) }
                    shell.sheet = nil
                }
            }
        }
    }

    private func nameCard(_ name: String) -> some View {
        let p = theme.chrome
        let saving = kind == .save
        return DialogCard(title: saving ? "Save view" : "Rename view", width: width, close: { shell.sheet = nil }) {
            VStack(alignment: .leading, spacing: 12) {
                DialogField(label: "Name", placeholder: "", text: $text, focused: $focused) { if !name.isEmpty { send(name) } }
                if saving && session.isAdmin {
                    checkRow("Share with the workspace", on: shared, p) { shared.toggle() }
                }
                if saving && !session.preview && session.workspaces.count > 1 {
                    checkRow("Remember workspaces", on: remember, p) { remember.toggle() }
                }
            }
        } foot: {
            DialogButton(title: "Cancel") { shell.sheet = nil }
            DialogButton(title: saving ? "Save" : "Rename", style: .primary, enabled: !name.isEmpty) { send(name) }
        }
        .onAppear {
            if case .rename = kind { text = existing?.name ?? "" }
            if LookData.state == nil { DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { focused = true } }
        }
    }

    private func checkRow(_ title: String, on: Bool, _ p: Palette, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if on {
                    Icon("square-check", 16, p.accent.color)
                } else {
                    RoundedRectangle(cornerRadius: 3).stroke(p.textMuted.color, lineWidth: 1.5).frame(width: 14, height: 14).padding(1)
                }
                Text(title).font(.web(14)).foregroundStyle(p.text.color)
            }
        }
        .buttonStyle(.plain)
    }

    private func send(_ name: String) {
        let clipped = String(name.prefix(60))
        switch kind {
        case .save: shell.views.create(name: clipped, shared: shared, rememberWorkspaces: remember, shell, session)
        case .rename: if let v = existing, v.name != clipped { shell.views.rename(v, to: clipped, shell, session) }
        case .delete: break
        }
        shell.sheet = nil
    }
}
