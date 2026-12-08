import NotiveloCore
import Observation
import SwiftUI

/// How the task views are filtered, sorted and grouped (src/pages/tasks/taskViewState.ts and src/lib/taskViews.ts): one state
/// for the ribbon (iPad, Mac) and the in-page controls (iPhone). Kept while the app runs; another workspace starts clean.
/// Only the tasks the app already has are filtered here; "Completed" is the ones finished in the last 30 days the list carries.

enum TaskStatusFilter: String, CaseIterable {
    case open, done, any
    var label: String { self == .open ? "Open" : self == .done ? "Completed" : "All" }
}

enum TaskDueFilter: String, CaseIterable {
    case any, overdue, today, week, none
    var label: String {
        switch self {
        case .any: return "Any"
        case .overdue: return "Overdue"
        case .today: return "Today or earlier"
        case .week: return "Next 7 days"
        case .none: return "No date"
        }
    }
}

enum TaskSort: String, CaseIterable {
    /// `manual`: the order the rows were dragged into (TaskOrder.swift); listed last, as on the web.
    case due, priority, created, title, manual
    var label: String {
        switch self {
        case .due: return "Due date"
        case .priority: return "Priority"
        case .created: return "Newest"
        case .title: return "Name"
        case .manual: return "Manual"
        }
    }
}

enum TaskGrouping: String, CaseIterable {
    case none, due, assignee, team, note, priority
    var label: String {
        switch self {
        case .none: return "None"
        case .due: return "Due date"
        case .assignee: return "Assignee"
        case .team: return "Team"
        case .note: return "Page"
        case .priority: return "Priority"
        }
    }
}

enum TaskFilterKind: String, CaseIterable {
    case status, assignee, assignedBy, tags, noTags, team, priority, due, source, notebook, section
    /// One page's tasks: set by the note's Task menu ("Open in Tasks", the web's `?page=`), not offered in the filter menus.
    case page
    var label: String {
        switch self {
        case .status: return "Status"
        case .assignee: return "Assignee"
        case .assignedBy: return "Assigned by"
        case .tags: return "Tags"
        case .noTags: return "Without tags"
        case .team: return "Team"
        case .priority: return "Priority"
        case .due: return "Due"
        case .source: return "Source"
        case .notebook: return "Notebook"
        case .section: return "Section"
        case .page: return "Page"
        }
    }
    var icon: String {
        switch self {
        case .status: return "eye"
        case .assignee, .assignedBy: return "user"
        case .tags, .noTags: return "tag"
        case .team: return "users-round"
        case .priority: return "flag"
        case .due: return "calendar-days"
        case .source: return "file-text"
        case .notebook: return "book-open"
        case .section: return "folder"
        case .page: return "file-text"
        }
    }
}

/// One group of tasks in a list: a heading and its rows.
struct TaskBlock {
    var key: String
    var title: String
    var overdue = false
    /// The day the group stands for (new tasks added inside it get it).
    var dueDate: String?
    /// "Add task" shows under the group.
    var canAdd = false
    var tasks: [CoreTask]
}

@Observable
final class TaskViewState {
    var status: TaskStatusFilter = .open
    /// Values: me, others, unassigned, or a user id.
    var assignee: Set<String> = []
    /// Who set the assignee: me, or a user id (the web's `assignedBy`; Is not keeps tasks nobody assigned).
    var assignedBy: Set<String> = []
    var tags: Set<String> = []
    /// Tasks with none of these tags (the web's `tagsNone`, "Without tags").
    var noTags: Set<String> = []
    /// Team ids, or "none".
    var teams: Set<String> = []
    var priority: Set<Int> = []
    var due: TaskDueFilter = .any
    /// notes, standalone.
    var source: Set<String> = []
    /// Notebook ids: tasks on a page in one of them.
    var notebooks: Set<String> = []
    /// Section ids: tasks on a page in one of them or in a section nested under one.
    var sections: Set<String> = []
    /// Page ids: tasks on one of these pages (the Task menu's "Open in Tasks").
    var pages: Set<String> = []
    var includeSubteams = true
    /// The workspace chips (unified workspaces): empty = every workspace.
    var workspaces: Set<String> = []
    /// The kinds flipped to "is not" (they match tasks that have none of the values): Assignee, Team, Priority, Source
    /// (the web's `Pick.not`).
    var negated: Set<TaskFilterKind> = []
    /// The search box of an open filter menu (cleared when the menu closes).
    var filterQuery = ""
    var q = ""
    var sort: TaskSort = .due
    /// The open saved view's manual order (top-level task ids; its query's `order`).
    var order: [String] = []
    var group: TaskGrouping = .none
    var myGroup: TaskGrouping = .due
    var upcomingEveryone = false
    /// Team: by person (the cards) or by team.
    var teamByTeam = false
    /// Team by person: the one person shown ("none": unassigned); nil: everyone.
    var teamFocus: String?

    func isOn(_ kind: TaskFilterKind) -> Bool {
        switch kind {
        case .status: return status != .open
        case .assignee: return !assignee.isEmpty
        case .assignedBy: return !assignedBy.isEmpty
        case .tags: return !tags.isEmpty
        case .noTags: return !noTags.isEmpty
        case .team: return !teams.isEmpty
        case .priority: return !priority.isEmpty
        case .due: return due != .any
        case .source: return !source.isEmpty
        case .notebook: return !notebooks.isEmpty
        case .section: return !sections.isEmpty
        case .page: return !pages.isEmpty
        }
    }

    /// The conditions that are on (search text is separate).
    var activeKinds: [TaskFilterKind] { TaskFilterKind.allCases.filter { isOn($0) } }
    /// The conditions other than Status (the views other than All tasks are always Open).
    var activeFilters: [TaskFilterKind] { activeKinds.filter { $0 != .status } }

    func setNegated(_ kind: TaskFilterKind, _ on: Bool) {
        if on { negated.insert(kind) } else { negated.remove(kind) }
    }

    func clear(_ kind: TaskFilterKind) {
        negated.remove(kind)
        switch kind {
        case .status: status = .open
        case .assignee: assignee = []
        case .assignedBy: assignedBy = []
        case .tags: tags = []
        case .noTags: noTags = []
        case .team: teams = []
        case .priority: priority = []
        case .due: due = .any
        case .source: source = []
        case .notebook: notebooks = []
        case .section: sections = []
        case .page: pages = []
        }
    }

    func clearAll() {
        for k in TaskFilterKind.allCases where k != .status { clear(k) }
    }

    func reset() {
        clearAll()
        status = .open
        q = ""
        sort = .due
        order = []
        group = .none
        myGroup = .due
        upcomingEveryone = false
        teamByTeam = false
        teamFocus = nil
    }

    // MARK: Filtering

    /// `list` with the conditions applied (not Status: the caller picks open or done tasks first).
    func filter(_ all: [CoreTask], session: SessionModel, includeSearch: Bool = false) -> [CoreTask] {
        let picked = workspaces
        let list = picked.isEmpty ? all : all.filter { picked.contains($0.workspaceId) }
        let me = session.shownUser?.id
        let today = SessionModel.todayString
        let weekEnd = SessionModel.dayString(Calendar.current.date(byAdding: .day, value: 7, to: Date()) ?? Date())
        let query = includeSearch ? q.trimmingCharacters(in: .whitespaces).lowercased() : ""
        var scope: [String: Set<String>] = [:]
        for id in teams where id != "none" {
            var ids: Set<String> = [id]
            if includeSubteams { for t in session.teams where t.parentId == id { ids.insert(t.id) } }
            scope[id] = ids
        }
        var pageNotebook: [String: String] = [:]
        // For each page, its section and the sections above it (a ticked section covers its subsections).
        var pageSections: [String: Set<String>] = [:]
        if !notebooks.isEmpty || !sections.isEmpty, let tree = session.shownTree {
            let byId = Dictionary(tree.sections.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            for p in tree.pages {
                pageNotebook[p.id] = byId[p.sectionId]?.notebookId
                var chain: Set<String> = []
                var at: String? = p.sectionId
                while let id = at, chain.insert(id).inserted { at = byId[id]?.parentId }
                pageSections[p.id] = chain
            }
        }
        let notNotebook = negated.contains(.notebook), notSection = negated.contains(.section)
        let notAssignee = negated.contains(.assignee), notAssignedBy = negated.contains(.assignedBy), notTeam = negated.contains(.team)
        let notPriority = negated.contains(.priority), notSource = negated.contains(.source)
        return list.filter { t in
            if !query.isEmpty, !t.title.lowercased().contains(query), !t.description.lowercased().contains(query) { return false }
            if !assignee.isEmpty {
                let hit = assignee.contains { v in
                    switch v {
                    case "me": return t.assigneeId != nil && t.assigneeId == me
                    case "unassigned": return t.assigneeId == nil
                    case "others": return t.assigneeId != nil && t.assigneeId != me
                    default: return t.assigneeId == v
                    }
                }
                if hit == notAssignee { return false }
            }
            if !assignedBy.isEmpty {
                let hit = assignedBy.contains { v in
                    guard let who = v == "me" ? me : v else { return false }
                    return t.assignedBy == who
                }
                if hit == notAssignedBy { return false }
            }
            if !priority.isEmpty, priority.contains(Int(t.priority)) == notPriority { return false }
            switch due {
            case .any: break
            case .overdue: guard let d = t.dueDate, d < today else { return false }
            case .today: guard let d = t.dueDate, d <= today else { return false }
            case .week: guard let d = t.dueDate, d <= weekEnd else { return false }
            case .none: if t.dueDate != nil { return false }
            }
            if !source.isEmpty {
                let hit = source.contains { $0 == "notes" ? t.pageId != nil : t.pageId == nil }
                if hit == notSource { return false }
            }
            if !notebooks.isEmpty {
                let nb = t.pageId.flatMap { pageNotebook[$0] }
                let hit = nb.map { notebooks.contains($0) } ?? false
                if hit == notNotebook { return false }
            }
            if !sections.isEmpty {
                let chain = t.pageId.flatMap { pageSections[$0] } ?? []
                let hit = sections.contains { chain.contains($0) }
                if hit == notSection { return false }
            }
            if !pages.isEmpty, !(t.pageId.map { pages.contains($0) } ?? false) { return false }
            if !tags.isEmpty, !t.tagIds.contains(where: { tags.contains($0) }) { return false }
            if !noTags.isEmpty, t.tagIds.contains(where: { noTags.contains($0) }) { return false }
            if !teams.isEmpty {
                let team = session.details[t.id]?.teamId
                let hit = teams.contains { v in
                    if v == "none" { return team == nil }
                    guard let team else { return false }
                    return scope[v]?.contains(team) ?? false
                }
                if hit == notTeam { return false }
            }
            return true
        }
    }

    // MARK: Sorting and grouping

    static func sorted(_ list: [CoreTask], by key: TaskSort, order: [String] = []) -> [CoreTask] {
        if key == .manual { return TaskOrder.arrange(list, order) }
        return list.sorted { a, b in
            switch key {
            case .due, .manual:
                return (a.dueDate ?? "9999", a.dueTime ?? "99", a.priority, a.createdAt) < (b.dueDate ?? "9999", b.dueTime ?? "99", b.priority, b.createdAt)
            case .priority:
                return (a.priority, a.dueDate ?? "9999") < (b.priority, b.dueDate ?? "9999")
            case .created:
                return a.createdAt > b.createdAt
            case .title:
                return a.title.localizedCaseInsensitiveCompare(b.title) == .orderedAscending
            }
        }
    }

    /// The heading of a day: "Today · Sat 21 Nov", "Tomorrow · Sun 22 Nov", a weekday, then "30 Nov".
    static func dayTitle(_ date: String) -> String {
        guard let d = Due.date(date), let n = Due.days(date) else { return date }
        switch n {
        case 0: return "Today · " + Due.format(d, "EEE d MMM")
        case 1: return "Tomorrow · " + Due.format(d, "EEE d MMM")
        case 2...6: return Due.format(d, "EEEE")
        default: return Due.format(d, "EEE d MMM")
        }
    }

    /// `list` sorted, then grouped as the web's `groupBy`: Overdue first, "No date", "Unassigned", "No team" and "Not on a page" last.
    static func grouped(_ list: [CoreTask], by key: TaskGrouping, sort: TaskSort, order: [String] = [], session: SessionModel) -> [TaskBlock] {
        let items = sorted(list, by: sort, order: order)
        if key == .none { return [TaskBlock(key: "all", title: "", tasks: items)] }
        var order: [String] = []
        var blocks: [String: TaskBlock] = [:]
        func add(_ k: String, _ title: String, _ t: CoreTask, overdue: Bool = false, due: String? = nil, canAdd: Bool = false) {
            if blocks[k] == nil {
                blocks[k] = TaskBlock(key: k, title: title, overdue: overdue, dueDate: due, canAdd: canAdd, tasks: [])
                order.append(k)
            }
            blocks[k]?.tasks.append(t)
        }
        let today = SessionModel.todayString
        let teamOrder = orderedTeams(session.teams)
        for t in items {
            switch key {
            case .none:
                break
            case .due:
                if let d = t.dueDate {
                    if d < today { add("!overdue", "Overdue", t, overdue: true) } else { add(d, dayTitle(d), t, due: d, canAdd: true) }
                } else {
                    add("~none", "No date", t, canAdd: true)
                }
            case .assignee:
                if let m = session.members.first(where: { $0.id == t.assigneeId }) { add("a" + m.name + m.id, m.name, t) } else { add("~", "Unassigned", t) }
            case .priority:
                add(String(t.priority), t.priority == 4 ? "No priority" : "Priority \(t.priority)", t)
            case .team:
                if let id = session.details[t.id]?.teamId, let i = teamOrder.firstIndex(where: { $0.team.id == id }) {
                    add("t" + String(format: "%05d", i), teamLabel(teamOrder[i].team, session.teams), t)
                } else {
                    add("~", "No team", t)
                }
            case .note:
                if let id = t.pageId, let page = session.shownTree?.pages.first(where: { $0.id == id }) {
                    add("p" + page.title + page.id, page.title.isEmpty ? "Untitled" : page.title, t)
                } else {
                    add("~", "Not on a page", t)
                }
            }
        }
        func rank(_ k: String) -> Int { k.hasPrefix("!") ? 0 : k.hasPrefix("~") ? 2 : 1 }
        return order.sorted { a, b in rank(a) != rank(b) ? rank(a) < rank(b) : a < b }.compactMap { blocks[$0] }
    }

    // MARK: Words

    /// "Assignee: Me, Ann" for a chip or the summary line.
    func summary(_ kind: TaskFilterKind, session: SessionModel) -> String {
        let joiner = negated.contains(kind) ? " is not " : ": "
        return "\(kind.label)" + joiner + valueNames(kind, session: session).joined(separator: ", ") + onlySuffix(kind)
    }

    /// A team filter without its subteams says "only", as the web does.
    private func onlySuffix(_ kind: TaskFilterKind) -> String {
        kind == .team && !includeSubteams && !teams.isEmpty && !teams.allSatisfy { $0 == "none" } ? " only" : ""
    }

    /// A phone chip's three parts (the web's `FilterChip`): the name, the word between ("is", "is not", "is any of"), and the values
    /// ("Alice, Bob +2").
    func chipParts(_ kind: TaskFilterKind, session: SessionModel) -> (key: String, joiner: String, value: String, not: Bool) {
        let names = valueNames(kind, session: session)
        let text = names.count > 2 ? names[0] + ", " + names[1] + " +\(names.count - 2)" : names.joined(separator: ", ")
        let not = negated.contains(kind)
        let joiner = kind == .tags ? "is any of" : kind == .noTags ? "" : not ? "is not" : "is"
        return (kind.label, joiner, text + onlySuffix(kind), not)
    }

    private func valueNames(_ kind: TaskFilterKind, session: SessionModel) -> [String] {
        let values: [String]
        switch kind {
        case .status: values = [status.label]
        case .assignee:
            values = assignee.sorted().map { v in
                switch v {
                case "me": return "Me"
                case "others": return "Someone else"
                case "unassigned": return "Unassigned"
                default: return session.member(v)?.name ?? "Someone"
                }
            }
        case .assignedBy: values = assignedBy.sorted().map { $0 == "me" ? "Me" : (session.member($0)?.name ?? "Someone") }
        case .tags: values = tags.compactMap { id in session.tags.first { $0.id == id }?.name }.sorted()
        case .noTags: values = noTags.compactMap { id in session.tags.first { $0.id == id }?.name }.sorted()
        case .team:
            values = teams.map { id in id == "none" ? "No team" : (session.teams.first { $0.id == id }.map { teamLabel($0, session.teams) } ?? "Team") }.sorted()
        case .priority: values = priority.sorted().map { $0 == 4 ? "No priority" : "Priority \($0)" }
        case .due: values = [due.label]
        case .source: values = source.sorted().map { $0 == "notes" ? "On pages" : "Standalone" }
        case .notebook: values = notebooks.compactMap { id in session.shownTree?.notebooks.first { $0.id == id }?.name }.sorted()
        case .section: values = sections.compactMap { id in session.shownTree?.sections.first { $0.id == id }?.name }.sorted()
        case .page: values = pages.map { id in session.shownTree?.pages.first { $0.id == id }.map { $0.title.isEmpty ? "Untitled" : $0.title } ?? "Page" }.sorted()
        }
        return values
    }
}

extension SessionModel {
    /// A task's team, once the full tasks are read (`taskDetails`): the list carries no team.
    func teamId(of task: CoreTask) -> String? { details[task.id]?.teamId }
}
