import NotiveloCore
import Observation
import SwiftUI

// Selecting several tasks (src/pages/tasks/BulkBar.tsx, selection.ts): a long-press on a task row on touch screens (and Cmd- or
// Shift-click on the Mac), a bar at the bottom with Complete, Date, Assign, Priority, Tomorrow and Delete; on task-model
// servers also Move…, Break free, Cut and Copy, with Complete and Delete as one request each (`Core.bulkTasks`,
// `Core.trashTasks`). Field changes still go one task at a time; the toast has Undo as the web's has.

@Observable
final class BulkSelection {
    var active = false
    /// "Select tasks" (the Tasks ribbon's New group, the phone's ⋯ menu): selection mode that stays on, with a select box on
    /// every row and the bar showing even with nothing picked, until Done or Esc (the page's Select tasks, TaskModel.swift).
    var sticky = false
    var ids: Set<String> = []
    /// The row toggled last (picked or let go): Shift-click selects from here.
    @ObservationIgnored var anchor: String?
    /// The task row with the keyboard focus (the ribbon acts on it when nothing is selected).
    var focus: String?

    func toggle(_ id: String) {
        if ids.contains(id) { ids.remove(id) } else { ids.insert(id) }
        anchor = id
        if ids.isEmpty && !active { active = false }
    }

    /// Shift-click: every row from the one toggled last to `id` (on-screen order, `order`) is picked; without an anchor in
    /// the list it is a plain toggle.
    func extend(to id: String, in order: [String]) {
        guard let last = anchor, let a = order.firstIndex(of: last), let b = order.firstIndex(of: id) else {
            toggle(id)
            return
        }
        ids.formUnion(order[min(a, b)...max(a, b)])
        anchor = id
    }

    /// After an action (or a plain clear): nothing picked. "Select tasks" mode stays on; a long-press selection ends.
    func clear() {
        ids = []
        anchor = nil
        if !sticky { active = false }
    }

    /// Done, Esc, or leaving the view: no picks, and selection mode off.
    func end() {
        ids = []
        anchor = nil
        sticky = false
        active = false
    }

    /// "Select tasks": the mode starts with nothing picked.
    func startSelectMode() {
        ids = []
        anchor = nil
        sticky = true
        active = true
    }

    /// The Tasks ribbon's Select button and the phone's menu item: on, or off again.
    func toggleSelectMode() {
        if sticky { end() } else { startSelectMode() }
    }

    /// Drop the ids of tasks that are gone.
    func prune(_ session: SessionModel) {
        let live = Set(session.shownTasks.map(\.id))
        let rest = ids.filter { live.contains($0) }
        if rest != ids { ids = rest }
    }
}

extension TaskRowView {
    /// A click on a row while selecting, or with Cmd or Shift on the Mac: it joins or leaves the selection.
    /// Shift is held (a Mac, or an iPad's keyboard): a click selects a range.
    static func shiftHeld() -> Bool {
        #if os(macOS)
        return NSEvent.modifierFlags.contains(.shift)
        #else
        return false
        #endif
    }

    static func modifierSelects() -> Bool {
        #if os(macOS)
        return NSEvent.modifierFlags.contains(.command) || NSEvent.modifierFlags.contains(.shift)
        #else
        return false
        #endif
    }
}

/// The bar over the bottom of a task list while tasks are selected.
struct BulkBar: View {
    let palette: Palette
    @Environment(\.phoneLayout) private var phone
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var confirmDelete = false
    @State private var moving = false

    private var picked: [CoreTask] { session.shownTasks.filter { shell.bulk.ids.contains($0.id) } }

    /// The rows on screen that can be picked (Select all, All), in list order.
    private var selectable: [String] {
        let byId = Dictionary(session.shownTasks.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var seen: Set<String> = []
        return shell.printBlocks.flatMap { $0.tasks.map(\.id) }.filter { id in
            guard seen.insert(id).inserted, let t = byId[id] else { return false }
            return !t.locked && (session.preview || session.canEdit(task: t))
        }
    }

    var body: some View {
        let p = palette
        let list = picked
        let n = list.count
        let sticky = shell.bulk.sticky
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                if n == 0 && sticky {
                    // "Select tasks" mode with nothing picked (as the page's bar): a hint, Select all, Done.
                    Text(phone ? L10n.taskSelectTapToSelect : L10n.taskSelectClickToSelect).font(.web(13.5, 500)).foregroundStyle(p.textMuted.color)
                        .padding(.horizontal, 8)
                    barButton(p, "check-check", L10n.taskSelectSelectAll, enabled: true) { shell.bulk.ids = Set(selectable) }
                } else {
                    Text(n == 0 ? L10n.taskSelectSelectTasks : "\(n) selected").font(.web(13.5, 600)).foregroundStyle(p.text.color).padding(.horizontal, 8)
                    if n > 0, selectable.count > n {
                        barButton(p, "square-check-big", L10n.taskSelectAll, enabled: true) { shell.bulk.ids = Set(selectable) }
                    }
                    fieldActions(p, list)
                    placeActions(p, list)
                }
                doneButton(p, sticky)
            }
            .padding(.horizontal, 8)
        }
        .frame(height: 48)
        .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(p.border.color, lineWidth: 1))
        .shadowLg(p)
        .frame(maxWidth: phone ? .infinity : 640)
        .padding(.horizontal, phone ? 10 : 0).padding(.bottom, 12)
        .sheet(isPresented: $moving) {
            TaskMovePicker(palette: p, exclude: nil) { page in
                moving = false
                if let page {
                    session.moveTasks(list.map(\.id), toPage: page, shell: shell)
                    shell.bulk.clear()
                }
            }
        }
        .alert("Delete \(n) task\(n == 1 ? "" : "s")?", isPresented: $confirmDelete) {
            Button("Delete", role: .destructive) { delete(list) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Their subtasks go too. This can’t be undone.")
        }
    }

    /// Done: in "Select tasks" mode the web's primary button (ends the mode, as Esc does); else the plain one.
    @ViewBuilder
    private func doneButton(_ p: Palette, _ sticky: Bool) -> some View {
        if sticky {
            Button { shell.bulk.end() } label: {
                Text(L10n.taskSelectDone).font(.web(13, 600)).foregroundStyle(Color.white)
                    .padding(.horizontal, 12).frame(height: 30)
                    .background(p.accent.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.taskSelectDoneSelecting)
            .padding(.leading, 4)
        } else {
            barButton(p, "x", L10n.taskSelectDone, enabled: true) { shell.bulk.end() }
        }
    }

    /// Complete, Due, Assign, Priority, Tags.
    @ViewBuilder
    private func fieldActions(_ p: Palette, _ list: [CoreTask]) -> some View {
        let n = list.count
        let allDone = !list.isEmpty && list.allSatisfy { session.isDone($0) }
        barButton(p, allDone ? "rotate-ccw" : "circle-check", allDone ? "Reopen" : "Complete", enabled: n > 0) { complete(list, !allDone) }
        Menu {
            Button("Today") { reschedule(list, SessionModel.todayString, "Moved to today") }
            Button(L10n.taskBulkTomorrow) { reschedule(list, Self.day(1), "Moved to tomorrow") }
            Button("Next week") { reschedule(list, Self.day(7), "Moved to next week") }
            Button("No date") { reschedule(list, nil, "Date removed") }
        } label: { barLabel(p, "calendar-days", "Due") }
            .disabled(n == 0).opacity(n == 0 ? 0.4 : 1)
        Menu {
            Button("Me") { assign(list, session.shownUser?.id) }
            Button("Unassigned") { assign(list, nil) }
            ForEach(session.shownMembers.filter { $0.id != session.shownUser?.id && $0.role != "viewer" }, id: \.id) { m in
                Button(m.name) { assign(list, m.id) }
            }
        } label: { barLabel(p, "user", "Assign") }
            .disabled(n == 0).opacity(n == 0 ? 0.4 : 1)
        Menu {
            ForEach([UInt8(1), 2, 3, 4], id: \.self) { v in
                Button(v == 4 ? "No priority" : "Priority \(v)") { setPriority(list, v) }
            }
        } label: { barLabel(p, "flag", "Priority") }
            .disabled(n == 0).opacity(n == 0 ? 0.4 : 1)
        // Tags: a tag every picked task has is ticked; picking adds it to all, or takes it off all.
        Menu {
            ForEach(session.tags, id: \.id) { t in
                let on = !list.isEmpty && list.allSatisfy { $0.tagIds.contains(t.id) }
                Button { TaskActions.toggleTag(list, t.id, on: !on, shell, session) } label: {
                    if on { Label(t.name, systemImage: "checkmark") } else { Text(t.name) }
                }
            }
        } label: { barLabel(p, "tag", "Tags") }
            .disabled(n == 0 || session.tags.isEmpty).opacity(n == 0 || session.tags.isEmpty ? 0.4 : 1)
    }

    /// Move…, Cut, Copy (task model), Delete, and More (Tomorrow, Break free, Make subtask of…, Promote, Copy link).
    @ViewBuilder
    private func placeActions(_ p: Palette, _ list: [CoreTask]) -> some View {
        let n = list.count
        let ids = list.map(\.id)
        let model = NoteTasks.shared.supported
        if model {
            barButton(p, "folder-input", "Move…", enabled: n > 0) { moving = true }
            barButton(p, "scissors", "Cut", enabled: n > 0) {
                session.clipTasks(.cut, ids, fromPage: nil)
                shell.bulk.clear()
            }
            barButton(p, "copy", "Copy", enabled: n > 0) {
                session.clipTasks(.copy, ids, fromPage: nil)
                shell.bulk.clear()
            }
        }
        // To Trash with Undo on task-model servers (no question); older servers ask first.
        barButton(p, "trash", "Delete", enabled: n > 0, danger: true) {
            if model { delete(list) } else { confirmDelete = true }
        }
        Menu {
            Button(L10n.taskBulkTomorrow) { reschedule(list, Self.day(1), "Moved to tomorrow") }
            if model {
                Button(L10n.taskBulkBreakFree) {
                    session.detachTasks(list.filter { $0.pageId != nil }.map(\.id), shell: shell)
                    shell.bulk.clear()
                }
                .disabled(!list.contains { $0.pageId != nil })
                Button(L10n.taskBulkMakeSubtaskOf) { shell.taskPick = .parent(ids) }
                Button(L10n.taskBulkPromote) {
                    session.promoteTasks(ids, shell: shell)
                    shell.bulk.clear()
                }
                .disabled(!list.contains { $0.parentId != nil })
                Button(L10n.taskBulkCopyLink) { TaskActions.clip(.link, ids, shell, session) }
            }
        } label: { barLabel(p, "ellipsis", "More") }
            .disabled(n == 0).opacity(n == 0 ? 0.4 : 1)
    }

    private func barLabel(_ p: Palette, _ icon: String, _ title: String, danger: Bool = false) -> some View {
        HStack(spacing: 5) {
            Icon(icon, 15, danger ? p.danger.color : p.text2.color)
            Text(title).font(.web(13, 500)).foregroundStyle(danger ? p.danger.color : p.text2.color)
        }
        .padding(.horizontal, 8).frame(height: 34)
        .contentShape(Rectangle())
    }

    private func barButton(_ p: Palette, _ icon: String, _ title: String, enabled: Bool, danger: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) { barLabel(p, icon, title, danger: danger) }
            .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
            .disabled(!enabled).opacity(enabled ? 1 : 0.4)
    }

    private static func day(_ offset: Int) -> String {
        SessionModel.dayString(Calendar.current.date(byAdding: .day, value: offset, to: Date()) ?? Date())
    }

    // MARK: Actions

    private func finish(_ text: String, _ count: Int, undo: @escaping () -> Void) {
        shell.say("\(text) · \(count) task\(count == 1 ? "" : "s")", undo: undo)
        shell.bulk.clear()
    }

    private func complete(_ list: [CoreTask], _ done: Bool) {
        // One request and one Undo (that also reopens the subtasks a completed parent ticked).
        if NoteTasks.shared.supported {
            session.bulkTasks(list.map(\.id), done ? .complete : .reopen, done ? "Completed" : "Reopened", shell: shell)
            shell.bulk.clear()
            return
        }
        let was = list.map { ($0, session.isDone($0)) }
        for t in list { session.setDone(t, done) }
        finish(done ? "Completed" : "Reopened", list.count) { for (t, d) in was { session.setDone(t, d) } }
    }

    private func reschedule(_ list: [CoreTask], _ date: String?, _ text: String) {
        let was = list.map { ($0.id, $0.dueDate, $0.dueTime) }
        for t in list { session.update(t.id, TaskChanges(dueDate: date, clearDueDate: date == nil)) { shell.say($0) } }
        finish(text, list.count) {
            for (id, d, time) in was {
                session.update(id, TaskChanges(dueDate: d, clearDueDate: d == nil, dueTime: time, clearDueTime: time == nil)) { shell.say($0) }
            }
        }
    }

    private func assign(_ list: [CoreTask], _ who: String?) {
        let was = list.map { ($0.id, $0.assigneeId) }
        for t in list { session.update(t.id, TaskChanges(assigneeId: who, clearAssignee: who == nil)) { shell.say($0) } }
        finish("Reassigned", list.count) {
            for (id, a) in was { session.update(id, TaskChanges(assigneeId: a, clearAssignee: a == nil)) { shell.say($0) } }
        }
    }

    private func setPriority(_ list: [CoreTask], _ value: UInt8) {
        let was = list.map { ($0.id, $0.priority) }
        for t in list { session.update(t.id, TaskChanges(priority: value)) { shell.say($0) } }
        finish("Priority set", list.count) { for (id, v) in was { session.update(id, TaskChanges(priority: v)) { shell.say($0) } } }
    }

    private func delete(_ list: [CoreTask]) {
        let shell = self.shell
        session.deleteWithUndo(list.map { $0.id }) { text, undo in shell.say(text, undo: undo) }
        shell.bulk.clear()
    }
}

/// The tick box that replaces a row's circle while selecting.
struct SelectBox: View {
    let on: Bool
    let size: CGFloat
    let palette: Palette

    var body: some View {
        let p = palette
        ZStack {
            Circle().stroke(on ? p.accent.color : p.textMuted.color, lineWidth: 1.5)
            if on {
                Circle().fill(p.accent.color)
                Icon("check", size - 8, .white)
            }
        }
        .frame(width: size, height: size)
    }
}
