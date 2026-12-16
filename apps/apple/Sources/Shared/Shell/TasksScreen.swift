import NotiveloCore
import SwiftUI

/// Dates as the web app words them (LOOK.md 6): "Today", "Tomorrow", "Yesterday", weekday names
/// within 6 days, else "30 Nov" (with the year when it isn't this year).
enum Due {
    static let parse: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func date(_ s: String?) -> Date? { s.flatMap { parse.date(from: $0) } }

    /// Days from today (negative: past).
    static func days(_ s: String?) -> Int? {
        guard let d = date(s) else { return nil }
        let cal = Calendar.current
        return cal.dateComponents([.day], from: cal.startOfDay(for: Date()), to: cal.startOfDay(for: d)).day
    }

    static func format(_ d: Date, _ pattern: String) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_GB")
        f.dateFormat = pattern
        return f.string(from: d)
    }

    static func words(_ s: String?, time: String? = nil) -> String? {
        guard let d = date(s), let n = days(s) else { return nil }
        var w: String
        switch n {
        case 0: w = "Today"
        case 1: w = "Tomorrow"
        case -1: w = "Yesterday"
        case 2...6: w = format(d, "EEEE")
        default:
            w = Calendar.current.component(.year, from: d) == Calendar.current.component(.year, from: Date())
                ? format(d, "d MMM") : format(d, "d MMM yyyy")
        }
        if let time { w += " " + clock(time) }
        return w
    }

    /// "15:00" in this device's time format ("3:00 PM" or "15:00"), as the web's `formatTime` (Intl, hour numeric, 2-digit
    /// minutes). Anything that isn't HH:mm comes back as it is.
    static func clock(_ hhmm: String) -> String {
        let parts = hhmm.split(separator: ":").compactMap { Int($0) }
        guard parts.count >= 2, let d = Calendar.current.date(bySettingHour: parts[0], minute: parts[1], second: 0, of: Date()) else { return hhmm }
        let f = DateFormatter()
        f.locale = Locale.current
        f.setLocalizedDateFormatFromTemplate("jmm")
        return f.string(from: d)
    }

    /// The tone of a due date: overdue danger, today success, ≤ 6 days warn, later text-2.
    static func tone(_ s: String?, _ p: Palette) -> PlatformColor {
        guard let n = days(s) else { return p.text2 }
        if n < 0 { return p.danger }
        if n == 0 { return p.success }
        if n <= 6 { return p.warn }
        return p.text2
    }

    static func instant(_ iso: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.date(from: iso) ?? ISO8601DateFormatter().date(from: iso)
    }

    /// "3m ago", "2h ago", "4d ago", then a short date.
    static func ago(_ iso: String) -> String {
        guard let d = instant(iso) else { return "" }
        let s = Date().timeIntervalSince(d)
        if s < 60 { return "just now" }
        if s < 3600 { return "\(Int(s / 60))m ago" }
        if s < 86400 { return "\(Int(s / 3600))h ago" }
        if s < 7 * 86400 { return "\(Int(s / 86400))d ago" }
        return format(d, "d MMM")
    }
}

/// The task lists' starting sets and counts (the web's `inBase` and `baseCount`): Today is mine due today or earlier,
/// Upcoming mine due tomorrow through 14 days ahead, My Tasks all of mine, All tasks and Team everything.
struct TaskBuckets {
    let tasks: [CoreTask]
    let session: SessionModel

    private var me: String? { session.shownUser?.id }
    private var open: [CoreTask] { tasks.filter { !session.isDone($0) && !$0.locked } }
    private var mine: [CoreTask] { open.filter { session.isMine($0) } }

    var overdue: Int { mine.filter { (Due.days($0.dueDate) ?? 0) < 0 && $0.dueDate != nil }.count }

    /// Subtasks without a date sit under their parent, not in a row of their own (the web's `ownRows`).
    static func ownRows(_ list: [CoreTask]) -> [CoreTask] {
        let shown = Set(list.map(\.id))
        return list.filter { t in t.parentId == nil || t.dueDate != nil || !shown.contains(t.parentId!) }
    }

    func list(_ l: Shell.TaskList, everyone: Bool = false) -> [CoreTask] {
        let today = SessionModel.todayString
        switch l {
        case .today: return mine.filter { ($0.dueDate ?? "9999") <= today }
        case .my: return mine
        case .upcoming:
            let last = TaskViewModel.upcomingDays.last ?? today
            return mine.filter { guard let d = $0.dueDate else { return false }; return d > today && d <= last }
        case .all, .team: return open
        }
    }

    /// What the view lists as it opens (each task once).
    func count(_ l: Shell.TaskList) -> Int {
        switch l {
        case .all, .team: return 0
        default: return Self.ownRows(list(l)).count
        }
    }

    /// My completions per day (the web's `productivity`: completed by me, by local day), keyed yyyy-MM-dd.
    private var perDay: [String: Int] {
        var out: [String: Int] = [:]
        for t in tasks {
            guard session.isDone(t), let at = t.completedAt, let d = Due.instant(at) else { continue }
            if let by = session.details[t.id]?.completedBy { if by != me { continue } } else if t.assigneeId != me { continue }
            out[SessionModel.dayString(d), default: 0] += 1
        }
        return out
    }

    var doneToday: Int { perDay[SessionModel.todayString] ?? 0 }

    /// Days in a row (ending today, or yesterday while nothing is done yet today) with a completion; and the last seven days, oldest first.
    var progress: (streak: Int, week: [Int]) {
        let days = perDay
        func day(_ offset: Int) -> String { SessionModel.dayString(Calendar.current.date(byAdding: .day, value: offset, to: Date()) ?? Date()) }
        var streak = 0
        var offset = days[day(0)] != nil ? 0 : -1
        while days[day(offset)] != nil, streak < 400 { streak += 1; offset -= 1 }
        return (streak, (0..<7).map { days[day($0 - 6)] ?? 0 })
    }
}

/// Today / Upcoming / My Tasks / All tasks / Team (LOOK.md 4.10; tasks-page.md §3–4): the header, the filter bar, the
/// groups, the Completed section and the empty states, from `shell.tv`.
struct TasksScreen: View {
    let list: Shell.TaskList
    @Environment(\.phoneLayout) private var phone
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    @State private var searchOpen = false
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let tv = shell.tv
        let model = TaskViewModel(base: list, tv: tv, session: session)
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    TaskViewHeader(list: list, model: model, palette: p, searchOpen: $searchOpen)
                    TaskFilterStrip(model: model, palette: p, searchOpen: $searchOpen).padding(.top, phone ? 14 : 16)
                    content(model, p, proxy)
                }
                .padding(.top, phone ? 20 : 36).padding(.horizontal, phone ? 16 : 40).padding(.bottom, phone ? 96 : 120)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .refreshable { await session.refresh() }
        .noEdgeEffect()
        .overlay(alignment: .bottom) { if shell.bulk.active && shell.tv.presentation == .list { BulkBar(palette: p) } }
        .onChange(of: shell.tv.presentation) { _, show in if show == .calendar { shell.bulk.end() } }
        .onChange(of: session.tasks.count) { shell.bulk.prune(session) }
        .sheet(isPresented: Binding(get: { shell.taskPick != nil }, set: { if !$0 { shell.taskPick = nil } })) { pickSheet(p) }
        .onAppear {
            session.refreshTasks()
            if !session.teams.isEmpty { session.loadAllDetails() }
            // Launched into the view open last time (`NavMemory.swift`): its filters, search, group and sort come back.
            if shell.launchTasks {
                shell.launchTasks = false
                if TaskViewMemory.restore(into: shell, session) == list { return }
            }
            // Launched straight into a list (no route change): open it clean.
            if tv.base != list && shell.views.openedId == nil { shell.openTaskView(list, session) }
        }
        .onChange(of: list) { _, l in
            if tv.base != l && shell.views.openedId == nil { shell.openTaskView(l, session) }
        }
        // The view on screen is remembered on this device (switching back, and the next launch, reopen it).
        .onChange(of: TaskViewMemory.snapshot(shell, session)) { _, snap in TaskViewMemory.save(snap, user: session.shownUser?.id) }
    }

    @ViewBuilder
    private func content(_ model: TaskViewModel, _ p: Palette, _ proxy: ScrollViewProxy) -> some View {
        let tv = shell.tv
        if tv.presentation == .calendar {
            // Calendar is a way to show this view: the same tasks and filters on a month or a week (§5).
            TaskCalendarBody(model: model)
        } else if tv.status == .done {
            // Status: Completed lists only finished tasks, by the day they were finished.
            let done = TaskViewModel.byCompletionDay(model.done(tv, session))
            if done.isEmpty {
                Text("No completed tasks match these filters.").font(.web(14)).foregroundStyle(p.textMuted.color)
                    .frame(maxWidth: .infinity).padding(.vertical, 40)
            } else {
                TaskBlocksView(blocks: done, palette: p).padding(.top, 20)
            }
        } else {
            let blocks = model.blocks(tv, shell, session)
            if model.list.isEmpty {
                if list == .today && !model.narrowed && !model.chipsHideAll { emptyToday(p).padding(.top, 20) }
                TaskEmptyState(model: model, palette: p).padding(.top, list == .today ? 16 : 20)
            } else {
                if list == .upcoming && tv.group == .due {
                    WeekStrip(list: model.list, palette: p) { day in withAnimation { proxy.scrollTo("group:" + day, anchor: .top) } }
                        .padding(.top, 16)
                }
                TaskBlocksView(blocks: blocks, palette: p, reorder: list).padding(.top, 20)
            }
            // Status: All lists the finished tasks too, open (ListViews.tsx: `showCompleted || status === 'any'`).
            if tv.showCompleted || tv.status == .any {
                CompletedSection(tasks: model.done(tv, session), palette: p, alwaysOpen: tv.status == .any).padding(.top, 22)
            }
        }
    }

    /// The empty Today still lists its day, with Add task, above the message.
    private func emptyToday(_ p: Palette) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("Today \u{00B7} " + Due.format(Date(), "EEE d MMM")).font(.web(13.5, 650)).foregroundStyle(p.text.color)
                .padding(.top, 8).padding(.bottom, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
            Button { shell.openQuickAdd(session, due: SessionModel.todayString) } label: {
                HStack(spacing: 8) {
                    Icon("plus", 15, p.textMuted.color)
                    Text("Add task").font(.web(13.5)).foregroundStyle(p.textMuted.color)
                }
                .padding(.vertical, 8).padding(.horizontal, 6)
            }
            .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
            .padding(.top, 2)
        }
    }

    /// The ribbon's Move to page… and Make subtask of… pickers.
    @ViewBuilder
    private func pickSheet(_ p: Palette) -> some View {
        switch shell.taskPick {
        case let .move(ids):
            TaskMovePicker(palette: p, exclude: nil) { page in
                shell.taskPick = nil
                if let page {
                    session.moveTasks(ids, toPage: page, shell: shell)
                    shell.bulk.clear()
                }
            }
        case let .parent(ids):
            TaskParentPicker(palette: p, ids: ids) { parent in
                shell.taskPick = nil
                if let parent { TaskActions.makeSubtasks(ids, of: parent, shell, session) }
            }
        case nil:
            EmptyView()
        }
    }
}

/// Today's stats card: done today, left, day streak, a week of bars, the progress line.
struct StatsCard: View {
    let done: Int
    let left: Int
    let progress: (streak: Int, week: [Int])
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let most = max(1, progress.week.max() ?? 1)
        let total = max(done + left, 1)
        HStack(alignment: .center, spacing: 24) {
            stat("\(done)", "done today", p)
            stat("\(left)", "left", p)
            stat(String(progress.streak) + (progress.streak >= 30 ? "+" : ""), "day streak" + (progress.streak >= 3 ? " \u{1F525}" : ""), p)
            Spacer(minLength: 0)
            HStack(alignment: .bottom, spacing: 6) {
                // The last seven days, today at the right.
                let today = Calendar.current.component(.weekday, from: Date()) - 1 // Sunday 0
                ForEach(0..<7, id: \.self) { i in
                    VStack(spacing: 3) {
                        RoundedRectangle(cornerRadius: 3)
                            .fill(p.bgHover.color)
                            .frame(width: 10, height: 32)
                            .overlay(alignment: .bottom) {
                                RoundedRectangle(cornerRadius: 3)
                                    .fill(i == 6 ? p.accent.color : p.textMuted.color)
                                    .frame(height: 32 * CGFloat(progress.week[i]) / CGFloat(most))
                            }
                            .clipShape(RoundedRectangle(cornerRadius: 3))
                        Text(["S", "M", "T", "W", "T", "F", "S"][((today - (6 - i)) % 7 + 7) % 7]).font(.web(10.5)).foregroundStyle(p.textMuted.color)
                    }
                }
            }
            .fixedSize()
        }
        .padding(.vertical, 16).padding(.horizontal, 16)
        .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(p.border.color, lineWidth: 1))
        .overlay(alignment: .bottomLeading) {
            GeometryReader { g in
                Rectangle().fill(p.success.color)
                    .frame(width: g.size.width * CGFloat(done) / CGFloat(total), height: 3)
                    .frame(maxHeight: .infinity, alignment: .bottom)
            }
            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }

    private func stat(_ n: String, _ label: String, _ p: Palette) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(n).font(.web(22, 700)).foregroundStyle(p.text.color)
            Text(label).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
        }
        .fixedSize()
    }
}

/// A task row (src/components/TaskRow.tsx): circle, title, meta line, avatar.
struct TaskRowView: View {
    let task: CoreTask
    @Environment(\.phoneLayout) private var phone
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    let theme = Theme.shared
    @State private var renaming = false
    @State private var draft = ""
    /// D or A pressed: the row's own due or assignee picker opens at the row (its frame is read then).
    @State private var keyPick: TaskPick?
    @Environment(\.taskRowNav) private var nav
    @FocusState private var titleFocus: Bool
    /// The pointer is over the row (Mac, iPad pointer): empty chips and the open-details button show.
    @State private var hovering = false

    var body: some View {
        #if os(iOS)
        // On a touch screen: swipe right to complete (or reopen), left to move to tomorrow (the web's SwipeRow).
        let done = session.isDone(task)
        SwipeRow(
            right: .init(label: done ? "Reopen" : "Complete", icon: done ? "rotate-ccw" : "check", success: true) { toggleDone() },
            left: .init(label: "Tomorrow", icon: "calendar-clock") { moveToTomorrow() },
            disabled: task.locked || !session.canEdit(task: task) || session.preview || shell.bulk.active
        ) { rowBody }
        #else
        rowBody
        #endif
    }

    /// Swipe left: due tomorrow, with Undo.
    private func moveToTomorrow() {
        let was = (date: task.dueDate, time: task.dueTime)
        let tomorrow = SessionModel.dayString(Calendar.current.date(byAdding: .day, value: 1, to: Date()) ?? Date())
        session.update(task.id, TaskChanges(dueDate: tomorrow)) { shell.say($0) }
        shell.say("Moved to tomorrow") {
            session.update(task.id, TaskChanges(dueDate: was.date, clearDueDate: was.date == nil, dueTime: was.time, clearDueTime: was.time == nil)) { shell.say($0) }
        }
    }

    /// Compact density (iPad and Mac, the ribbon's Compact): one 32 pt line, the chips inline at the right.
    private var compact: Bool { shell.tv.compact && !phone }

    private var rowBody: some View {
        let p = theme.chrome
        let done = session.isDone(task)
        return rowLine(p, done)
            .modifier(TaskRowChrome(task: task, compact: compact, hovering: hovering, palette: p))
            .modifier(TaskRowFocusKeys(task: task, nav: nav, canEditTask: canEditTask, canEditTitle: canEditTitle, renaming: renaming,
                                       rename: { startRename() }, handle: rowKey))
            .background {
                GeometryReader { g in
                    Color.clear.onChange(of: keyPick) { _, pick in
                        guard let pick else { return }
                        keyPick = nil
                        let anchor = Shell.rowAnchor(task.id, pick)
                        // The chip's own frame when it has been drawn; else the row's right end.
                        if shell.frames[anchor] == nil {
                            let r = g.frame(in: .named("shell"))
                            shell.frames[anchor] = CGRect(x: r.maxX - 180, y: r.minY, width: 160, height: r.height)
                        }
                        shell.openRowPick(task, pick, session)
                    }
                }
            }
            .onHover { hovering = $0 }
            .modifier(SelectHandCursor(on: shell.bulk.active && !task.locked))
            // Only empty row space gets here (the tick, title and chips act in place): a select toggle while selecting. The panel
            // opens only from the expand button (`TaskRowOpenButton`) or Return.
            .onTapGesture { rowTap() }
            // Right-click (Mac): "Tags…", the tag picker. Not for viewers, rows in select mode, or rows of another workspace.
            .onSecondaryClick {
                if canEditTask, !shell.bulk.active, task.workspaceId.isEmpty || task.workspaceId == session.workspaceId { keyPick = .tags }
            }
            #if os(iOS)
            .onLongPressGesture(minimumDuration: 0.45) { startSelecting() }
            #endif
    }

    /// A click or tap on the row's empty space: while selecting (or with Cmd / Shift on the Mac) it toggles the row; else
    /// nothing (Devon's task-row spec, 2026-12-10: the side panel opens only from the row's expand button).
    private func rowTap() {
        if task.locked || renaming { return }
        if shell.bulk.active || TaskRowView.modifierSelects() {
            shell.bulk.active = true
            if TaskRowView.shiftHeld(), let nav { shell.bulk.extend(to: task.id, in: nav.ids) } else { shell.bulk.toggle(task.id) }
        }
    }

    /// The title: edits in place for people who can edit (Return or leaving saves, Esc cancels); for viewers it does nothing.
    private func titleTap() {
        if task.locked || renaming { return }
        if shell.bulk.active || TaskRowView.modifierSelects() { rowTap() } else if canEditTitle { startRename() }
    }

    /// Row items act only outside selection mode (there a tap anywhere on the row toggles it).
    private var inert: Bool { shell.bulk.active }

    /// Empty fields (no date, priority, tags, assignee) show a faint chip while the pointer is over the row, as the web's.
    private var showEmpty: Bool { hovering && canEditTask && !inert }

    @ViewBuilder
    private func rowLine(_ p: Palette, _ done: Bool) -> some View {
        if compact {
            HStack(alignment: .center, spacing: 10) {
                lead(p, done)
                titleView(p, done).lineLimit(1)
                Spacer(minLength: 8)
                HStack(spacing: 8) { metaItems(p) }.lineLimit(1).fixedSize()
                side(p)
            }
            .frame(minHeight: 20)
        } else {
            HStack(alignment: .top, spacing: phone ? 16 : 10) {
                lead(p, done).padding(.top, 1)
                VStack(alignment: .leading, spacing: phone ? 6 : 3) {
                    titleView(p, done)
                    meta(p)
                }
                Spacer(minLength: 0)
                side(p)
            }
        }
    }

    /// The row's right end: the assignee (its menu), then "open details" (on hover; always on a phone).
    private func side(_ p: Palette) -> some View {
        HStack(spacing: phone ? 4 : 6) {
            avatar(p)
            TaskRowOpenButton(task: task, shown: phone || hovering, palette: p)
        }
        .allowsHitTesting(!inert)
    }

    /// Who the task is assigned to (the web's `AssigneeChip`): their avatar, or a dashed ring on hover when nobody is.
    @ViewBuilder
    private func avatar(_ p: Palette) -> some View {
        let person = assigneePerson
        if canEditTask {
            if person != nil || showEmpty {
                RowChip(anchor: Shell.rowAnchor(task.id, .assignee), label: person.map { "Assigned to \($0.name)" } ?? "Assign") {
                    shell.openRowPick(task, .assignee, session)
                } content: { hover in
                    if let person {
                        AvatarView(name: person.name, color: PlatformColor(css: person.color), size: 20)
                    } else {
                        Circle().strokeBorder((hover ? p.accent : p.borderStrong).color, style: StrokeStyle(lineWidth: 1.5, dash: [3, 2]))
                            .frame(width: 20, height: 20)
                    }
                }
            }
        } else if let person {
            AvatarView(name: person.name, color: PlatformColor(css: person.color), size: 20)
        }
    }

    /// The assignee's name and colour (me, or a member of any workspace).
    private var assigneePerson: (name: String, color: String)? {
        guard let id = task.assigneeId else { return nil }
        if let me = session.shownUser, me.id == id { return (me.name, me.color) }
        let member = session.preview ? session.shownMembers.first(where: { $0.id == id }) : session.member(id)
        return member.map { ($0.name, $0.color) }
    }

    @ViewBuilder
    private func lead(_ p: Palette, _ done: Bool) -> some View {
        if shell.bulk.active {
            // Selecting: the round tick stays as it is (no select box) and takes no press; the row's tap picks it and a picked
            // row shows the accent wash (TaskRowChrome).
            TaskCircle(priority: task.priority, done: done, size: phone ? 22 : 18, palette: p) {}
                .allowsHitTesting(false)
        } else {
            TaskCircle(priority: task.priority, done: done, size: phone ? 22 : 18, palette: p) {
                toggleDone()
            }
            .disabled(task.locked || (!session.preview && !session.canEdit(task: task)))
        }
    }

    /// F2 as SwiftUI names keys: the function-key code point.
    private static let f2 = KeyEquivalent(Character(UnicodeScalar(0xF705)!))

    private var canEditTask: Bool { !task.locked && !session.preview && session.canEdit(task: task) }

    private var canEditTitle: Bool { canEditTask && !shell.bulk.active }

    /// X or Space (complete), 1 to 4 (priority), S (select), Return (open) on the focused row.
    private func rowKey(_ press: KeyPress) -> KeyPress.Result {
        let key = press.key
        if key == .escape {
            // Ends selecting ("Select tasks" mode too); otherwise Escape is left to whatever else takes it.
            guard !renaming, shell.bulk.active || !shell.bulk.ids.isEmpty else { return .ignored }
            shell.bulk.end()
            return .handled
        }
        // Cut, Copy, Paste of tasks (task model): the selected rows, or this one.
        if press.modifiers == .command, [KeyEquivalent("x"), KeyEquivalent("c"), KeyEquivalent("v")].contains(key), !renaming {
            let ids = shell.bulk.ids.isEmpty ? [task.id] : Array(shell.bulk.ids)
            return TaskListClipboard.key(key, ids: ids, canEdit: canEditTask, session: session, shell: shell) ? .handled : .ignored
        }
        // Option+↑/↓: the row moves one place (manual order).
        if key == .upArrow || key == .downArrow, press.modifiers.contains(.option), press.modifiers.isDisjoint(with: [.command, .control, .shift]),
           !renaming, let shift = nav?.shift {
            shift(task.id, key == .upArrow ? -1 : 1)
            return .handled
        }
        // Shift+↑/↓ (or Shift+J/K) extends the selection from this row; Shift+G selects its group.
        if press.modifiers == .shift, !renaming, let nav,
           [KeyEquivalent.upArrow, .downArrow, KeyEquivalent("j"), KeyEquivalent("k"), KeyEquivalent("J"), KeyEquivalent("K")].contains(key) {
            let down = key == .downArrow || key == KeyEquivalent("j") || key == KeyEquivalent("J")
            guard let i = nav.ids.firstIndex(of: task.id) else { return .ignored }
            let j = min(nav.ids.count - 1, max(0, i + (down ? 1 : -1)))
            shell.bulk.active = true
            shell.bulk.ids.insert(task.id)
            shell.bulk.ids.insert(nav.ids[j])
            nav.move(from: task.id, by: down ? 1 : -1)
            return .handled
        }
        if press.modifiers == .shift, !renaming, key == KeyEquivalent("g") || key == KeyEquivalent("G"), let group = nav?.groupOf?(task.id) {
            shell.bulk.active = true
            shell.bulk.ids.formUnion(group)
            return .handled
        }
        // Delete or Backspace: to Trash with Undo (the selection, or this row).
        if key == .delete || key == .deleteForward, press.modifiers.isDisjoint(with: [.command, .control, .option]), !renaming, canEditTask {
            TaskActions.delete(shell.taskTargets.isEmpty ? [task.id] : shell.taskTargets, shell, session)
            return .handled
        }
        if key == KeyEquivalent("a"), press.modifiers == .command {
            guard canEditTask, !renaming, let nav else { return .ignored }
            shell.bulk.active = true
            shell.bulk.ids = Set(nav.ids)
            return .handled
        }
        let targets = shell.taskTargets.isEmpty ? [task.id] : shell.taskTargets
        // ⇧⌘C: copy the tasks' links (anyone who can see them).
        if press.modifiers == [.command, .shift], key == KeyEquivalent("c") || key == KeyEquivalent("C"), !renaming {
            TaskActions.clip(.link, targets, shell, session)
            return .handled
        }
        guard press.modifiers.isDisjoint(with: [.command, .control, .option]), !renaming else { return .ignored }
        // Moving through the list and opening a task: viewers too (the web's J, K, ↑, ↓, Return).
        if key == KeyEquivalent("j") || key == .downArrow {
            guard let nav else { return .ignored }
            nav.move(from: task.id, by: 1)
            return .handled
        } else if key == KeyEquivalent("k") || key == .upArrow {
            guard let nav else { return .ignored }
            nav.move(from: task.id, by: -1)
            return .handled
        } else if key == .return, press.modifiers.isEmpty {
            shell.openTask(task.id)
            return .handled
        }
        guard canEditTask else { return .ignored }
        let model = NoteTasks.shared.supported
        if key == .tab || key == TaskRowKeys.backTab, model {
            // Tab: subtasks of the task above; Shift+Tab: tasks of their own (the web's indent and promote).
            if press.modifiers.contains(.shift) || key == TaskRowKeys.backTab {
                let ids = session.shownTasks.filter { targets.contains($0.id) && $0.parentId != nil }.map(\.id)
                guard !ids.isEmpty else { return .handled }
                session.promoteTasks(ids, shell: shell)
                shell.bulk.clear()
            } else {
                guard let nav, let first = nav.ids.firstIndex(where: { targets.contains($0) }), first > 0,
                      let above = session.shownTasks.first(where: { $0.id == nav.ids[first - 1] }) else { return .handled }
                TaskActions.makeSubtasks(targets, of: above, shell, session)
            }
            return .handled
        }
        if key == KeyEquivalent("m"), model, press.modifiers.isEmpty {
            // M: Move to page… (the selection, or this row).
            shell.taskPick = .move(targets)
            return .handled
        }
        if key == KeyEquivalent("d") {
            keyPick = .due
        } else if key == KeyEquivalent("a") {
            keyPick = .assignee
        } else if key == .space || key == KeyEquivalent("x") {
            // Selecting: Space picks or unpicks the row (nothing gets completed).
            if shell.bulk.active { shell.bulk.toggle(task.id) } else { toggleDone() }
        } else if key == KeyEquivalent("s") {
            shell.bulk.active = true
            shell.bulk.toggle(task.id)
        } else if let n = UInt8(String(key.character)), (1...4).contains(n) {
            session.update(task.id, TaskChanges(priority: n)) { shell.say($0) }
        } else {
            return .ignored
        }
        return .handled
    }

    /// The title, or its field while renaming (a click or tap on it, R or F2; Return or leaving saves, Escape cancels).
    @ViewBuilder
    private func titleView(_ p: Palette, _ done: Bool) -> some View {
        if renaming {
            TextField("Task title", text: $draft)
                .textFieldStyle(.plain)
                .font(.web(14))
                .foregroundStyle(p.text.color)
                .focused($titleFocus)
                .onSubmit { commitRename() }
                .onChange(of: titleFocus) { _, on in if !on { commitRename() } }
                #if os(macOS)
                .onExitCommand { renaming = false }
                #else
                .onKeyPress(.escape) {
                    renaming = false
                    return .handled
                }
                #endif
                .padding(.horizontal, 6).frame(minHeight: 28)
                .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(p.accent.color, lineWidth: 1))
        } else {
            Text(task.locked ? "Locked task" : (task.title.isEmpty ? "Untitled task" : task.title))
                .font(.web(14))
                .lineSpacing(phone ? 4 : 0)
                .strikethrough(done)
                .foregroundStyle(done || task.title.isEmpty ? p.textMuted.color : p.text.color)
                .frame(minHeight: 19.6)
                .contentShape(Rectangle())
                .onTapGesture { titleTap() }
                .allowsHitTesting(!inert && !task.locked)
                .accessibilityAddTraits(.isButton)
                .accessibilityHint(canEditTitle ? "Edits the title" : "Opens the task")
        }
    }

    private func startRename() {
        guard canEditTitle, !renaming else { return }
        draft = task.title
        renaming = true
        titleFocus = true
        // The field exists from the next update on: focus it then too.
        DispatchQueue.main.async { if renaming { titleFocus = true } }
    }

    private func commitRename() {
        guard renaming else { return }
        renaming = false
        let v = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        if !v.isEmpty, v != task.title { session.update(task.id, TaskChanges(title: v)) { shell.say($0) } }
    }

    /// A long-press on a touch screen starts selecting several tasks, with this one picked.
    private func startSelecting() {
        guard !task.locked, !session.preview, session.canEdit(task: task) else { return }
        Haptics.tap()
        shell.bulk.active = true
        shell.bulk.ids.insert(task.id)
    }

    /// Tick or untick (with the "Task completed" Undo toast).
    private func toggleDone() { shell.toggleDone(task, session) }

    /// The task's workspace, when tasks of several workspaces show (no single workspace chip on).
    private var workspaceLabel: String? {
        guard !session.preview, session.workspaces.count > 1, shell.tv.workspaces.count != 1 else { return nil }
        return session.workspaces.first { $0.id == task.workspaceId }?.name
    }

    /// The task's team (the lists carry none: the stored full copy has it).
    private var rowTeam: TaskTeam? {
        if session.preview { return LookData.rowTeams[task.id] }
        guard let id = session.details[task.id]?.teamId else { return nil }
        return session.teams.first { $0.id == id }
    }

    /// The task's tags (unknown ids, e.g. just deleted, are skipped).
    private var rowTags: [TaskTag] {
        guard !task.tagIds.isEmpty else { return [] }
        let all = session.preview ? LookData.tags : session.tags
        return task.tagIds.compactMap { id in all.first { $0.id == id } }
    }

    @ViewBuilder
    private func meta(_ p: Palette) -> some View {
        if Due.words(task.dueDate, time: task.dueTime) != nil || task.priority < 4 || pageTitle != nil || rowTeam != nil || workspaceLabel != nil
            || !rowTags.isEmpty || showEmpty || hasIndicators {
            FlowLayout(spacing: phone ? 9 : 6, lineSpacing: 6) {
                Color.clear.frame(width: 0, height: 18)
                metaItems(p)
            }
        }
    }

    /// The checklist under the task on its page (count only), a description, a repeat without a date (the due chip shows it
    /// otherwise), a reminder still to come (TaskRow.tsx, TaskIndicators.tsx).
    private var checklist: (done: UInt32, total: UInt32)? {
        guard let total = task.checklistTotal, total > 0 else { return nil }
        return (UInt32(task.checklistDone ?? 0), UInt32(total))
    }
    private var repeats: Bool { !session.isDone(task) && task.dueDate == nil && session.details[task.id]?.recurrence != nil }
    private var reminds: Bool {
        guard !session.isDone(task) else { return false }
        if (session.reminders[task.id] ?? []).contains(where: { $0.nextFireAt != nil }) { return true }
        if let at = session.details[task.id]?.reminderAt, let d = Due.instant(at) { return d > Date() }
        return false
    }
    private var hasIndicators: Bool {
        checklist != nil || !task.description.isEmpty || repeats || reminds
    }

    @ViewBuilder
    private func indicators(_ p: Palette) -> some View {
        if let c = checklist {
            let all = c.done == c.total
            HStack(spacing: 3) {
                Icon("square-check", 12, (all ? p.success : p.textMuted).color)
                Text("\(c.done)/\(c.total)").font(.web(12)).foregroundStyle((all ? p.success : p.textMuted).color)
            }
            .help("Checklist in the note: \(c.done) of \(c.total) ticked")
        }
        if !task.description.isEmpty {
            Icon("text-align-start", 13, p.textMuted.color).accessibilityLabel("Has description").help("Has description")
        }
        if repeats { Icon("repeat", 12, p.textMuted.color).accessibilityLabel("Repeats").help("Repeats") }
        if reminds { Icon("bell", 12, p.textMuted.color).accessibilityLabel("Has reminder").help("Has reminder") }
    }

    private var pageTitle: String? {
        task.pageId.flatMap { id in session.shownTree?.pages.first(where: { $0.id == id })?.title ?? LookData.otherPageTitles[id] }
    }

    /// The chips: due date, priority flag, tags, workspace, team, page (wrapped under the title, or inline in a compact row).
    /// Due date, priority and tags open their menus in place; the page chip goes to the page.
    @ViewBuilder
    private func metaItems(_ p: Palette) -> some View {
        Group {
            dueChip(p)
            priorityChip(p)
            tagsChip(p)
        }
        .allowsHitTesting(!inert)
        indicators(p)
        if let ws = workspaceLabel { WorkspaceTag(name: ws) }
        if let team = rowTeam {
            HStack(spacing: 4) {
                Icon("users-round", 13, PlatformColor(css: team.color).color)
                Text(teamLabel(team, session.shownTeams)).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
            }
            .frame(maxWidth: phone ? 110 : 160, alignment: .leading)
        }
        if let pageTitle { pageChip(pageTitle.isEmpty ? "Untitled" : pageTitle, p) }
    }

    @ViewBuilder
    private func dueChip(_ p: Palette) -> some View {
        let words = Due.words(task.dueDate, time: task.dueTime)
        if let due = words, !canEditTask {
            let tone = Due.tone(task.dueDate, p).color
            HStack(spacing: 4) {
                Icon("calendar-days", 13, tone)
                Text(due).font(.web(12)).foregroundStyle(tone)
            }
            .modifier(PreviewAnchor(id: Shell.rowAnchor(task.id, .due)))
        } else if canEditTask, words != nil || showEmpty {
            RowChip(anchor: Shell.rowAnchor(task.id, .due), label: words.map { "Due \($0)" } ?? "Set due date") {
                shell.openRowPick(task, .due, session)
            } content: { hover in
                let tone = hover ? p.accent.color : (words == nil ? p.textMuted.color : Due.tone(task.dueDate, p).color)
                HStack(spacing: 4) {
                    Icon("calendar-days", 13, tone)
                    if let due = words { Text(due).font(.web(12)).foregroundStyle(tone) }
                }
            }
        }
    }

    @ViewBuilder
    private func priorityChip(_ p: Palette) -> some View {
        let set = task.priority < 4
        if set, !canEditTask {
            Icon("flag-filled", 13, priorityColor(task.priority, p).color)
        } else if canEditTask, set || showEmpty {
            RowChip(anchor: Shell.rowAnchor(task.id, .priority), label: set ? "Priority \(task.priority)" : "Set priority") {
                shell.openRowPick(task, .priority, session)
            } content: { hover in
                if set {
                    Icon("flag-filled", 13, priorityColor(task.priority, p).color)
                } else {
                    Icon("flag", 13, (hover ? p.accent : p.textMuted).color)
                }
            }
        }
    }

    @ViewBuilder
    private func tagsChip(_ p: Palette) -> some View {
        let tags = rowTags
        if !tags.isEmpty, !canEditTask {
            HStack(spacing: 4) { ForEach(tags, id: \.id) { TaskTagChip(tag: $0) } }
        } else if canEditTask, !tags.isEmpty || showEmpty {
            RowChip(anchor: Shell.rowAnchor(task.id, .tags), label: tags.isEmpty ? "Add tags" : "Tags: " + tags.map(\.name).joined(separator: ", ")) {
                shell.openRowPick(task, .tags, session)
            } content: { hover in
                if tags.isEmpty {
                    Icon("tag", 13, (hover ? p.accent : p.textMuted).color)
                } else {
                    HStack(spacing: 4) { ForEach(tags, id: \.id) { TaskTagChip(tag: $0) } }
                }
            }
        }
    }

    /// The page the task is on: goes to the page.
    private func pageChip(_ title: String, _ p: Palette) -> some View {
        Button {
            guard let id = task.pageId else { return }
            shell.taskDetailId = nil
            shell.open(page: id, task: task.id)
        } label: {
            HStack(spacing: 4) {
                Icon("file-text", 13, p.textMuted.color)
                Text(title).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(phone ? 2 : 1)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .allowsHitTesting(!inert && !session.preview)
        .accessibilityLabel("Open page \(title)")
    }
}

func priorityColor(_ priority: UInt8, _ p: Palette) -> PlatformColor {
    switch priority {
    case 1: return p.p1
    case 2: return p.p2
    case 3: return p.p3
    default: return p.textMuted
    }
}

/// The task circle (`.task-check`): ring in the priority colour with a 10 % fill; done: filled with a white check.
struct TaskCircle: View {
    let priority: UInt8
    let done: Bool
    var size: CGFloat = 18
    let palette: Palette
    let action: () -> Void

    var body: some View {
        let ring = priorityColor(priority, palette)
        Button(action: action) {
            ZStack {
                Circle().fill(done ? ring.color : (priority < 4 ? ring.withAlphaComponent(0.10).color : Color.clear))
                Circle().stroke(ring.color, lineWidth: 1.6).padding(0.8)
                if done { Icon("check", size * 0.6, .white) }
            }
            .frame(width: size, height: size)
            .contentShape(Rectangle().inset(by: -12))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(done ? "Mark as not done" : "Mark as done")
    }
}

/// Children in rows that wrap (the web's `flex-wrap`): each left to right, a new row when the next doesn't fit.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 6

    private func measure(_ v: LayoutSubview, _ maxW: CGFloat) -> CGSize {
        let s = v.sizeThatFits(.unspecified)
        return s.width > maxW ? v.sizeThatFits(ProposedViewSize(width: maxW, height: nil)) : s
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let maxW = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, rowH: CGFloat = 0, width: CGFloat = 0
        for v in subviews {
            let s = measure(v, maxW)
            if x > 0 && x + s.width > maxW { y += rowH + lineSpacing; x = 0; rowH = 0 }
            x += s.width + (s.width > 0 ? spacing : 0)
            rowH = max(rowH, s.height)
            width = max(width, x - spacing)
        }
        return CGSize(width: width, height: y + rowH)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowH: CGFloat = 0
        for v in subviews {
            let s = measure(v, bounds.width)
            if x > bounds.minX && x + s.width > bounds.maxX { y += rowH + lineSpacing; x = bounds.minX; rowH = 0 }
            v.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: min(s.width, bounds.width), height: s.height))
            x += s.width + (s.width > 0 ? spacing : 0)
            rowH = max(rowH, s.height)
        }
    }
}

/// The keys a focused task row takes besides rename (kept apart from `rowBody` so that body stays quick to type-check).
private struct TaskRowKeys: ViewModifier {
    let handle: (KeyPress) -> KeyPress.Result
    private static let keys: Set<KeyEquivalent> = [
        .return, .space, KeyEquivalent("x"), KeyEquivalent("s"), .escape, .upArrow, .downArrow,
        KeyEquivalent("j"), KeyEquivalent("k"), KeyEquivalent("d"), KeyEquivalent("a"),
        KeyEquivalent("1"), KeyEquivalent("2"), KeyEquivalent("3"), KeyEquivalent("4"),
        KeyEquivalent("g"), KeyEquivalent("G"), KeyEquivalent("J"), KeyEquivalent("K"), .delete, .deleteForward,
        .tab, TaskRowKeys.backTab, KeyEquivalent("m"), KeyEquivalent("c"), KeyEquivalent("C"),
    ]
    /// Shift+Tab as AppKit can deliver it (U+0019).
    static let backTab = KeyEquivalent(Character(UnicodeScalar(0x19)!))

    func body(content: Content) -> some View {
        content.onKeyPress(keys: Self.keys) { press in handle(press) }
    }
}

/// A task row's padding, rule, selection tint and the cut look (kept apart from `rowBody` so it type-checks quickly).
private struct TaskRowChrome: ViewModifier {
    let task: CoreTask
    let compact: Bool
    /// The pointer is over the row: in select mode an unpicked card gets the hover wash (the web's `.task-row:hover`).
    let hovering: Bool
    let palette: Palette
    @Environment(\.phoneLayout) private var phone
    @Environment(Shell.self) private var shell

    func body(content: Content) -> some View {
        let p = palette
        let cut = NoteTasks.shared.cut.contains(task.id)
        let picked = shell.bulk.ids.contains(task.id)
        // Select mode (Devon's task-row spec, 2026-12-10): every row is a selectable card, a rounded 2 pt accent outline
        // around the whole row, a picked one tinted inside it.
        let card = shell.bulk.active && !task.locked
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        // The row's own padding never changes with the mode or a pick (Mac 1.99.615: rows shifted and the card's insides were
        // uneven): the card is drawn around the same content, reaching past it sideways (`cardOut`) so the space inside the
        // outline is even all round, and every row (a locked one too) keeps the same height.
        let vPad: CGFloat = compact ? 6 : (phone ? 12 : 13)
        let gap: CGFloat = compact ? 1 : 2
        let cardOut: CGFloat = phone ? -2 : (compact ? 0 : 5)
        content
            .padding(.vertical, vPad).padding(.horizontal, phone ? 12 : 6)
            .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1).opacity(card ? 0 : 1) }
            .contentShape(Rectangle())
            .background {
                if card {
                    shape.fill(picked ? p.accentSoft.color : (hovering ? p.bgHover.color : Color.clear))
                        .padding(.vertical, gap).padding(.horizontal, -cardOut)
                } else if picked {
                    p.accentSoft.color
                }
            }
            .overlay {
                if card {
                    shape.strokeBorder(p.accent.color, lineWidth: 2)
                        .padding(.vertical, gap).padding(.horizontal, -cardOut)
                }
            }
            // A pending cut (task model): faded, dashed, until pasted.
            .opacity(cut ? 0.45 : 1)
            .overlay {
                if cut {
                    RoundedRectangle(cornerRadius: 6).strokeBorder(p.textMuted.color, style: StrokeStyle(lineWidth: 1.5, dash: [4, 3]))
                }
            }
    }
}

/// R or F2 renames the focused row; the other keys go to `handle` (the web's `tasks.list.*` keys); Cmd+X/C/V cut, copy and
/// paste tasks.
private struct TaskRowFocusKeys: ViewModifier {
    let task: CoreTask
    let nav: TaskRowNav?
    let canEditTask: Bool
    let canEditTitle: Bool
    let renaming: Bool
    let rename: () -> Void
    let handle: (KeyPress) -> KeyPress.Result
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell

    /// F2 as SwiftUI names keys: the function-key code point.
    private static let f2 = KeyEquivalent(Character(UnicodeScalar(0xF705)!))

    func body(content: Content) -> some View {
        content
            // Viewers can move through the list and open tasks from the keyboard too (Mac audit 67).
            .focusable(!task.locked)
            .focusEffectDisabled()
            .onKeyPress(keys: [KeyEquivalent("r"), Self.f2]) { press in
                // Not isEmpty: a Mac function key carries the .function flag.
                guard press.modifiers.isDisjoint(with: [.command, .control, .option]), canEditTitle, !renaming else { return .ignored }
                rename()
                return .handled
            }
            .modifier(TaskRowKeys(handle: handle))
            .modifier(TaskListClipboard(ids: { shell.bulk.ids.isEmpty ? [task.id] : Array(shell.bulk.ids) }, canEdit: canEditTask,
                                        session: session, shell: shell))
            .modifier(TaskRowFocus(id: task.id, nav: nav))
    }
}

/// Selecting (the Tasks pane's Select): the pointing hand over the whole row on the Mac, as over a page's task lines in the
/// mode (Mac 1.99.615: the row is one click target; no I-beam over the title, nothing in the row acts on its own).
private struct SelectHandCursor: ViewModifier {
    let on: Bool

    func body(content: Content) -> some View {
        #if os(macOS)
        content.onContinuousHover { phase in
            guard on else { return }
            switch phase {
            case .active: NSCursor.pointingHand.set()
            case .ended: NSCursor.arrow.set()
            }
        }
        #else
        content
        #endif
    }
}
