import NotiveloCore
import Observation
import SwiftUI

// How the task views are filtered, sorted and grouped (src/pages/tasks/taskViewState.ts): one state for the ribbon (iPad, Mac)
// and the in-page controls (iPhone). Kept while the app runs; another workspace starts clean. What a view lists is in
// TaskViewRules.swift; only the tasks the app already has are filtered ("Completed" is the ones finished in the last 30 days
// the list carries).

typealias TaskBlock = TaskBlockOf<CoreTask>

extension CoreTask: TaskFields {}
extension TaskTeam: TeamFields {}

extension SessionModel {
    /// The task views' rules on what the app holds now.
    var taskRules: TaskRules<CoreTask> {
        TaskRules<CoreTask>(
            me: shownUser?.id,
            isDone: { self.isDone($0) },
            createdBy: { self.details[$0.id]?.createdBy },
            // The look data has no full tasks: whoever a task is assigned to finished it.
            completedBy: { self.details[$0.id]?.completedBy ?? (self.preview ? $0.assigneeId : nil) },
            teamId: { self.details[$0.id]?.teamId },
            personName: { self.member($0)?.name },
            workspaces: workspaces.map { (id: $0.id, name: $0.name) },
            tags: allTags.map { (id: $0.id, name: $0.name) },
            teams: shownTeams.map { TeamInfo(id: $0.id, name: $0.name, parentId: $0.parentId) },
            places: {
                guard let tree = self.shownTree else { return TaskPlaces() }
                return TaskPlaces(notebooks: tree.notebooks.map { (id: $0.id, name: $0.name) },
                                  sections: tree.sections.map { (id: $0.id, notebookId: $0.notebookId, parentId: $0.parentId) },
                                  pages: tree.pages.map { (id: $0.id, sectionId: $0.sectionId, title: $0.title) })
            },
            lingers: { self.lingering.contains($0.id) })
    }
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
    var chipsChanged: Bool { TaskScopeRules.scopeChanged(saved: savedWorkspaces, chips: workspaces, scopeGone: scopeGone) }

    /// Every Reset asks this (`Shell.canResetTasks`): the title's, the ribbon's and the phone menu's.
    func canReset(savedViewOpen: Bool) -> Bool {
        TaskScopeRules.canReset(savedViewOpen: savedViewOpen, setupChanged: dirty, presentationChanged: presentationChanged,
                                scopeChanged: chipsChanged)
    }

    /// Anything differs from how the view opened (filters, search, group, sort, Completed).
    var dirty: Bool { !ViewQuery(self).sameSetup(opened) }
    /// Filters or search narrow the view beyond how it opened (not only a different layout).
    var narrowed: Bool { !ViewQuery(self).sameFilters(opened) }

    // MARK: Filtering

    /// `all` with the conditions applied (not Status: the caller picks open or done tasks first); `opened`: the conditions the
    /// view opened with (the "of m" of "9 of 21"). The workspace chips count either way.
    func filter(_ all: [CoreTask], session: SessionModel, includeSearch: Bool = true, opened useOpened: Bool = false) -> [CoreTask] {
        var q = useOpened ? opened : ViewQuery(self)
        q.base = base
        return session.taskRules.filter(all, q, workspaces: workspaces, includeSearch: includeSearch)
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
