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

/// The bar over the bottom of a task list while tasks are selected. A note's task lines get the same bar (`notePage`, from
/// `NoteBulkBar`): the same actions in the same order as the Tasks tab (Devon: the note's bar lacked Due, Assign, Priority…).
struct BulkBar: View {
    let palette: Palette
    /// The note whose picked task lines this bar acts on (NoteTasks); nil: the Tasks pane's selection (shell.bulk).
    var notePage: String? = nil
    @Environment(\.phoneLayout) private var phone
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var confirmDelete = false
    @State private var moving = false
    /// A note's "Make subtask of…" picker (the Tasks pane's opens through `shell.taskPick`).
    @State private var parentPick: [String]?

    private var pickedIds: Set<String> { notePage.map { Set(NoteTasks.shared.picks(on: $0)) } ?? shell.bulk.ids }
    private var picked: [CoreTask] { session.shownTasks.filter { pickedIds.contains($0.id) } }

    /// "Select tasks" mode (the bar shows with nothing picked).
    private var sticky: Bool { notePage.map { NoteTasks.shared.sticky && NoteTasks.shared.pickPage == $0 } ?? shell.bulk.sticky }

    private func selectAll() {
        if let notePage { NoteTasks.shared.selectAll(selectable, page: notePage) } else { shell.bulk.ids = Set(selectable) }
    }

    /// After an action: the picks are let go (TaskActions clears the Tasks pane's; a note's lines go here), the mode stays.
    private func after() {
        if notePage != nil { NoteTasks.shared.afterAction() } else { shell.bulk.clear() }
    }

    /// Done / Esc: no picks, selection mode off.
    private func end() {
        if notePage != nil { NoteTasks.shared.clearPicks() } else { shell.bulk.end() }
    }

    /// The rows on screen that can be picked (Select all, All), in list order; in a note, its task lines.
    private var selectable: [String] {
        if notePage != nil { return TaskLineHub.pageTaskIds?() ?? [] }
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
                    after()
                }
            }
        }
        .sheet(isPresented: Binding(get: { parentPick != nil }, set: { if !$0 { parentPick = nil } })) {
            let ids = parentPick ?? []
            TaskParentPicker(palette: p, ids: ids) { parent in
                parentPick = nil
                if let parent {
                    TaskActions.makeSubtasks(ids, of: parent, shell, session)
                    after()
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
        let sticky = self.sticky
        let icons = lv >= 1
        let fold = folded(lv)
        return HStack(spacing: 4) {
            if n == 0 && sticky {
                // "Select tasks" mode with nothing picked (as the page's bar): a hint, Select all, Done.
                if !icons { SelectBarParts.hint(p, phone: phone) }
                barButton(p, "check-check", L10n.taskSelectSelectAll, enabled: true, icons: icons) { selectAll() }
            } else {
                SelectBarParts.count(p, n == 0 ? L10n.taskSelectSelectTasks : "\(n) selected")
                if n > 0, selectable.count > n, !fold.contains("all") {
                    barButton(p, "square-check-big", L10n.taskSelectAll, enabled: true, icons: icons) { selectAll() }
                }
                fieldActions(p, list, icons: icons, fold: fold)
                placeActions(p, list, icons: icons, fold: fold)
            }
            doneButton(p, sticky, icons: icons)
        }
    }

    /// Done: in "Select tasks" mode the web's primary button (ends the mode, as Esc does); else the plain one.
    private func doneButton(_ p: Palette, _ sticky: Bool, icons: Bool) -> some View {
        SelectBarParts.done(p, sticky: sticky, icons: icons) { end() }
    }

    // The menus' items, shared by the bar's own menus and the "…" menu's submenus.
    @ViewBuilder private func dueItems(_ list: [CoreTask]) -> some View {
        Button("Today") { reschedule(list, SessionModel.todayString, "Moved to today") }
        Button(L10n.taskBulkTomorrow) { reschedule(list, Self.day(1), "Moved to tomorrow") }
        Button("Next week") { reschedule(list, SessionModel.nextMondayString, "Moved to next week") }
        Button("No date") { reschedule(list, nil, "Date removed") }
    }
    /// Me, Unassigned, then everyone in a workspace of the tasks; someone not in all of them is disabled ("Not in …").
    @ViewBuilder private func assignItems(_ list: [CoreTask]) -> some View {
        Button("Me") { assign(list, session.shownUser?.id) }
        Button("Unassigned") { assign(list, nil) }
        ForEach(session.assignCandidates(list).filter { $0.member.id != session.shownUser?.id }) { c in
            Button { assign(list, c.member.id) } label: {
                if let ws = c.missing { Text(c.member.name + " \u{2014} " + L10n.tasksBulkNotMember(workspace: ws)) } else { Text(c.member.name) }
            }
            .disabled(c.missing != nil)
        }
    }
    @ViewBuilder private func priorityItems(_ list: [CoreTask]) -> some View {
        ForEach([UInt8(1), 2, 3, 4], id: \.self) { v in
            Button(v == 4 ? "No priority" : "Priority \(v)") { setPriority(list, v) }
        }
    }
    /// Tags by name (existing tags only, each task's own workspace's): one every picked task has is ticked; picking adds it
    /// to all, or takes it off all.
    @ViewBuilder private func tagItems(_ list: [CoreTask]) -> some View {
        ForEach(session.bulkTagNames(list), id: \.id) { t in
            let on = session.allHaveTag(list, named: t.name)
            Button { TaskActions.toggleTag(list, t.name, on: !on, shell, session) } label: {
                if on { Label(t.name, systemImage: "checkmark") } else { Text(t.name) }
            }
        }
    }
    /// Team by name (each task's own workspace's team of that name; workspaces without one are counted), or no team.
    @ViewBuilder private func teamItems(_ list: [CoreTask]) -> some View {
        Button(L10n.quickAddNoTeam) { TaskActions.team(list, nil, shell, session); after() }
        ForEach(session.bulkTeamNames(list), id: \.id) { t in
            Button(t.name) { TaskActions.team(list, t.name, shell, session); after() }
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
                .disabled(n == 0 || session.bulkTagNames(list).isEmpty).opacity(n == 0 || session.bulkTagNames(list).isEmpty ? 0.4 : 1)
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
                    session.clipTasks(.cut, ids, fromPage: notePage)
                    after()
                }
            }
            if !fold.contains("copy") {
                barButton(p, "copy", "Copy", enabled: n > 0, icons: icons) {
                    session.clipTasks(.copy, ids, fromPage: notePage)
                    after()
                }
            }
        }
        // To Trash with Undo on task-model servers (no question); older servers ask first.
        barButton(p, "trash", "Delete", enabled: n > 0, danger: true, icons: icons) {
            if model { delete(list) } else { confirmDelete = true }
        }
        Menu {
            if fold.contains("all"), n > 0, selectable.count > n {
                Button(L10n.taskSelectAll) { selectAll() }
            }
            if fold.contains("complete") {
                Button(allDone(list) ? "Reopen" : "Complete") { complete(list, !allDone(list)) }
            }
            if fold.contains("due") { Menu(Self.name("Due")) { dueItems(list) } }
            if fold.contains("assign") { Menu(Self.name("Assign")) { assignItems(list) } }
            if fold.contains("priority") { Menu(Self.name("Priority")) { priorityItems(list) } }
            if fold.contains("tags"), !session.bulkTagNames(list).isEmpty { Menu(Self.name("Tags")) { tagItems(list) } }
            if !session.bulkTeamNames(list).isEmpty { Menu(L10n.quickAddTeam) { teamItems(list) } }
            if model {
                if fold.contains("move") { Button(Self.name("Move…")) { moving = true } }
                if fold.contains("cut") {
                    Button(Self.name("Cut")) { session.clipTasks(.cut, ids, fromPage: notePage); after() }
                }
                if fold.contains("copy") {
                    Button(Self.name("Copy")) { session.clipTasks(.copy, ids, fromPage: notePage); after() }
                }
            }
            if !fold.isEmpty { Divider() }
            Button(L10n.taskBulkTomorrow) { reschedule(list, Self.day(1), "Moved to tomorrow") }
            if model {
                Button(L10n.taskBulkBreakFree) {
                    session.detachTasks(list.filter { $0.pageId != nil }.map(\.id), shell: shell)
                    after()
                }
                .disabled(!list.contains { $0.pageId != nil })
                Button(L10n.taskBulkMakeSubtaskOf) {
                    if notePage != nil { parentPick = ids } else { shell.taskPick = .parent(ids) }
                }
                Button(L10n.taskBulkPromote) {
                    session.promoteTasks(ids, shell: shell)
                    after()
                }
                .disabled(!list.contains { $0.parentId != nil })
                Button(L10n.taskBulkCopyLink) { TaskActions.clip(.link, ids, shell, session); if notePage != nil { after() } }
                // The web's "Move to workspace": the workspaces the tasks may go to (more than one to change tasks in).
                let spaces = TaskScopeRules.moveWorkspaces(session.workspaces.map { (id: $0.id, name: $0.name, role: $0.role) })
                if !spaces.isEmpty {
                    SwiftUI.Section(L10n.taskBulkMoveToWorkspace) {
                        ForEach(spaces, id: \.id) { w in
                            Button(w.name) {
                                session.moveTasks(ids, toWorkspace: w.id, shell: shell)
                                after()
                            }
                        }
                    }
                }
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

    // Each change goes through `TaskActions` (one request across workspaces, one Undo, the skipped tasks counted).
    private func complete(_ list: [CoreTask], _ done: Bool) {
        let targets = list.filter { session.isDone($0) != done }
        TaskActions.complete(targets.isEmpty ? list : targets, shell, session)
        if notePage != nil { after() }
    }

    private func reschedule(_ list: [CoreTask], _ date: String?, _ text: String) {
        TaskActions.due(list, date, text, shell, session)
        if notePage != nil { after() }
    }

    private func assign(_ list: [CoreTask], _ who: String?) {
        TaskActions.assign(list, who, shell, session)
        if notePage != nil { after() }
    }

    private func setPriority(_ list: [CoreTask], _ value: UInt8) {
        TaskActions.priority(list, value, shell, session)
        if notePage != nil { after() }
    }

    private func delete(_ list: [CoreTask]) {
        TaskActions.delete(list.map(\.id), shell, session)
        if notePage != nil { after() }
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
            .modifier(ReportsSelectBar())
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
