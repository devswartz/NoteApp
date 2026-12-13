import NotiveloCore
import Observation
import SwiftUI

// Saved task views above workspaces (docs/rewrite/tasks-workspaces-calendar.md §2, §5; src/pages/tasks/savedViews.ts,
// viewSetup.ts): a view belongs to its owner and has a workspace scope (every workspace, or the ones picked), list or
// calendar (and week or month), and a query: its base (Today, Upcoming, My Tasks, All tasks, Team), filters, search, sort,
// group, the Completed toggle and the manual order. The query is the web's JSON without `filters.workspaces` and `layout`
// (those are the view's own fields, `SavedViewInfo`): {"base": "my", "filters": {...}, "sort": "due", "group": "place",
// "showCompleted": false}. A shared view is shared in one workspace ("Shared in <Workspace>"): its scope is that workspace,
// and it is listed only while the Tasks filter includes it. A view whose picked workspaces were all deleted is kept and asks
// for new ones. The core falls back to the per-workspace views on servers without them (`Core.savedViews`).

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
    /// List or calendar, and the calendar's month (else week): a saved view's own fields, kept here for comparing.
    var presentation: TaskPresentation = .list
    var calMonth = true
    /// The workspace chips, only in this device's memory of the view on screen (`TaskViewMemory`); nil: not kept.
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

    /// The same setup: filters, sort, group, Completed, list or calendar (and week or month on a calendar): what "modified"
    /// compares; not the manual order or the chips.
    func sameSetup(_ o: ViewQuery) -> Bool {
        sameFilters(o) && sort == o.sort && group == o.group && showCompleted == o.showCompleted && samePresentation(o)
    }

    func samePresentation(_ o: ViewQuery) -> Bool {
        presentation == o.presentation && (presentation == .list || calMonth == o.calMonth)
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
        presentation = tv.presentation
        calMonth = tv.calMonth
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
        // This device's memory of the view on screen (and older views' `layout`).
        if (root["show"] as? String) == "calendar" || (root["layout"] as? String) == "calendar" { presentation = .calendar }
        if (root["mode"] as? String) == "week" { calMonth = false }
    }

    /// The query a saved view stores (no workspaces, no layout: the view's own fields).
    var json: String { encode(device: false) }

    /// This device's memory of the view on screen: the query, the chips, list or calendar and week or month.
    var deviceJson: String { encode(device: true) }

    private func encode(device: Bool) -> String {
        func pick(_ values: [String], _ kind: TaskFilterKind? = nil) -> [String: Any] {
            ["values": values.sorted(), "not": kind.map { negated.contains($0) && !values.isEmpty } ?? false]
        }
        var filters: [String: Any] = [
            "q": q, "assignee": pick(Array(assignee), .assignee), "assignedBy": pick(Array(assignedBy), .assignedBy), "priority": pick(priority.map { String($0) }, .priority),
            "due": due.rawValue, "source": pick(Array(source), .source), "notebookId": pick(Array(notebooks), .notebook), "sectionId": pick(Array(sections), .section),
            "teamId": pick(Array(teams), .team), "includeSubteams": includeSubteams, "tagsAny": tags.sorted(), "tagsNone": noTags.sorted(),
            "status": status.rawValue, "pageId": pick(Array(pages), .page),
        ]
        if device, let workspaces { filters["workspaces"] = workspaces }
        var root: [String: Any] = ["base": base.rawValue, "filters": filters, "sort": sort.rawValue, "group": group.rawValue, "showCompleted": showCompleted]
        if device {
            root["show"] = presentation.rawValue
            root["mode"] = calMonth ? "month" : "week"
        }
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
        tv.presentation = presentation
        tv.calMonth = calMonth
    }
}

extension TaskViewState {
    /// List or calendar as the saved view stores it.
    var savedPresentation: SavedViewPresentation { presentation == .calendar ? .calendar : .list }
    var savedCalendarMode: SavedViewCalendarMode { calMonth ? .month : .week }
}

enum SavedViewDialog: Equatable {
    case save
    case rename(String)
    case delete(String)
    /// Share a view in a workspace (view id, workspace id): "Sharing limits this view to <Workspace>."
    case share(String, String)
}

/// The account's saved views (`Core.savedViews`, every personal view and every shared view of the person's workspaces),
/// loaded when Tasks first opens and again when the server says they changed (`SessionModel.viewsVersion`).
@Observable
final class SavedViewsModel {
    private(set) var views: [SavedViewInfo] = []
    private(set) var loaded = false
    @ObservationIgnored private var loadedUser: String?
    /// The saved view that is open (stays while its filters are edited, as the web's ?view=); nil: a built-in view.
    var openedId: String?
    /// The route change that opens a saved view must not open the built-in view clean.
    var opening = false

    func reset() {
        views = []
        loaded = false
        loadedUser = nil
        openedId = nil
    }

    private static func sorted(_ list: [SavedViewInfo]) -> [SavedViewInfo] { list.sorted { $0.position < $1.position } }

    func load(_ session: SessionModel, force: Bool = false) {
        if session.preview {
            if !loaded {
                loaded = true
                views = LookData.state == "saved-views" ? LookData.savedViews : []
            }
            return
        }
        let user = session.user?.id
        guard force || !loaded || loadedUser != user else { return }
        loaded = true
        loadedUser = user
        if views.isEmpty, let stored = session.local({ $0.cachedSavedViews(workspaceIds: []) }), let list = stored { views = Self.sorted(list) }
        session.call({ try $0.savedViews(workspaceIds: []) }) { result in
            guard case let .success(list) = result, session.user?.id == user else { return }
            self.views = Self.sorted(list)
            if let id = self.openedId, !list.contains(where: { $0.id == id }) { self.openedId = nil }
        }
    }

    /// "New view" (the panel): saves the view on screen, as the web's panel does.
    func startNew(_ shell: Shell) {
        shell.drawerOpen = false
        shell.sheet = .savedView(.save)
    }

    func view(_ id: String?) -> SavedViewInfo? { id.flatMap { id in views.first { $0.id == id } } }

    /// The saved view that is open, if any.
    func current(_ tv: TaskViewState) -> SavedViewInfo? { view(openedId) }

    /// The view the manage items are about: the one opened.
    func managed(_ tv: TaskViewState) -> SavedViewInfo? { view(openedId) }

    /// "My views": the person's own views, whatever the filter.
    var mine: [SavedViewInfo] { views.filter { $0.sharedWorkspaceId == nil } }

    /// "Shared in <Workspace>": the shared views of each workspace the Tasks filter includes (All counts), in workspace order.
    func sharedGroups(_ tv: TaskViewState, _ session: SessionModel) -> [(workspace: Workspace, views: [SavedViewInfo])] {
        let picked = tv.workspaces
        return session.shownWorkspaces.compactMap { ws in
            guard TaskScopeRules.listed(sharedWorkspaceId: ws.id, selected: picked) else { return nil }
            let list = views.filter { $0.sharedWorkspaceId == ws.id }
            return list.isEmpty ? nil : (ws, list)
        }
    }

    /// Every view listed for the filter (mine, then the shared groups).
    func listed(_ tv: TaskViewState, _ session: SessionModel) -> [SavedViewInfo] {
        mine + sharedGroups(tv, session).flatMap(\.views)
    }

    /// The person may save over, rename, share or delete it (their own, or shared and they are an owner or admin there).
    func canManage(_ v: SavedViewInfo, _ session: SessionModel) -> Bool {
        session.preview ? (v.ownerId == session.shownUser?.id || v.ownerId == "demo" || session.isAdmin) : v.canEdit
    }

    /// Only its owner stops sharing a view.
    func canUnshare(_ v: SavedViewInfo, _ session: SessionModel) -> Bool {
        v.sharedWorkspaceId != nil && (session.preview || v.ownerId == session.shownUser?.id)
    }

    static func isAdmin(_ ws: Workspace) -> Bool { ws.role == "owner" || ws.role == "admin" }

    /// The workspace a view would be shared in: its single workspace, the single workspace chip, the open workspace, then the
    /// first of its scope where the person is an owner or admin. Nil: they are one nowhere it could go.
    func shareTarget(_ scope: Set<String>, _ session: SessionModel) -> Workspace? {
        let all = session.shownWorkspaces
        let admin = all.filter(Self.isAdmin)
        if scope.count == 1, let ws = admin.first(where: { scope.contains($0.id) }) { return ws }
        if let open = session.shownWorkspace, Self.isAdmin(open), scope.isEmpty || scope.contains(open.id) { return open }
        return admin.first { scope.isEmpty || scope.contains($0.id) }
    }

    /// The view's scope as chips: its shared workspace, [] for every workspace, the picks; nil when they are gone.
    static func scope(_ v: SavedViewInfo) -> Set<String>? {
        TaskScopeRules.scope(sharedWorkspaceId: v.sharedWorkspaceId, allWorkspaces: v.allWorkspaces, workspaceIds: v.workspaceIds, scopeGone: v.scopeGone)
    }

    /// Open a saved view in the view it starts from, exactly as stored: its workspaces, list or calendar, week or month.
    func open(_ v: SavedViewInfo, _ shell: Shell, _ session: SessionModel) {
        var q = ViewQuery(json: v.queryJson)
        q.workspaces = nil
        q.presentation = v.presentation == .calendar ? .calendar : .list
        q.calMonth = v.calendarMode != .week
        shell.bulk.end()
        shell.tv.open(q.base, saved: q, workspaces: Self.scope(v))
        shell.tv.scopeGone = v.scopeGone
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

    private static func changes(name: String? = nil, query: String? = nil, workspaces: [String]? = nil, presentation: SavedViewPresentation? = nil,
                                mode: SavedViewCalendarMode? = nil, position: Double? = nil, share: String? = nil, unshare: Bool = false) -> SavedViewChanges {
        SavedViewChanges(name: name, queryJson: query, workspaceIds: workspaces, presentation: presentation, calendarMode: mode,
                         clearCalendarMode: false, position: position, shareInWorkspace: share, unshare: unshare)
    }

    /// The query of what is on screen, with the manual order when Manual is on.
    private func query(_ shell: Shell, _ session: SessionModel) -> ViewQuery {
        var query = ViewQuery(shell.tv)
        query.workspaces = nil
        if query.sort == .manual, query.order.isEmpty { query.order = Array(TaskOrder.shared.order(for: shell.tv.base, shell, session).prefix(TaskOrder.limit)) }
        return query
    }

    /// Save over the open view: what is on screen becomes what it opens with, the chips its workspaces (a shared view keeps
    /// its workspace).
    func saveOpen(_ v: SavedViewInfo, _ shell: Shell, _ session: SessionModel) {
        let q = query(shell, session)
        let shared = v.sharedWorkspaceId != nil
        let chips = shell.tv.workspaces
        shell.tv.savedNow(workspaces: shared ? shell.tv.savedWorkspaces : chips)
        if session.preview { return }
        let tv = shell.tv
        update(v.id, Self.changes(query: q.json, workspaces: shared ? nil : chips.sorted(), presentation: tv.savedPresentation, mode: tv.savedCalendarMode),
               shell, session, done: L10n.tasksViewSaved)
    }

    private func fail(_ e: Error, _ shell: Shell) {
        if !(e is CancellationError) { shell.say(SessionModel.plainMessage(e)) }
    }

    /// Save what is on screen as a new personal view over the chips' workspaces; `shareIn`: then share it there (its scope
    /// narrows to that workspace).
    func create(name: String, shareIn: String? = nil, _ shell: Shell, _ session: SessionModel) {
        let q = query(shell, session)
        let tv = shell.tv
        let chips = tv.workspaces
        let scope: Set<String> = shareIn.map { [$0] } ?? chips
        func opened(_ v: SavedViewInfo) {
            views.removeAll { $0.id == v.id }
            views.append(v)
            openedId = v.id
            if tv.prevWorkspaces == nil { tv.prevWorkspaces = chips }
            tv.workspaces = scope
            tv.savedNow(workspaces: scope)
        }
        if session.preview {
            opened(SavedViewInfo(id: UUID().uuidString, ownerId: session.shownUser?.id ?? "", sharedWorkspaceId: shareIn, allWorkspaces: scope.isEmpty,
                                 workspaceIds: scope.sorted(), scopeGone: false, presentation: tv.savedPresentation, calendarMode: tv.savedCalendarMode,
                                 name: name, queryJson: q.json, position: Double(views.count + 1), createdAt: "", updatedAt: "", canEdit: true))
            return
        }
        let presentation = tv.savedPresentation, mode = tv.savedCalendarMode
        session.call({ core -> SavedViewInfo in
            let made = try core.createSavedView(name: name, queryJson: q.json, workspaceIds: chips.sorted(), presentation: presentation, calendarMode: mode, id: nil)
            guard let shareIn else { return made }
            return try core.updateSavedView(viewId: made.id, changes: Self.changes(share: shareIn))
        }) { result in
            switch result {
            case let .success(v):
                opened(v)
                shell.say(L10n.tasksViewSaved)
            case let .failure(e): self.fail(e, shell)
            }
        }
    }

    private func update(_ id: String, _ changes: SavedViewChanges, _ shell: Shell, _ session: SessionModel, done: String? = nil,
                        then: ((SavedViewInfo) -> Void)? = nil) {
        session.call({ try $0.updateSavedView(viewId: id, changes: changes) }) { result in
            switch result {
            case let .success(v):
                if let i = self.views.firstIndex(where: { $0.id == id }) { self.views[i] = v } else { self.views.append(v) }
                then?(v)
                if let done { shell.say(done) }
            case let .failure(e): self.fail(e, shell)
            }
        }
    }

    /// A drop (or Move up / down) in an opened view: its stored query with sort "manual" and the new order, saved at once
    /// (fields this app doesn't know are kept). Views this person can't change keep the order on this device.
    func saveOrder(_ v: SavedViewInfo, _ order: [String], _ shell: Shell, _ session: SessionModel) {
        let clipped = Array(order.prefix(TaskOrder.limit))
        guard canManage(v, session), !session.preview else {
            TaskOrder.shared.setDeviceView(v.id, order: clipped, on: true)
            return
        }
        var root = (v.queryJson.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
        root["sort"] = TaskSort.manual.rawValue
        root["order"] = clipped
        guard let data = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys]), let json = String(data: data, encoding: .utf8) else { return }
        update(v.id, Self.changes(query: json), shell, session)
    }

    func rename(_ v: SavedViewInfo, to name: String, _ shell: Shell, _ session: SessionModel) {
        if session.preview { return }
        update(v.id, Self.changes(name: name), shell, session)
    }

    func updateToCurrent(_ v: SavedViewInfo, _ shell: Shell, _ session: SessionModel) { saveOpen(v, shell, session) }

    /// Share in a workspace (asks first when that narrows the view: `SavedViewDialog.share`), or stop sharing.
    func askShare(_ v: SavedViewInfo, _ shell: Shell, _ session: SessionModel) {
        shell.menu = nil
        if v.sharedWorkspaceId != nil {
            unshare(v, shell, session)
            return
        }
        let scope = Self.scope(v) ?? shell.tv.workspaces
        guard let ws = shareTarget(scope, session) else { return }
        if scope == [ws.id] { share(v, in: ws.id, shell, session) } else { shell.sheet = .savedView(.share(v.id, ws.id)) }
    }

    func share(_ v: SavedViewInfo, in ws: String, _ shell: Shell, _ session: SessionModel) {
        let name = session.shownWorkspaces.first { $0.id == ws }?.name ?? ""
        let shown = openedId == v.id
        if session.preview { return }
        update(v.id, Self.changes(share: ws), shell, session, done: L10n.appleTasksViewsSharedWith(workspace: name)) { _ in
            if shown {
                shell.tv.workspaces = [ws]
                shell.tv.savedNow(workspaces: [ws])
            }
        }
    }

    func unshare(_ v: SavedViewInfo, _ shell: Shell, _ session: SessionModel) {
        if session.preview { return }
        update(v.id, Self.changes(unshare: true), shell, session, done: L10n.appleTasksViewsOnlyYou)
    }

    /// The view on screen, or the chips: the workspace sharing would use (nil when the person is no owner or admin there).
    func shareTarget(for v: SavedViewInfo, _ tv: TaskViewState, _ session: SessionModel) -> Workspace? {
        if let ws = v.sharedWorkspaceId { return session.shownWorkspaces.first { $0.id == ws } }
        return shareTarget(Self.scope(v) ?? tv.workspaces, session)
    }

    func delete(_ v: SavedViewInfo, _ shell: Shell, _ session: SessionModel) {
        if session.preview {
            views.removeAll { $0.id == v.id }
            return
        }
        session.call({ try $0.deleteSavedView(viewId: v.id) }) { result in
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
    static let savedViews: [SavedViewInfo] = {
        func query(priority: Set<Int> = [], assignee: Set<String> = [], due: TaskDueFilter = .any, sort: TaskSort, group: TaskGrouping) -> String {
            var q = ViewQuery()
            q.priority = priority
            q.assignee = assignee
            q.due = due
            q.sort = sort
            q.group = group
            return q.json
        }
        func view(_ id: String, _ owner: String, shared: Bool, _ name: String, _ q: String, _ position: Double) -> SavedViewInfo {
            SavedViewInfo(id: id, ownerId: owner, sharedWorkspaceId: shared ? "demo-team" : nil, allWorkspaces: !shared, workspaceIds: shared ? ["demo-team"] : [],
                          scopeGone: false, presentation: .list, calendarMode: nil, name: name, queryJson: q, position: position,
                          createdAt: "", updatedAt: "", canEdit: owner == "demo")
        }
        return [
            view("v-urgent", "demo", shared: false, "Urgent this week", query(priority: [1, 2], due: .week, sort: .priority, group: .none), 1),
            view("v-mine", "demo", shared: true, "Mine, by page", query(assignee: ["me"], sort: .due, group: .note), 2),
            view("v-unassigned", "ana", shared: true, "Unassigned", query(assignee: ["unassigned"], sort: .created, group: .none), 3),
        ]
    }()
}

// MARK: Menu and dialog

/// The views of one list: "My views", then "Shared in <Workspace>" for each workspace the filter includes.
struct SavedViewsList: View {
    let palette: Palette
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        let p = palette
        let model = shell.views
        let current = model.openedId
        let groups = model.sharedGroups(shell.tv, session)
        if !model.mine.isEmpty {
            MenuLabel(palette: p, text: L10n.tasksViewsMine)
            ForEach(model.mine, id: \.id) { v in
                MenuItem(palette: p, title: v.name, icon: v.presentation == .calendar ? "calendar-days" : "bookmark", checked: current == v.id) { model.open(v, shell, session) }
            }
        }
        ForEach(groups, id: \.workspace.id) { g in
            MenuLabel(palette: p, text: L10n.tasksViewsSharedIn(workspace: g.workspace.name))
            ForEach(g.views, id: \.id) { v in
                MenuItem(palette: p, title: v.name, icon: "users", checked: current == v.id) { model.open(v, shell, session) }
            }
        }
    }
}

/// The ribbon's "Saved views" menu (and the phone's sheet).
struct SavedViewsMenu: View {
    let palette: Palette
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        let p = palette
        let model = shell.views
        let managed = model.managed(shell.tv)
        MenuCard(palette: p, width: 260, maxHeight: 420) {
            if model.listed(shell.tv, session).isEmpty {
                Text(L10n.appleTasksViewsEmpty).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                    .padding(.horizontal, 10).padding(.vertical, 8).frame(width: 236, alignment: .leading)
            }
            SavedViewsList(palette: p)
            if let managed, model.canManage(managed, session) {
                MenuSeparator(palette: p)
                MenuLabel(palette: p, text: managed.name)
                MenuItem(palette: p, title: "Save \u{201C}\(managed.name)\u{201D}", icon: "bookmark", disabled: !shell.tv.dirty && !shell.tv.chipsChanged) {
                    shell.menu = nil
                    model.saveOpen(managed, shell, session)
                }
                MenuItem(palette: p, title: L10n.appleTasksViewsRename, icon: "pencil") { shell.menu = nil; shell.sheet = .savedView(.rename(managed.id)) }
                SavedViewShareItem(view: managed, palette: p)
                MenuSeparator(palette: p)
                MenuItem(palette: p, title: L10n.taskViewDeleteView, icon: "trash", danger: true) { shell.menu = nil; shell.sheet = .savedView(.delete(managed.id)) }
            }
        }
    }
}

/// "Share with everyone in <Workspace>" (ticked once shared: "Shared with everyone in …", its owner unticks it).
struct SavedViewShareItem: View {
    let view: SavedViewInfo
    let palette: Palette
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        let model = shell.views
        if let ws = model.shareTarget(for: view, shell.tv, session),
           view.sharedWorkspaceId == nil ? SavedViewsModel.isAdmin(ws) : model.canUnshare(view, session) {
            let shared = view.sharedWorkspaceId != nil
            MenuItem(palette: palette, title: shared ? L10n.appleTasksViewsSharedWith(workspace: ws.name) : L10n.appleTasksViewsShareIn(workspace: ws.name),
                     icon: "users", checked: shared) {
                model.askShare(view, shell, session)
            }
        }
    }
}

/// Save view, rename, delete and share (the web's prompt and confirm dialogs).
struct SavedViewCard: View {
    let kind: SavedViewDialog
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var text = ""
    @State private var shared = false
    @FocusState private var focused: Bool
    let theme = Theme.shared

    private var existing: SavedViewInfo? {
        switch kind {
        case .save: return nil
        case let .rename(id), let .delete(id), let .share(id, _): return shell.views.view(id)
        }
    }

    @ViewBuilder
    var body: some View {
        let name = text.trimmingCharacters(in: .whitespaces)
        switch kind {
        case .save, .rename:
            nameCard(name)
        case .delete:
            DialogCard(title: "Delete view?", description: "Delete the saved view “\(existing?.name ?? "")”\(existing?.sharedWorkspaceId != nil ? " for everyone" : "")?",
                       width: width, close: { shell.sheet = nil }, hasBody: false) {
                EmptyView()
            } foot: {
                DialogButton(title: L10n.commonCancel) { shell.sheet = nil }
                DialogButton(title: "Delete", style: .danger) {
                    if let v = existing { shell.views.delete(v, shell, session) }
                    shell.sheet = nil
                }
            }
        case let .share(_, ws):
            let wsName = session.shownWorkspaces.first { $0.id == ws }?.name ?? ""
            DialogCard(title: L10n.appleTasksViewsShareTitle, description: L10n.tasksViewsShareNarrows(workspace: wsName),
                       width: width, close: { shell.sheet = nil }, hasBody: false) {
                EmptyView()
            } foot: {
                DialogButton(title: L10n.commonCancel) { shell.sheet = nil }
                DialogButton(title: L10n.appleTasksViewsShare, style: .primary) {
                    if let v = existing { shell.views.share(v, in: ws, shell, session) }
                    shell.sheet = nil
                }
            }
        }
    }

    /// The workspace a new view would be shared in (from the chips), when the person may share there.
    private var shareTarget: Workspace? {
        guard let ws = shell.views.shareTarget(shell.tv.workspaces, session), SavedViewsModel.isAdmin(ws) else { return nil }
        return ws
    }

    private func nameCard(_ name: String) -> some View {
        let p = theme.chrome
        let saving = kind == .save
        let target = saving ? shareTarget : nil
        return DialogCard(title: saving ? "Save view" : "Rename view", width: width, close: { shell.sheet = nil }) {
            VStack(alignment: .leading, spacing: 12) {
                DialogField(label: "Name", placeholder: "", text: $text, focused: $focused) { if !name.isEmpty { send(name) } }
                if let target {
                    checkRow(L10n.appleTasksViewsShareIn(workspace: target.name), on: shared, p) { shared.toggle() }
                    if shared && shell.tv.workspaces != [target.id] {
                        Text(L10n.tasksViewsShareNarrows(workspace: target.name)).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                    }
                }
            }
        } foot: {
            DialogButton(title: L10n.commonCancel) { shell.sheet = nil }
            DialogButton(title: saving ? L10n.commonSave : "Rename", style: .primary, enabled: !name.isEmpty) { send(name) }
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
        case .save: shell.views.create(name: clipped, shareIn: shared ? shareTarget?.id : nil, shell, session)
        case .rename: if let v = existing, v.name != clipped { shell.views.rename(v, to: clipped, shell, session) }
        case .delete, .share: break
        }
        shell.sheet = nil
    }
}
