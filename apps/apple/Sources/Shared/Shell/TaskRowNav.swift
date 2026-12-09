import NotiveloCore
import SwiftUI

// Keys on a focused task row that need more than the row: J/K and the arrows move focus to the next or previous row of the
// list, D and A open the due-date and assignee choices, Cmd-A selects every row, Escape clears the selection (the web's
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

/// The due-date and assignee choices D and A open on a row.
struct TaskRowPickers: ViewModifier {
    let task: CoreTask
    @Binding var date: Bool
    @Binding var assign: Bool
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell

    private func day(_ offset: Int) -> String {
        SessionModel.dayString(Calendar.current.date(byAdding: .day, value: offset, to: Date()) ?? Date())
    }

    private func reschedule(_ to: String?, _ text: String) {
        let was = (date: task.dueDate, time: task.dueTime)
        session.update(task.id, TaskChanges(dueDate: to, clearDueDate: to == nil)) { shell.say($0) }
        shell.say(text) {
            session.update(task.id, TaskChanges(dueDate: was.date, clearDueDate: was.date == nil, dueTime: was.time, clearDueTime: was.time == nil)) { shell.say($0) }
        }
    }

    private func assignTo(_ who: String?) {
        let was = task.assigneeId
        session.update(task.id, TaskChanges(assigneeId: who, clearAssignee: who == nil)) { shell.say($0) }
        shell.say(who == nil ? "Unassigned" : "Assigned") {
            session.update(task.id, TaskChanges(assigneeId: was, clearAssignee: was == nil)) { shell.say($0) }
        }
    }

    func body(content: Content) -> some View {
        content
            .confirmationDialog("Due date", isPresented: $date) {
                Button("Today") { reschedule(SessionModel.todayString, "Moved to today") }
                Button("Tomorrow") { reschedule(day(1), "Moved to tomorrow") }
                Button("Next week") { reschedule(day(7), "Moved to next week") }
                Button("No date") { reschedule(nil, "Date removed") }
                Button("Cancel", role: .cancel) {}
            }
            .confirmationDialog("Assign to", isPresented: $assign) {
                Button("Me") { assignTo(session.shownUser?.id) }
                Button("Unassigned") { assignTo(nil) }
                ForEach(session.shownMembers.filter { $0.id != session.shownUser?.id && $0.role != "viewer" }, id: \.id) { m in
                    Button(m.name) { assignTo(m.id) }
                }
                Button("Cancel", role: .cancel) {}
            }
    }
}
