import Foundation

// What a task view is made of (docs/design/tasks-page.md): the built-in views and the choices for list or calendar, filter,
// sort and group. Plain Foundation, so the unit tests compile it with the rules (TaskViewRules.swift).

/// The built-in task views, and the view a saved one starts from (`Shell.TaskList`).
enum TaskListKind: String, CaseIterable {
    case today, my, upcoming, all, team

    var title: String {
        switch self {
        case .today: return "Today"
        case .my: return "My Tasks"
        case .upcoming: return "Upcoming"
        case .all: return "All tasks"
        case .team: return "Team"
        }
    }

    var icon: String {
        switch self {
        case .today: return "sun"
        case .my: return "inbox"
        case .upcoming: return "calendar-range"
        case .all: return "list-checks"
        case .team: return "users"
        }
    }

    /// The line under the title (the web's SUBTITLES; `across`: tasks of more than one workspace show).
    func subtitle(across: Bool) -> String {
        switch self {
        case .today: return "What to do now: overdue and due today, assigned to you."
        case .my: return across ? "Everything that\u{2019}s yours, by workspace and page, dated or not." : "Everything that\u{2019}s yours, by notebook and page, dated or not."
        case .upcoming: return "What\u{2019}s coming: your tasks due from tomorrow through the next two weeks."
        case .all: return across ? "Every task across your workspaces." : "Every task in the workspace."
        case .team: return across ? "Who\u{2019}s working on what across your workspaces." : "Who\u{2019}s working on what across the workspace."
        }
    }

    var subtitle: String { subtitle(across: false) }

    /// Today, Upcoming and My Tasks only show my tasks (a locked Me chip).
    var lockedMe: Bool { self == .today || self == .upcoming || self == .my }

    /// How the view groups as it opens: by date, by workspace and page (My Tasks), by person (Team), or not.
    var defaultGroup: TaskGrouping {
        switch self {
        case .today, .upcoming: return .due
        case .my: return .place
        case .team: return .assignee
        case .all: return .none
        }
    }
}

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
