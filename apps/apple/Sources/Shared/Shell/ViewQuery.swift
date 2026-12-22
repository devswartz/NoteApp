import Foundation

// The query of a task view: what a saved view stores and what this device remembers (SavedViews.swift says how views work).
// Plain Foundation, so the unit tests compile it.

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
    /// The manual order (top-level task ids, at most `ViewQuery.orderLimit`); kept when another sort is picked.
    var order: [String] = []
    var group: TaskGrouping = .none
    /// The view it starts from.
    var base: TaskListKind = .all
    /// Finished tasks are listed too (the Completed toggle).
    var showCompleted = false
    /// Page ids (the note's "Open in Tasks", the web's `pageId` pick).
    var pages: Set<String> = []
    /// List or calendar, and the calendar's month (else week): a saved view's own fields, kept here for comparing.
    var presentation: TaskPresentation = .list
    var calMonth = true
    /// The workspace chips, only in this device's memory of the view on screen (`TaskViewMemory`); nil: not kept.
    var workspaces: [String]?

    /// The most ids a stored manual order keeps (as the server).
    static let orderLimit = 1500

    init() {}

    /// How a built-in view opens: Today and Upcoming grouped by date, My Tasks by workspace and page, Team by person.
    static func defaults(_ base: TaskListKind) -> ViewQuery {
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

    /// The same setup: filters, sort, group and Completed (what "modified" compares; not the manual order, the chips or list /
    /// calendar: a saved view adds those itself, `TaskViewState.presentationChanged`).
    func sameSetup(_ o: ViewQuery) -> Bool {
        sameFilters(o) && sort == o.sort && group == o.group && showCompleted == o.showCompleted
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

    init(json: String) {
        guard let data = json.data(using: .utf8), let root = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        let f = root["filters"] as? [String: Any] ?? [:]
        // As the web reads them (`normalizeFilters`): one string is one value ("any": off); in a list anything that isn't a
        // string is left out and the rest kept.
        func strings(_ value: Any?) -> [String] {
            ((value as? [Any]) ?? []).compactMap { $0 as? String }.filter { $0.utf16.count <= 200 }
        }
        func pick(_ key: String) -> [String] {
            if let s = f[key] as? String { return s == "any" || s.utf16.count > 200 ? [] : [s] }
            return Array(strings((f[key] as? [String: Any])?["values"]).prefix(50))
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
        tags = Set(strings(f["tagsAny"]).prefix(50))
        noTags = Set(strings(f["tagsNone"]).prefix(50))
        if let b = f["includeSubteams"] as? Bool { includeSubteams = b }
        if let s = f["q"] as? String, s.count <= 200 { q = s.trimmingCharacters(in: .whitespaces) }
        if let s = f["due"] as? String, let d = TaskDueFilter(rawValue: s) { due = d }
        if let s = f["status"] as? String, let d = TaskStatusFilter(rawValue: s) {
            status = d
        } else if [root["view"], f["view"], f["base"], f["from"]].contains(where: { ($0 as? String) == "completed" }) {
            // Saved before Status existed, from the old Completed view.
            status = .done
        }
        if let s = root["sort"] as? String, let d = TaskSort(rawValue: s) { sort = d }
        if let s = root["base"] as? String, let b = TaskListKind(rawValue: s) { base = b }
        // No group stored: the base's own; one this app doesn't know: none.
        if let stored = root["group"] {
            group = (stored as? String).flatMap { TaskGrouping(rawValue: $0) } ?? TaskGrouping.none
        } else {
            group = base.defaultGroup
        }
        if let o = root["order"] as? [Any] { order = Array(o.compactMap { $0 as? String }.prefix(ViewQuery.orderLimit)) }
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
        if !order.isEmpty { root["order"] = Array(order.prefix(ViewQuery.orderLimit)) }
        guard let data = try? JSONSerialization.data(withJSONObject: root, options: [.sortedKeys]) else { return "{}" }
        return String(data: data, encoding: .utf8) ?? "{}"
    }
}
