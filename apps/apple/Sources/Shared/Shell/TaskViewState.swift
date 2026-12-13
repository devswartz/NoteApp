import NotiveloCore
import Observation
import SwiftUI

/// How the task views are filtered, sorted and grouped (src/pages/tasks/taskViewState.ts and src/lib/taskViews.ts): one state
/// for the ribbon (iPad, Mac) and the in-page controls (iPhone). Kept while the app runs; another workspace starts clean.
/// Only the tasks the app already has are filtered here; "Completed" is the ones finished in the last 30 days the list carries.

/// List or calendar (docs/rewrite/tasks-workspaces-calendar.md §5): Calendar is a way to show the Tasks view, not a view of its
/// own. A saved view remembers it (and week or month).
enum TaskPresentation: String, CaseIterable {
    case list, calendar
}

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
    /// `place`: My Tasks' grouping, by workspace, then notebook › page, Standalone last (the web's `placeGroups`).
    case none, due, assignee, team, note, place, priority
    var label: String {
        switch self {
        case .none: return "None"
        case .due: return "Due date"
        case .assignee: return "Assignee"
        case .team: return "Team"
        case .note: return "Page"
        case .place: return "Workspace & page"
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
    /// The numbers after the heading (Group: Assignee / Team: "7 open · 2 overdue · 3 done this week").
    var note: String? = nil
    var noteDanger = false
    /// My Tasks: the workspace the group belongs to (a heading above its first group).
    var workspace: String? = nil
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
    /// The open view's starting set (docs/design/tasks-page.md §3): Today, Upcoming and My Tasks are mine (a locked Me chip).
    var base: Shell.TaskList = .today
    /// Finished tasks show too, in a Completed section at the bottom (the View group's Completed toggle).
    var showCompleted = false
    /// How the open view opened: what Reset returns to and what "modified" compares with.
    var opened = ViewQuery()
    /// The open saved view's remembered workspace chips (Reset puts them back); nil: it follows the chips.
    var savedWorkspaces: Set<String>?
    /// The person's own workspace chips from before a saved view set them (put back when it is left).
    var prevWorkspaces: Set<String>?
    /// The open saved view's workspaces are all gone: the chips on screen are saved as its new scope (Pick workspaces).
    var scopeGone = false
    /// List or calendar; the calendar's month (else week) and the day it shows (YYYY-MM-DD).
    var presentation: TaskPresentation = .list
    var calMonth = true
    var calCursor = SessionModel.todayString
    /// View ▸ Expand subtasks: every task's subtasks listed under it.
    var expandSubs = false
    /// Compact rows, one line per task (iPad and Mac; remembered on this device, the web's `noteapp.tasks.density`).
    var compact: Bool {
        get { compactOn }
        set {
            compactOn = newValue
            UserDefaults.standard.set(newValue ? "compact" : "comfortable", forKey: TaskViewState.densityKey)
        }
    }
    private var compactOn = UserDefaults.standard.string(forKey: TaskViewState.densityKey) == "compact"
    static let densityKey = "noteapp.tasks.density"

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

    /// Everything blank (no filters, no search, default sort and group, Completed off); `open` and `apply` build on it.
    func reset() {
        clearAll()
        status = .open
        q = ""
        sort = .due
        order = []
        group = .none
        showCompleted = false
    }

    // MARK: Views (src/pages/tasks/taskViewState.ts)

    /// Today, Upcoming and My Tasks only show my tasks: their Me chip is locked and the Assignee filter doesn't apply.
    var lockedMe: Bool { base.lockedMe }

    /// "Me" is on: Assignee is exactly me.
    var meOn: Bool { !negated.contains(.assignee) && assignee == ["me"] }

    /// The Me toggle: "Assignee: me" on or off (other people picked in the Assignee filter go with it).
    func toggleMe() {
        let on = meOn
        negated.remove(.assignee)
        assignee = on ? [] : ["me"]
    }

    /// Open a view: a built-in one clean (its defaults, shown as list or calendar as now), a saved one as stored with its
    /// workspaces (`scope`: the view's, [] = all; nil keeps the chips: a view whose workspaces are gone). The workspace chips
    /// are the person's own otherwise, and come back when a saved view is left.
    func open(_ base: Shell.TaskList, saved: ViewQuery? = nil, workspaces scope: Set<String>? = nil) {
        var q = saved ?? ViewQuery.defaults(base)
        if saved == nil {
            q.presentation = presentation
            q.calMonth = calMonth
        }
        if saved != nil {
            if prevWorkspaces == nil { prevWorkspaces = workspaces }
            if let scope { workspaces = scope }
            savedWorkspaces = scope
        } else {
            if let prev = prevWorkspaces { workspaces = prev }
            prevWorkspaces = nil
            savedWorkspaces = nil
        }
        scopeGone = false
        self.base = base
        q.apply(to: self)
        opened = ViewQuery(self)
    }

    /// Back to how the view opened: its filters, search, group, sort, Completed, list or calendar; a saved view's chips too.
    func resetView() {
        if let ws = savedWorkspaces { workspaces = ws }
        let keepOrder = order
        // A built-in view keeps list or calendar (only a saved view stores it).
        let show = (presentation, calMonth)
        opened.apply(to: self)
        if savedWorkspaces == nil && prevWorkspaces == nil { (presentation, calMonth) = show }
        if order.isEmpty { order = keepOrder }
    }

    /// List or calendar (or week or month) differs from how the view opened: "modified" on a saved view only.
    var presentationChanged: Bool { !ViewQuery(self).samePresentation(opened) }

    /// The open saved view differs from what is stored: its setup, its chips, list or calendar.
    var savedViewChanged: Bool { dirty || chipsChanged || presentationChanged }

    /// The open view was saved: what is on screen is now what it opens with (`workspaces`: its scope now).
    func savedNow(workspaces: Set<String>?) {
        opened = ViewQuery(self)
        savedWorkspaces = workspaces
        scopeGone = false
    }

    /// The saved view's workspaces differ from the chips on screen, or are gone: Save stores the chips.
    var chipsChanged: Bool { scopeGone || (savedWorkspaces.map { $0 != workspaces } ?? false) }

    /// Anything differs from how the view opened (filters, search, group, sort, Completed).
    var dirty: Bool { !ViewQuery(self).sameSetup(opened) }
    /// Filters or search narrow the view beyond how it opened (not only a different layout).
    var narrowed: Bool { !ViewQuery(self).sameFilters(opened) }

    // MARK: Filtering

    /// `list` with the conditions applied (not Status: the caller picks open or done tasks first).
    func filter(_ all: [CoreTask], session: SessionModel, includeSearch: Bool = true, opened useOpened: Bool = false) -> [CoreTask] {
        if useOpened {
            // The view as it opened (the "of m" of "9 of 21"): the opened conditions on a scratch state.
            let scratch = TaskViewState()
            scratch.base = base
            opened.apply(to: scratch)
            scratch.workspaces = workspaces
            return scratch.filter(all, session: session, includeSearch: includeSearch)
        }
        let picked = workspaces
        let list = picked.isEmpty ? all : all.filter { picked.contains($0.workspaceId) }
        // Tags and teams match by name across the selected workspaces (a stored id stands for its name; §4).
        let tagsAny = TaskNames.sameNamed(tags, in: session.scopeTags(picked), all: session.allTags)
        let tagsNone = TaskNames.sameNamed(noTags, in: session.scopeTags(picked), all: session.allTags)
        let teamPool = session.scopeTeams(picked)
        let me = session.shownUser?.id
        let today = SessionModel.todayString
        let weekEnd = SessionModel.dayString(Calendar.current.date(byAdding: .day, value: 7, to: Date()) ?? Date())
        let query = includeSearch ? q.trimmingCharacters(in: .whitespaces).lowercased() : ""
        var scope: [String: Set<String>] = [:]
        for id in teams where id != "none" {
            var ids = TaskNames.sameNamedTeams([id], in: teamPool, all: session.shownTeams)
            ids.insert(id)
            if includeSubteams { for t in teamPool where t.parentId.map({ ids.contains($0) }) ?? false { ids.insert(t.id) } }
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
            if !assignee.isEmpty && !lockedMe {
                let hit = assignee.contains { v in
                    switch v {
                    case "me": return session.isMine(t)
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
            if !tags.isEmpty, !t.tagIds.contains(where: { tagsAny.contains($0) }) { return false }
            if !noTags.isEmpty, t.tagIds.contains(where: { tagsNone.contains($0) }) { return false }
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
        if key == .place { return placeGroups(list, sort: sort, order: order, session: session) }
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
        // Team groups are by merged name (one "Design" group for the Design teams of several workspaces).
        let merged = TaskNames.mergedTeams(session.shownTeams)
        let teamOrder = orderedTeams(merged)
        let teamName = Dictionary(session.shownTeams.map { ($0.id, TaskNames.key($0.name)) }, uniquingKeysWith: { a, _ in a })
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
                // By user id (ids are global), whatever workspace the person is a member of.
                if let m = session.member(t.assigneeId) { add("a" + m.name + m.id, m.name, t) } else { add("~", "Unassigned", t) }
            case .priority:
                add(String(t.priority), t.priority == 4 ? "No priority" : "Priority \(t.priority)", t)
            case .team:
                if let id = session.details[t.id]?.teamId, let name = teamName[id],
                   let i = teamOrder.firstIndex(where: { TaskNames.key($0.team.name) == name }) {
                    add("t" + String(format: "%05d", i), teamLabel(teamOrder[i].team, merged), t)
                } else {
                    add("~", "No team", t)
                }
            case .place:
                break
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

    /// My Tasks: by workspace (in the account's order), then notebook > page by name, tasks on no page last in each workspace
    /// ("Standalone"). Inside a group: due date (undated last), then priority, unless another sort is picked.
    static func placeGroups(_ list: [CoreTask], sort: TaskSort, order: [String], session: SessionModel) -> [TaskBlock] {
        let tree = session.shownTree
        let pages = Dictionary((tree?.pages ?? []).map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let sectionNb = Dictionary((tree?.sections ?? []).map { ($0.id, $0.notebookId) }, uniquingKeysWith: { a, _ in a })
        let nbName = Dictionary((tree?.notebooks ?? []).map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        let wsList = session.workspaces
        let wsRank = Dictionary(wsList.enumerated().map { ($1.id, $0) }, uniquingKeysWith: { a, _ in a })
        let wsName = Dictionary(wsList.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        var blocks: [String: TaskBlock] = [:]
        var ranks: [String: (Int, String, Int, String)] = [:]
        for t in list {
            let page = t.pageId.flatMap { pages[$0] }
            let nb = page.flatMap { sectionNb[$0.sectionId] }.flatMap { nbName[$0] }
            let pageKey = page?.id ?? (t.pageId != nil ? "~page" : "~none")
            let key = t.workspaceId + ":" + pageKey
            if blocks[key] == nil {
                var title = t.pageId != nil ? "Other pages" : "Standalone"
                if let page {
                    let name = page.title.isEmpty ? "Untitled" : page.title
                    title = nb.map { $0 + " \u{203A} " + name } ?? name
                }
                ranks[key] = (wsRank[t.workspaceId] ?? 1_000_000, t.workspaceId, page != nil ? 0 : (t.pageId != nil ? 1 : 2), title.lowercased())
                blocks[key] = TaskBlock(key: key, title: title, tasks: [], workspace: wsName[t.workspaceId] ?? "Shared with you")
            }
            blocks[key]?.tasks.append(t)
        }
        let keys = blocks.keys.sorted { a, b in
            let x = ranks[a]!, y = ranks[b]!
            return x != y ? x < y : a < b
        }
        return keys.compactMap { k -> TaskBlock? in
            guard var b = blocks[k] else { return nil }
            if sort == .due {
                b.tasks.sort { a, c in (a.dueDate ?? "9999", a.priority, a.dueTime ?? "99", a.createdAt) < (c.dueDate ?? "9999", c.priority, c.dueTime ?? "99", c.createdAt) }
            } else {
                b.tasks = sorted(b.tasks, by: sort, order: order)
            }
            return b
        }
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
        case .tags: values = TaskNames.unique(tags.compactMap { id in session.allTags.first { $0.id == id }?.name }).sorted()
        case .noTags: values = TaskNames.unique(noTags.compactMap { id in session.allTags.first { $0.id == id }?.name }).sorted()
        case .team:
            let all = session.shownTeams
            values = TaskNames.unique(teams.map { id in id == "none" ? "No team" : (all.first { $0.id == id }.map { teamLabel($0, all) } ?? "Team") }).sorted()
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
    /// Mine (the web's `isMine`): assigned to me, or nobody's and made by me (when the full copy says who made it).
    func isMine(_ t: CoreTask) -> Bool {
        guard let me = shownUser?.id else { return false }
        if let a = t.assigneeId { return a == me }
        return details[t.id]?.createdBy == me
    }

    /// A task's team, once the full tasks are read (`taskDetails`): the list carries no team.
    func teamId(of task: CoreTask) -> String? { details[task.id]?.teamId }
}
