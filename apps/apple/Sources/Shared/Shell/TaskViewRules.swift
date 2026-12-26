import Foundation

// What a task view lists, in what groups and order, and its counts: the web's rules (src/lib/taskViews.ts,
// src/pages/tasks/scope.ts, manualOrderCore.ts), so every app answers the same. Plain Foundation: the app runs these on its
// own tasks (`SessionModel.taskRules`), the unit tests on the shared cases (tests/contracts/task-views.json,
// UnitTests/TaskViewContractTests.swift).

/// The fields of a task the rules read (the core's `Task`).
protocol TaskFields {
    var id: String { get }
    var workspaceId: String { get }
    var title: String { get }
    var description: String { get }
    var priority: UInt8 { get }
    var dueDate: String? { get }
    var dueTime: String? { get }
    var assigneeId: String? { get }
    var assignedBy: String? { get }
    var pageId: String? { get }
    var parentId: String? { get }
    var completedAt: String? { get }
    var createdAt: String { get }
    var tagIds: [String] { get }
    var locked: Bool { get }
}

/// The fields of a team the rules read (the core's `TaskTeam`).
protocol TeamFields {
    var id: String { get }
    var name: String { get }
    var parentId: String? { get }
}

struct TeamInfo: TeamFields {
    let id: String
    let name: String
    let parentId: String?
}

/// The notebooks, sections and pages the tasks are on.
struct TaskPlaces {
    var notebooks: [(id: String, name: String)] = []
    var sections: [(id: String, notebookId: String, parentId: String?)] = []
    var pages: [(id: String, sectionId: String, title: String)] = []
}

/// One group of tasks in a list: a heading and its rows.
struct TaskBlockOf<T> {
    var key: String
    var title: String
    var overdue = false
    /// The day the group stands for (new tasks added inside it get it).
    var dueDate: String?
    /// "Add task" shows under the group.
    var canAdd = false
    var tasks: [T]
    /// The numbers after the heading (Group: Assignee / Team: "7 open · 2 overdue · 3 done this week").
    var note: String? = nil
    var noteDanger = false
    /// My Tasks: the workspace the group belongs to (a heading above its first group).
    var workspace: String? = nil
}

/// Now, and the days around it in one time zone (dates are YYYY-MM-DD).
struct TaskClock {
    let now: Date
    let today: String
    private let calendar: Calendar

    init(now: Date = Date(), zone: TimeZone = .current) {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = zone
        self.now = now
        calendar = c
        today = Self.day(now, c)
    }

    private static func day(_ date: Date, _ calendar: Calendar) -> String {
        let c = calendar.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", c.year ?? 0, c.month ?? 0, c.day ?? 0)
    }

    /// The local day of a moment.
    func day(_ date: Date) -> String { Self.day(date, calendar) }

    /// The local day of an ISO instant.
    func day(ofInstant iso: String) -> String? { Self.instant(iso).map { day($0) } }

    /// The day `offset` days from today.
    func day(plus offset: Int) -> String { day(calendar.date(byAdding: .day, value: offset, to: now) ?? now) }

    private static let withFraction: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()
    private static let plain = ISO8601DateFormatter()

    static func instant(_ iso: String) -> Date? { withFraction.date(from: iso) ?? plain.date(from: iso) }
}

/// Teams by their full label: a subteam is "Parent › Child", so "Youth › Music" is never "Staff › Music". Teams of several
/// workspaces with the same label (trimmed, any case) are one team to the filter and the groups.
enum TaskTeams {
    static func label<T: TeamFields>(_ team: T, in teams: [T]) -> String {
        guard let id = team.parentId, let parent = teams.first(where: { $0.id == id }) else { return team.name }
        return parent.name + " \u{203A} " + team.name
    }

    static func labelKey<T: TeamFields>(_ team: T, in teams: [T]) -> String { TaskScopeRules.key(label(team, in: teams)) }

    /// Each team's label key, by id.
    static func labelKeys<T: TeamFields>(_ teams: [T]) -> [String: String] {
        Dictionary(teams.map { ($0.id, labelKey($0, in: teams)) }, uniquingKeysWith: { a, _ in a })
    }

    /// Display order: each top team (as listed: the server sends teams by position) followed by its subteams.
    static func ordered<T: TeamFields>(_ teams: [T]) -> [(team: T, depth: Int)] {
        let ids = Set(teams.map { $0.id })
        var out: [(team: T, depth: Int)] = []
        for t in teams where t.parentId.map({ !ids.contains($0) }) ?? true {
            out.append((team: t, depth: 0))
            for c in teams where c.parentId == t.id { out.append((team: c, depth: 1)) }
        }
        return out
    }

    /// Every id the picked ids stand for: the teams with the same label, then their subteams.
    static func scope<T: TeamFields>(_ picked: Set<String>, subteams: Bool, in teams: [T]) -> Set<String> {
        let keys = labelKeys(teams)
        let names = Set(picked.compactMap { keys[$0] })
        var ids = picked
        for t in teams { if let k = keys[t.id], names.contains(k) { ids.insert(t.id) } }
        guard subteams else { return ids }
        let parents = ids
        for t in teams { if let p = t.parentId, parents.contains(p) { ids.insert(t.id) } }
        return ids
    }
}

/// A task ticked in a list keeps its row for a moment, dimmed, before it leaves the open tasks (the web's `lingering`:
/// 1400 ms, `.task-row.is-lingering { opacity: 0.55 }`).
enum TaskLinger {
    static let seconds = 1.4
    static let opacity = 0.55
}

struct TaskRules<T: TaskFields> {
    /// The signed-in person's id.
    var me: String?
    var clock = TaskClock()
    // What a list's task doesn't carry itself.
    var isDone: (T) -> Bool
    var createdBy: (T) -> String?
    var completedBy: (T) -> String?
    var teamId: (T) -> String?
    /// A person's name; nil when nobody of that id is known.
    var personName: (String) -> String? = { _ in nil }
    /// In the person's order.
    var workspaces: [(id: String, name: String)] = []
    /// Every workspace's tags and teams.
    var tags: [(id: String, name: String)] = []
    var teams: [TeamInfo] = []
    /// Read only when a rule needs it.
    var places: () -> TaskPlaces = { TaskPlaces() }
    /// Ticked a moment ago (`TaskLinger`): still among the open tasks, so its row doesn't jump away.
    var lingers: (T) -> Bool = { _ in false }

    // MARK: Which tasks

    /// Assigned to me, or nobody's and made by me.
    func isMine(_ t: T) -> Bool {
        guard let me else { return false }
        if let a = t.assigneeId { return a == me }
        return createdBy(t) == me
    }

    /// The tasks the lists can show as open (a locked page's too: the core sends them as "Locked task", as the web lists them).
    /// A task ticked a moment ago stays (the web's `visibleOpen`: open, or lingering).
    func open(_ tasks: [T]) -> [T] { tasks.filter { !isDone($0) || lingers($0) } }

    /// The days Upcoming covers: tomorrow through 14 days ahead.
    static var upcomingDays: ClosedRange<Int> { 1...14 }

    /// A built-in view's starting set, before any filter: Today is mine due today or earlier, Upcoming mine due tomorrow
    /// through 14 days ahead, My Tasks all of mine, All tasks and Team everything.
    func starting(_ base: TaskListKind, _ tasks: [T]) -> [T] {
        let list = open(tasks)
        let today = clock.today
        switch base {
        case .today:
            return list.filter { t in t.dueDate.map { $0 <= today } ?? false && isMine(t) }
        case .upcoming:
            let last = clock.day(plus: Self.upcomingDays.upperBound)
            return list.filter { t in t.dueDate.map { $0 > today && $0 <= last } ?? false && isMine(t) }
        case .my:
            return list.filter { isMine($0) }
        case .all, .team:
            return list
        }
    }

    /// The tasks with a row of their own: a subtask without a date sits under its parent when that is listed too.
    static func ownRows(_ list: [T]) -> [T] {
        let shown = Set(list.map { $0.id })
        return list.filter { t in
            guard let parent = t.parentId, t.dueDate == nil else { return true }
            return !shown.contains(parent)
        }
    }

    /// What a built-in view lists as it opens, each task once.
    func count(_ base: TaskListKind, _ tasks: [T]) -> Int { Self.ownRows(starting(base, tasks)).count }

    /// The finished tasks that belong to the view, newest first: Today mine finished today, Upcoming mine due in its days,
    /// My Tasks mine, the others every one; with the view's filters.
    func completed(_ q: ViewQuery, _ tasks: [T], workspaces: Set<String> = []) -> [T] {
        let today = clock.today
        let last = clock.day(plus: Self.upcomingDays.upperBound)
        let fitting = tasks.filter { t in
            guard isDone(t) else { return false }
            switch q.base {
            case .today: return isMine(t) && t.completedAt.flatMap { clock.day(ofInstant: $0) } == today
            case .upcoming: return isMine(t) && (t.dueDate.map { $0 > today && $0 <= last } ?? false)
            case .my: return isMine(t)
            case .all, .team: return true
            }
        }
        return Self.stable(filter(fitting, q, workspaces: workspaces)) { a, b in (a.completedAt ?? "") > (b.completedAt ?? "") }
    }

    // MARK: Filters

    /// `list` with the view's conditions (not Status: open or done tasks are picked first). `workspaces`: the chips; none: all.
    func filter(_ list: [T], _ q: ViewQuery, workspaces: Set<String> = [], includeSearch: Bool = true) -> [T] {
        let today = clock.today
        let weekEnd = clock.day(plus: 7)
        let query = includeSearch ? q.q.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() : ""
        // Today, Upcoming and My Tasks are mine already: the Assignee filter doesn't apply.
        let assignees = q.base.lockedMe ? [] : q.assignee
        let assigners = Set(q.assignedBy.compactMap { $0 == "me" ? me : $0 })
        // Tags and teams match by name in every workspace (a stored id stands for its name); teams by their full label.
        let tagsAny = TaskScopeRules.sameNamed(q.tags, pool: tags, all: tags)
        let tagsNone = TaskScopeRules.sameNamed(q.noTags, pool: tags, all: tags)
        let teamIds = TaskTeams.scope(q.teams.subtracting(["none"]), subteams: q.includeSubteams, in: teams)
        var pageNotebook: [String: String] = [:]
        // For each page, its section and the sections above it (a ticked section covers its subsections).
        var pageSections: [String: Set<String>] = [:]
        if !q.notebooks.isEmpty || !q.sections.isEmpty {
            let tree = places()
            let sections = Dictionary(tree.sections.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
            for p in tree.pages {
                pageNotebook[p.id] = sections[p.sectionId]?.notebookId
                var chain: Set<String> = []
                var at: String? = p.sectionId
                while let id = at, chain.insert(id).inserted { at = sections[id]?.parentId }
                pageSections[p.id] = chain
            }
        }
        /// Any of the kind's values matches (or, with "is not", none does); no values: no condition.
        func holds(_ kind: TaskFilterKind, _ off: Bool, _ hit: Bool) -> Bool { off || hit != q.negated.contains(kind) }

        func passes(_ t: T) -> Bool {
            if !workspaces.isEmpty, !workspaces.contains(t.workspaceId) { return false }
            if !query.isEmpty, !t.title.lowercased().contains(query), !t.description.lowercased().contains(query) { return false }
            if !assignees.isEmpty {
                let hit = assignees.contains { v in
                    switch v {
                    case "me": return isMine(t)
                    case "unassigned": return t.assigneeId == nil
                    case "others": return t.assigneeId != nil && t.assigneeId != me
                    default: return t.assigneeId == v
                    }
                }
                if !holds(.assignee, false, hit) { return false }
            }
            if !holds(.assignedBy, q.assignedBy.isEmpty, t.assignedBy.map { assigners.contains($0) } ?? false) { return false }
            if !holds(.priority, q.priority.isEmpty, q.priority.contains(Int(t.priority))) { return false }
            switch q.due {
            case .any: break
            case .overdue: guard let d = t.dueDate, d < today else { return false }
            case .today: guard let d = t.dueDate, d <= today else { return false }
            case .week: guard let d = t.dueDate, d <= weekEnd else { return false }
            case .none: if t.dueDate != nil { return false }
            }
            if !holds(.source, q.source.isEmpty, q.source.contains(t.pageId != nil ? "notes" : "standalone")) { return false }
            let notebook = t.pageId.flatMap { pageNotebook[$0] }
            if !holds(.notebook, q.notebooks.isEmpty, notebook.map { q.notebooks.contains($0) } ?? false) { return false }
            let sections = t.pageId.flatMap { pageSections[$0] } ?? []
            if !holds(.section, q.sections.isEmpty, !sections.isDisjoint(with: q.sections)) { return false }
            if !holds(.page, q.pages.isEmpty, t.pageId.map { q.pages.contains($0) } ?? false) { return false }
            if !q.tags.isEmpty, !t.tagIds.contains(where: { tagsAny.contains($0) }) { return false }
            if !q.noTags.isEmpty, t.tagIds.contains(where: { tagsNone.contains($0) }) { return false }
            if !q.teams.isEmpty {
                let hit = teamId(t).map { teamIds.contains($0) } ?? q.teams.contains("none")
                if !holds(.team, false, hit) { return false }
            }
            return true
        }
        return list.filter { passes($0) }
    }

    // MARK: Order

    /// Sorted so that equal items keep their places (the web's sort; Swift's own doesn't promise it).
    static func stable<E>(_ list: [E], _ before: (E, E) -> Bool) -> [E] {
        list.enumerated().sorted { a, b in
            if before(a.element, b.element) { return true }
            if before(b.element, a.element) { return false }
            return a.offset < b.offset
        }.map { $0.element }
    }

    /// `list` by a sort; Manual: `order` first (`arranged`), the rest by due date. Undated and untimed tasks come last.
    static func sorted(_ list: [T], by key: TaskSort, order: [String] = []) -> [T] {
        switch key {
        case .due:
            return stable(list) { a, b in
                (a.dueDate ?? "9999", a.dueTime ?? "99", a.priority, a.createdAt) < (b.dueDate ?? "9999", b.dueTime ?? "99", b.priority, b.createdAt)
            }
        case .priority:
            return stable(list) { a, b in (a.priority, a.dueDate ?? "9999") < (b.priority, b.dueDate ?? "9999") }
        case .created:
            return stable(list) { a, b in a.createdAt > b.createdAt }
        case .title:
            return stable(list) { a, b in a.title.localizedCompare(b.title) == .orderedAscending }
        case .manual:
            return arranged(sorted(list, by: .due), order)
        }
    }

    /// `list` in a manual order: the tasks in it first, by their place; the rest after, as they were.
    static func arranged(_ list: [T], _ order: [String]) -> [T] {
        guard !order.isEmpty else { return list }
        let rank = Dictionary(order.enumerated().map { ($0.element, $0.offset) }, uniquingKeysWith: { _, b in b })
        return stable(list) { a, b in (rank[a.id] ?? Int.max) < (rank[b.id] ?? Int.max) }
    }

    // MARK: Groups

    /// The groups the view shows for its open tasks `list` (filtered), top to bottom; none when it lists completed tasks
    /// only. `q.order`: the manual order.
    func blocks(_ q: ViewQuery, _ list: [T]) -> [TaskBlockOf<T>] {
        if q.status == .done { return [] }
        var rows = Self.ownRows(list)
        // Today's and Upcoming's days are listed by due date first: what another sort leaves equal stays in that order.
        if q.group == .due && (q.base == .today || q.base == .upcoming) { rows = Self.sorted(rows, by: .due) }
        return grouped(rows, by: q.group, sort: q.sort, order: q.order).filter { !$0.tasks.isEmpty }
    }

    /// `list` sorted, then grouped: Overdue first; "No date", "Unassigned", "No team" and "Not on a page" last. A day's
    /// heading is its date here; the app writes the words.
    func grouped(_ list: [T], by key: TaskGrouping, sort: TaskSort, order: [String] = []) -> [TaskBlockOf<T>] {
        if key == .place { return placeGroups(list, sort: sort, order: order) }
        if key == .none { return [TaskBlockOf(key: "all", title: "", tasks: Self.sorted(list, by: sort, order: order))] }
        // Manual: the groups come out as by due date, then each takes the order.
        let items = Self.sorted(list, by: sort == .manual ? .due : sort)

        var out: [TaskBlockOf<T>] = []
        var index: [String: Int] = [:]
        func add(_ k: String, _ title: String, _ t: T, overdue: Bool = false, due: String? = nil, canAdd: Bool = false) {
            if let i = index[k] {
                out[i].tasks.append(t)
            } else {
                index[k] = out.count
                out.append(TaskBlockOf(key: k, title: title, overdue: overdue, dueDate: due, canAdd: canAdd, tasks: [t]))
            }
        }
        let today = clock.today
        // Teams of one label are one group, in the place of the first of them.
        let teamKeys = key == .team ? TaskTeams.labelKeys(teams) : [:]
        let teamOrder = key == .team ? TaskTeams.ordered(teams).map { teamKeys[$0.team.id] ?? "" } : []
        let pages = key == .note ? Dictionary(places().pages.map { ($0.id, $0.title) }, uniquingKeysWith: { a, _ in a }) : [:]
        for t in items {
            switch key {
            case .none, .place:
                break
            case .due:
                if let d = t.dueDate {
                    if d < today { add("!overdue", "Overdue", t, overdue: true) } else { add(d, d, t, due: d, canAdd: true) }
                } else {
                    add("~none", "No date", t, canAdd: true)
                }
            case .assignee:
                // One group per person: two people of the same name keep their own tasks.
                if let id = t.assigneeId, let name = personName(id) { add("a" + id, name, t) } else { add("~", "Unassigned", t) }
            case .priority:
                add(String(t.priority), t.priority == 4 ? "No priority" : "Priority \(t.priority)", t)
            case .team:
                if let team = teams.first(where: { $0.id == teamId(t) }), let i = teamOrder.firstIndex(of: teamKeys[team.id] ?? "") {
                    add("t" + String(format: "%05d", i), TaskTeams.label(team, in: teams), t)
                } else {
                    add("~", "No team", t)
                }
            case .note:
                if let id = t.pageId, let title = pages[id] {
                    add("p" + id, title.isEmpty ? "Untitled" : title, t)
                } else {
                    add("~", "Not on a page", t)
                }
            }
        }
        // People and pages by the name shown. People of the same name: by id, so they never swap; pages of the same title: in
        // the order of their first tasks.
        let byName = key == .assignee || key == .note
        func rank(_ k: String) -> Int { k.hasPrefix("!") ? 0 : k.hasPrefix("~") ? 2 : 1 }
        let groups = Self.stable(out) { a, b in
            let x = rank(a.key), y = rank(b.key)
            if x != y { return x < y }
            if byName {
                let names = a.title.localizedCompare(b.title)
                if names != .orderedSame { return names == .orderedAscending }
                if key == .note { return false }
            }
            return a.key < b.key
        }
        guard sort == .manual else { return groups }
        return groups.map { g in
            var g = g
            g.tasks = Self.arranged(g.tasks, order)
            return g
        }
    }

    /// My Tasks: by workspace (in the person's order), then notebook › page by name, tasks on no page last in each workspace
    /// ("Standalone"). Inside a group: due date (undated last), then priority, unless another sort is picked.
    private func placeGroups(_ list: [T], sort: TaskSort, order: [String]) -> [TaskBlockOf<T>] {
        let tree = places()
        let pages = Dictionary(tree.pages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let sectionNotebook = Dictionary(tree.sections.map { ($0.id, $0.notebookId) }, uniquingKeysWith: { a, _ in a })
        let notebookName = Dictionary(tree.notebooks.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        let wsRank = Dictionary(workspaces.enumerated().map { ($0.element.id, $0.offset) }, uniquingKeysWith: { a, _ in a })
        let wsName = Dictionary(workspaces.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        var out: [TaskBlockOf<T>] = []
        var index: [String: Int] = [:]
        // Per group key: the workspace's place, its id, then pages, "Other pages" and "Standalone".
        var ranks: [String: (Int, String, Int)] = [:]
        for t in list {
            let page = t.pageId.flatMap { pages[$0] }
            let key = t.workspaceId + ":" + (page?.id ?? (t.pageId != nil ? "~page" : "~none"))
            if let i = index[key] {
                out[i].tasks.append(t)
                continue
            }
            var title = t.pageId != nil ? "Other pages" : "Standalone"
            if let page {
                let name = page.title.isEmpty ? "Untitled" : page.title
                let notebook = sectionNotebook[page.sectionId].flatMap { notebookName[$0] } ?? ""
                title = notebook.isEmpty ? name : notebook + " \u{203A} " + name
            }
            index[key] = out.count
            ranks[key] = (wsRank[t.workspaceId] ?? 1_000_000, t.workspaceId, page != nil ? 0 : t.pageId != nil ? 1 : 2)
            out.append(TaskBlockOf(key: key, title: title, tasks: [t], workspace: wsName[t.workspaceId] ?? "Shared with you"))
        }
        let last = (Int.max, "", 0)
        let groups = Self.stable(out) { a, b in
            let x = ranks[a.key] ?? last, y = ranks[b.key] ?? last
            if x != y { return x < y }
            let names = a.title.lowercased().localizedCompare(b.title.lowercased())
            return names == .orderedSame ? a.key < b.key : names == .orderedAscending
        }
        return groups.map { g in
            var g = g
            if sort == .due {
                g.tasks = Self.stable(g.tasks) { a, b in
                    (a.dueDate ?? "9999", a.priority, a.dueTime ?? "99", a.createdAt) < (b.dueDate ?? "9999", b.priority, b.dueTime ?? "99", b.createdAt)
                }
            } else {
                g.tasks = Self.sorted(g.tasks, by: sort, order: order)
            }
            return g
        }
    }

    // MARK: Numbers

    /// A person's or a team's numbers beside its group, over all of `tasks` (not only the ones the view lists): open, overdue,
    /// and finished in the last 7 days. Unassigned and No team count the tasks with none.
    func numbers(_ block: TaskBlockOf<T>, by group: TaskGrouping, in tasks: [T]) -> (open: Int, overdue: Int, doneThisWeek: Int) {
        let nobody = block.key.hasPrefix("~")
        let counted: (T) -> Bool
        if group == .assignee {
            let who = nobody ? nil : block.tasks.first?.assigneeId
            counted = { $0.assigneeId == who }
        } else {
            let first = nobody ? nil : block.tasks.first.flatMap { teamId($0) }
            let ids = TaskTeams.scope(first.map { [$0] } ?? [], subteams: false, in: teams)
            counted = { t in teamId(t).map { ids.contains($0) } ?? nobody }
        }
        let weekAgo = clock.now.addingTimeInterval(-7 * 86400)
        var open = 0, overdue = 0, done = 0
        for t in tasks where counted(t) {
            if !isDone(t) {
                open += 1
                if let d = t.dueDate, d < clock.today { overdue += 1 }
            } else if let at = t.completedAt.flatMap({ TaskClock.instant($0) }), at > weekAgo {
                done += 1
            }
        }
        return (open, overdue, done)
    }

    /// The numbers on Today: my open tasks due today or earlier, the ones I finished today, the days in a row (ending today, or
    /// yesterday while nothing is done yet today) with one I finished, and the last 7 days, oldest first.
    func progress(_ tasks: [T]) -> (left: Int, doneToday: Int, streak: Int, week: [Int]) {
        var perDay: [String: Int] = [:]
        for t in tasks where isDone(t) {
            guard let me, completedBy(t) == me, let day = t.completedAt.flatMap({ clock.day(ofInstant: $0) }) else { continue }
            perDay[day, default: 0] += 1
        }
        var streak = 0
        var offset = perDay[clock.today] != nil ? 0 : -1
        while perDay[clock.day(plus: offset)] != nil {
            streak += 1
            offset -= 1
        }
        return (starting(.today, tasks).count, perDay[clock.today] ?? 0, streak, (0..<7).map { perDay[clock.day(plus: $0 - 6)] ?? 0 })
    }
}
