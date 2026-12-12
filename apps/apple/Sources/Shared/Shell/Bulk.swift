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

    /// Fit levels, widest first (ViewThatFits takes the first that fits the pane): 0 labels, 1 icons only, then
    /// lower-priority actions fold into the "…" menu. The count, Delete and Done never fold.
    private static let levels = [0, 1, 2, 3, 4]
    /// Actions folded into the overflow menu at a level.
    private func folded(_ lv: Int) -> Set<String> {
        switch lv {
        case ..<2: return []
        case 2: return ["tags", "copy", "cut"]
        case 3: return ["tags", "copy", "cut", "move", "priority", "assign"]
        default: return ["tags", "copy", "cut", "move", "priority", "assign", "due", "all", "complete"]
        }
    }

    var body: some View {
        let p = palette
        let list = picked
        let n = list.count
        ViewThatFits(in: .horizontal) {
            ForEach(Self.levels, id: \.self) { lv in
                barRow(p, list, lv).fixedSize(horizontal: true, vertical: false)
            }
        }
        .selectBarChrome(p, phone: phone)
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

    /// One width variant of the bar's contents.
    private func barRow(_ p: Palette, _ list: [CoreTask], _ lv: Int) -> some View {
        let n = list.count
        let sticky = shell.bulk.sticky
        let icons = lv >= 1
        let fold = folded(lv)
        return HStack(spacing: 4) {
            if n == 0 && sticky {
                // "Select tasks" mode with nothing picked (as the page's bar): a hint, Select all, Done.
                if !icons { SelectBarParts.hint(p, phone: phone) }
                barButton(p, "check-check", L10n.taskSelectSelectAll, enabled: true, icons: icons) { shell.bulk.ids = Set(selectable) }
            } else {
                SelectBarParts.count(p, n == 0 ? L10n.taskSelectSelectTasks : "\(n) selected")
                if n > 0, selectable.count > n, !fold.contains("all") {
                    barButton(p, "square-check-big", L10n.taskSelectAll, enabled: true, icons: icons) { shell.bulk.ids = Set(selectable) }
                }
                fieldActions(p, list, icons: icons, fold: fold)
                placeActions(p, list, icons: icons, fold: fold)
            }
            doneButton(p, sticky, icons: icons)
        }
    }

    /// Done: in "Select tasks" mode the web's primary button (ends the mode, as Esc does); else the plain one.
    private func doneButton(_ p: Palette, _ sticky: Bool, icons: Bool) -> some View {
        SelectBarParts.done(p, sticky: sticky, icons: icons) { shell.bulk.end() }
    }

    // The menus' items, shared by the bar's own menus and the "…" menu's submenus.
    @ViewBuilder private func dueItems(_ list: [CoreTask]) -> some View {
        Button("Today") { reschedule(list, SessionModel.todayString, "Moved to today") }
        Button(L10n.taskBulkTomorrow) { reschedule(list, Self.day(1), "Moved to tomorrow") }
        Button("Next week") { reschedule(list, SessionModel.nextMondayString, "Moved to next week") }
        Button("No date") { reschedule(list, nil, "Date removed") }
    }
    @ViewBuilder private func assignItems(_ list: [CoreTask]) -> some View {
        Button("Me") { assign(list, session.shownUser?.id) }
        Button("Unassigned") { assign(list, nil) }
        ForEach(session.shownMembers.filter { $0.id != session.shownUser?.id && $0.role != "viewer" }, id: \.id) { m in
            Button(m.name) { assign(list, m.id) }
        }
    }
    @ViewBuilder private func priorityItems(_ list: [CoreTask]) -> some View {
        ForEach([UInt8(1), 2, 3, 4], id: \.self) { v in
            Button(v == 4 ? "No priority" : "Priority \(v)") { setPriority(list, v) }
        }
    }
    /// Tags: a tag every picked task has is ticked; picking adds it to all, or takes it off all.
    @ViewBuilder private func tagItems(_ list: [CoreTask]) -> some View {
        ForEach(session.tags, id: \.id) { t in
            let on = !list.isEmpty && list.allSatisfy { $0.tagIds.contains(t.id) }
            Button { TaskActions.toggleTag(list, t.id, on: !on, shell, session) } label: {
                if on { Label(t.name, systemImage: "checkmark") } else { Text(t.name) }
            }
        }
    }

    /// Complete, Due, Assign, Priority, Tags (the ones in `fold` live in the "…" menu instead).
    @ViewBuilder
    private func fieldActions(_ p: Palette, _ list: [CoreTask], icons: Bool, fold: Set<String>) -> some View {
        let n = list.count
        if !fold.contains("complete") {
            barButton(p, allDone(list) ? "rotate-ccw" : "circle-check", allDone(list) ? "Reopen" : "Complete", enabled: n > 0, icons: icons) { complete(list, !allDone(list)) }
        }
        if !fold.contains("due") {
            Menu { dueItems(list) } label: { barLabel(p, "calendar-days", "Due", icons: icons) }
                .plainMenu().fixedSize()
                .help(Self.name("Due"))
                .disabled(n == 0).opacity(n == 0 ? 0.4 : 1)
        }
        if !fold.contains("assign") {
            Menu { assignItems(list) } label: { barLabel(p, "user", "Assign", icons: icons) }
                .plainMenu().fixedSize()
                .help(Self.name("Assign"))
                .disabled(n == 0).opacity(n == 0 ? 0.4 : 1)
        }
        if !fold.contains("priority") {
            Menu { priorityItems(list) } label: { barLabel(p, "flag", "Priority", icons: icons) }
                .plainMenu().fixedSize()
                .help(Self.name("Priority"))
                .disabled(n == 0).opacity(n == 0 ? 0.4 : 1)
        }
        if !fold.contains("tags") {
            Menu { tagItems(list) } label: { barLabel(p, "tag", "Tags", icons: icons) }
                .plainMenu().fixedSize()
                .help(Self.name("Tags"))
                .disabled(n == 0 || session.tags.isEmpty).opacity(n == 0 || session.tags.isEmpty ? 0.4 : 1)
        }
    }

    /// A folded action's menu label (a function so the strings read as data, as the bar's own button titles do).
    private static func name(_ s: String) -> String { s }

    private func allDone(_ list: [CoreTask]) -> Bool { !list.isEmpty && list.allSatisfy { session.isDone($0) } }

    /// Move…, Cut, Copy (task model), Delete, and "…" (the folded actions, then Tomorrow, Break free, Make subtask of…, Promote, Copy link).
    @ViewBuilder
    private func placeActions(_ p: Palette, _ list: [CoreTask], icons: Bool, fold: Set<String>) -> some View {
        let n = list.count
        let ids = list.map(\.id)
        let model = NoteTasks.shared.supported
        if model {
            if !fold.contains("move") {
                barButton(p, "folder-input", "Move…", enabled: n > 0, icons: icons) { moving = true }
            }
            if !fold.contains("cut") {
                barButton(p, "scissors", "Cut", enabled: n > 0, icons: icons) {
                    session.clipTasks(.cut, ids, fromPage: nil)
                    shell.bulk.clear()
                }
            }
            if !fold.contains("copy") {
                barButton(p, "copy", "Copy", enabled: n > 0, icons: icons) {
                    session.clipTasks(.copy, ids, fromPage: nil)
                    shell.bulk.clear()
                }
            }
        }
        // To Trash with Undo on task-model servers (no question); older servers ask first.
        barButton(p, "trash", "Delete", enabled: n > 0, danger: true, icons: icons) {
            if model { delete(list) } else { confirmDelete = true }
        }
        Menu {
            if fold.contains("all"), n > 0, selectable.count > n {
                Button(L10n.taskSelectAll) { shell.bulk.ids = Set(selectable) }
            }
            if fold.contains("complete") {
                Button(allDone(list) ? "Reopen" : "Complete") { complete(list, !allDone(list)) }
            }
            if fold.contains("due") { Menu(Self.name("Due")) { dueItems(list) } }
            if fold.contains("assign") { Menu(Self.name("Assign")) { assignItems(list) } }
            if fold.contains("priority") { Menu(Self.name("Priority")) { priorityItems(list) } }
            if fold.contains("tags"), !session.tags.isEmpty { Menu(Self.name("Tags")) { tagItems(list) } }
            if model {
                if fold.contains("move") { Button(Self.name("Move…")) { moving = true } }
                if fold.contains("cut") {
                    Button(Self.name("Cut")) { session.clipTasks(.cut, ids, fromPage: nil); shell.bulk.clear() }
                }
                if fold.contains("copy") {
                    Button(Self.name("Copy")) { session.clipTasks(.copy, ids, fromPage: nil); shell.bulk.clear() }
                }
            }
            if !fold.isEmpty { Divider() }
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
        } label: { barLabel(p, "ellipsis", "More", icons: true) }
            .plainMenu().fixedSize()
            .help(Self.name("More"))
            .disabled(n == 0).opacity(n == 0 ? 0.4 : 1)
    }

    private func barLabel(_ p: Palette, _ icon: String, _ title: String, danger: Bool = false, icons: Bool = false) -> some View {
        SelectBarParts.label(p, icon, title, danger: danger, icons: icons)
    }

    private func barButton(_ p: Palette, _ icon: String, _ title: String, enabled: Bool, danger: Bool = false, icons: Bool = false, action: @escaping () -> Void) -> some View {
        SelectBarParts.button(p, icon, title, enabled: enabled, danger: danger, icons: icons, action: action)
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

/// The pieces both select bars are made of (the Tasks pane's `BulkBar` and a note's `NoteBulkBar`, TaskModel.swift), so the
/// two look the same (Mac 1.99.615): the floating rounded bar, the count or hint, the buttons, and Done.
enum SelectBarParts {
    /// "Click tasks to select them" (Tap… on a phone), while nothing is picked.
    static func hint(_ p: Palette, phone: Bool) -> some View {
        Text(phone ? L10n.taskSelectTapToSelect : L10n.taskSelectClickToSelect).font(.web(13.5, 500)).foregroundStyle(p.textMuted.color)
            .lineLimit(1).padding(.horizontal, 8)
    }

    /// "3 selected".
    static func count(_ p: Palette, _ text: String) -> some View {
        Text(text).font(.web(13.5, 600)).foregroundStyle(p.text.color).lineLimit(1).padding(.horizontal, 8)
    }

    /// A bar button's face: icon and label, or the icon alone (with a tooltip and VoiceOver label) when `icons`.
    static func label(_ p: Palette, _ icon: String, _ title: String, danger: Bool = false, icons: Bool = false) -> some View {
        HStack(spacing: 5) {
            Icon(icon, 15, danger ? p.danger.color : p.text2.color)
            if !icons {
                Text(title).font(.web(13, 500)).foregroundStyle(danger ? p.danger.color : p.text2.color).lineLimit(1)
            }
        }
        .padding(.horizontal, icons ? 9 : 8).frame(minWidth: icons ? 34 : 0).frame(height: 34)
        .contentShape(Rectangle())
        .accessibilityLabel(title)
    }

    static func button(_ p: Palette, _ icon: String, _ title: String, enabled: Bool = true, danger: Bool = false, icons: Bool = false,
                       action: @escaping () -> Void) -> some View {
        Button(action: action) { label(p, icon, title, danger: danger, icons: icons) }
            .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
            .help(title)
            .disabled(!enabled).opacity(enabled ? 1 : 0.4)
    }

    /// Done: in "Select tasks" mode the web's primary button (ends the mode, as Esc does); else the plain one.
    @ViewBuilder
    static func done(_ p: Palette, sticky: Bool, icons: Bool, action: @escaping () -> Void) -> some View {
        if sticky {
            Button(action: action) {
                Text(L10n.taskSelectDone).font(.web(13, 600)).foregroundStyle(Color.white)
                    .padding(.horizontal, 12).frame(height: 30)
                    .background(p.accent.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L10n.taskSelectDoneSelecting)
            .help(L10n.taskSelectEndTitle)
            .padding(.leading, 4)
        } else {
            button(p, "x", L10n.taskSelectDone, icons: icons, action: action)
        }
    }
}

extension View {
    /// The select bar's body: 48 pt high, elevated, rounded 14, a hairline border and the large shadow, hugging its buttons
    /// (full width on a phone), 12 pt off the bottom and the sides.
    func selectBarChrome(_ p: Palette, phone: Bool) -> some View {
        self
            .padding(.horizontal, 8)
            .frame(height: 48)
            .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(p.border.color, lineWidth: 1))
            .shadowLg(p)
            .frame(maxWidth: phone ? .infinity : nil)
            .padding(.horizontal, 12).padding(.bottom, 12)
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
