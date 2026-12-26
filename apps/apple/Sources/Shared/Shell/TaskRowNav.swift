import NotiveloCore
import SwiftUI

// Keys on a focused task row that need more than the row: J/K and the arrows move focus to the next or previous row of the
// list, D and A open the row's own due-date and assignee pickers, Cmd-A selects every row, Escape clears the selection (the web's
// `tasks.list.*` commands, src/pages/tasks/commands.tsx). Rows in a grouped list (`TaskBlocksView`) take part; the others
// (completed, the Team view, a page's tasks) have no neighbours to move to.

/// The ordered ids of a grouped list and the focus binding its rows share.
struct TaskRowNav {
    let ids: [String]
    let focus: FocusState<String?>.Binding
    /// Option+↑/↓: moves the row one place in its group (manual order); nil where the list has no manual order.
    var shift: ((String, Int) -> Void)? = nil
    /// The rows of the group a row is in (Shift+G selects them).
    var groupOf: ((String) -> [String])? = nil
    /// A task went under this parent (Tab): its subtasks unfold, so the task stays in sight.
    var unfold: ((String) -> Void)? = nil

    /// Focus the row `step` places from `id`, staying inside the list (nothing when `id` isn't in it).
    func move(from id: String, by step: Int) {
        guard let i = ids.firstIndex(of: id) else { return }
        focus.wrappedValue = ids[min(ids.count - 1, max(0, i + step))]
    }
}

private struct TaskRowNavKey: EnvironmentKey {
    static let defaultValue: TaskRowNav? = nil
}

extension EnvironmentValues {
    var taskRowNav: TaskRowNav? {
        get { self[TaskRowNavKey.self] }
        set { self[TaskRowNavKey.self] = newValue }
    }
}

/// Ties a row to the list's focus binding, so the list can move focus to it.
struct TaskRowFocus: ViewModifier {
    let id: String
    let nav: TaskRowNav?

    @ViewBuilder
    func body(content: Content) -> some View {
        if let nav { content.focused(nav.focus, equals: id) } else { content }
    }
}
