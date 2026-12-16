import NotiveloCore
import SwiftUI

// The Tasks page redesign (docs/design/tasks-page.md on main, web v1.5.31 and v1.5.45): every list view is a starting set
// (Today, Upcoming, My Tasks, All tasks; Team is All tasks grouped by person) plus a setup (filters, search, sort, group,
// the Completed toggle), shown under one filter bar. The web's pieces: src/pages/tasks/ListViews.tsx (the body, the week
// strip, the empty states, the progress line), FilterBar.tsx (the bar), TasksView.tsx (the header), viewSetup.ts.

// MARK: Opening views

/// A picker the Tasks ribbon opens over the list: Move to page… or Make subtask of…, for these tasks.
enum TaskListPick: Equatable {
    case move([String])
    case parent([String])
}

extension Shell {
    /// Open a built-in task view clean: its defaults, no filters (the workspace chips stay); Manual comes back if it was on.
    func openTaskView(_ list: TaskList, _ session: SessionModel) {
        views.openedId = nil
        tv.open(list)
        TaskOrder.shared.restore(list, self, session)
        if list == .team || !tv.teams.isEmpty { session.loadAllDetails() }
    }

    /// The tasks the Tasks ribbon and its keys act on: the selection, else the focused row.
    var taskTargets: [String] {
        if !bulk.ids.isEmpty { return Array(bulk.ids) }
        return bulk.focus.map { [$0] } ?? []
    }
}

// MARK: The view's tasks

/// The open view's tasks and counts (the web's `useViewModel`): open tasks of its starting set with the filters on top,
/// the groups to show, and the finished tasks of its Completed section.
struct TaskViewModel {
    let base: Shell.TaskList
    /// Open tasks shown.
    let list: [CoreTask]
    /// Open tasks the view shows as it opened (the "of m").
    let total: Int
    /// Filters or search narrow the view beyond how it opened.
    let narrowed: Bool
    /// Anything differs from how it opened.
    let dirty: Bool
    /// The starting set without any filter or chip is empty because of the workspace chips.
    let chipsHideAll: Bool

    init(base: Shell.TaskList, tv: TaskViewState, session: SessionModel) {
        self.base = base
        let buckets = TaskBuckets(tasks: session.shownTasks, session: session)
        let start = buckets.list(base)
        list = tv.filter(start, session: session)
        total = TaskBuckets.ownRows(tv.filter(start, session: session, opened: true)).count
        narrowed = tv.narrowed
        dirty = tv.dirty
        let picked = tv.workspaces
        chipsHideAll = !picked.isEmpty && session.workspaces.count > 1 && !start.contains { picked.contains($0.workspaceId) }
    }

    /// The groups: Today and Upcoming have their own date groups when grouped by due date; Group: Assignee and Team carry
    /// each group's numbers (the old Team cards').
    func blocks(_ tv: TaskViewState, _ shell: Shell, _ session: SessionModel) -> [TaskBlock] {
        var out: [TaskBlock]
        let sort = tv.sort
        let order = TaskOrder.shared.order(for: base, shell, session)
        if tv.group == .due && (base == .today || base == .upcoming) {
            out = base == .today ? Self.todayGroups(list) : Self.upcomingGroups(list)
            if sort == .manual {
                out = TaskOrder.shared.arranged(out, list: base, shell, session)
            } else if sort != .due {
                out = out.map { b in
                    var b = b
                    b.tasks = TaskViewState.sorted(b.tasks, by: sort)
                    return b
                }
            }
        } else {
            out = TaskViewState.grouped(list, by: tv.group, sort: sort, order: order, session: session)
        }
        if base == .all || base == .team || tv.group == .place {
            out = out.map { b in
                var b = b
                b.canAdd = false
                return b
            }
        }
        if tv.group == .assignee || tv.group == .team { out = out.map { Self.withNumbers($0, tv.group, session, scope: tv.workspaces) } }
        return out.filter { !$0.tasks.isEmpty }
    }

    /// Today: Overdue (only when there is some), then today's group.
    static func todayGroups(_ list: [CoreTask]) -> [TaskBlock] {
        let today = SessionModel.todayString
        let sorted = TaskViewState.sorted(list, by: .due)
        let late = sorted.filter { ($0.dueDate ?? today) < today }
        let now = sorted.filter { $0.dueDate == today }
        var out: [TaskBlock] = []
        if !late.isEmpty { out.append(TaskBlock(key: "!overdue", title: L10n.taskViewOverdue, overdue: true, tasks: late)) }
        let title = "Today \u{00B7} " + Due.format(Date(), "EEE d MMM")
        out.append(TaskBlock(key: today, title: title, dueDate: today, canAdd: true, tasks: now))
        return out
    }

    /// The days Upcoming covers: tomorrow through 14 days ahead.
    static var upcomingDays: [String] {
        (1...14).map { SessionModel.dayString(Calendar.current.date(byAdding: .day, value: $0, to: Date()) ?? Date()) }
    }

    /// Upcoming: one group per day that has tasks ("Tomorrow", then "Wed 10 Dec").
    static func upcomingGroups(_ list: [CoreTask]) -> [TaskBlock] {
        let days = upcomingDays
        var out: [TaskBlock] = []
        for (i, d) in days.enumerated() {
            let tasks = TaskViewState.sorted(list.filter { $0.dueDate == d }, by: .due)
            guard !tasks.isEmpty else { continue }
            let title = i == 0 ? "Tomorrow" : (Due.date(d).map { Due.format($0, "EEE d MMM") } ?? d)
            out.append(TaskBlock(key: d, title: title, dueDate: d, canAdd: true, tasks: tasks))
        }
        return out
    }

    /// "7 open · 2 overdue · 3 done this week" for a person's (or a team's) group.
    static func withNumbers(_ b: TaskBlock, _ group: TaskGrouping, _ session: SessionModel, scope: Set<String> = []) -> TaskBlock {
        guard let first = b.tasks.first else { return b }
        // Over the selected workspaces, as the list (§4 counts); a team group counts every team of its name.
        let all = session.scopedTasks(scope).filter { !$0.locked }
        let scoped: [CoreTask]
        if group == .assignee {
            let who = first.assigneeId
            scoped = all.filter { $0.assigneeId == who }
        } else {
            let names = Dictionary(session.shownTeams.map { ($0.id, TaskNames.key($0.name)) }, uniquingKeysWith: { a, _ in a })
            let team = session.details[first.id]?.teamId.flatMap { names[$0] }
            scoped = all.filter { session.details[$0.id]?.teamId.flatMap { names[$0] } == team }
        }
        let weekAgo = Date().addingTimeInterval(-7 * 86400)
        let open = scoped.filter { !session.isDone($0) }
        let overdue = open.filter { ($0.dueDate.flatMap { Due.days($0) } ?? 0) < 0 }.count
        let done = scoped.filter { t in
            guard session.isDone(t), let at = t.completedAt, let d = Due.instant(at) else { return false }
            return d > weekAgo
        }.count
        var out = b
        out.note = "\(open.count) open" + (overdue > 0 ? " \u{00B7} \(overdue) overdue" : "") + " \u{00B7} \(done) done this week"
        out.noteDanger = overdue > 0
        return out
    }

    /// The finished tasks that belong to the view (its Completed section, or Status: Completed), newest first.
    func done(_ tv: TaskViewState, _ session: SessionModel) -> [CoreTask] {
        let today = SessionModel.todayString
        let last = Self.upcomingDays.last ?? today
        let finished = session.shownTasks.filter { session.isDone($0) && !$0.locked }
        let fits: (CoreTask) -> Bool
        switch base {
        case .today:
            fits = { t in
                guard session.isMine(t), let at = t.completedAt, let d = Due.instant(at) else { return false }
                return SessionModel.dayString(d) == today
            }
        case .upcoming:
            fits = { t in
                guard session.isMine(t), let d = t.dueDate else { return false }
                return d > today && d <= last
            }
        case .my:
            fits = { session.isMine($0) }
        case .all, .team:
            fits = { _ in true }
        }
        return tv.filter(finished.filter(fits), session: session).sorted { ($0.completedAt ?? "") > ($1.completedAt ?? "") }
    }

    /// Finished tasks by the day they were finished ("Today", "Yesterday", "Mon 1 Dec").
    static func byCompletionDay(_ list: [CoreTask]) -> [TaskBlock] {
        var out: [TaskBlock] = []
        for t in list {
            let day = t.completedAt.flatMap { Due.instant($0) }.map { SessionModel.dayString($0) } ?? ""
            let title: String
            switch Due.days(day) ?? 99 {
            case 0: title = "Today"
            case -1: title = "Yesterday"
            default: title = Due.date(day).map { Due.format($0, "EEE d MMM") } ?? "Earlier"
            }
            if let i = out.indices.last, out[i].key == "done:" + day {
                out[i].tasks.append(t)
            } else {
                out.append(TaskBlock(key: "done:" + day, title: title, tasks: [t]))
            }
        }
        return out
    }
}

// MARK: The header

/// The title (a saved view's name, "· modified" with Save and Reset), Today's progress line, the subtitle.
struct TaskViewHeader: View {
    let list: Shell.TaskList
    let model: TaskViewModel
    let palette: Palette
    @Binding var searchOpen: Bool
    @Environment(\.phoneLayout) private var phone
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell

    var body: some View {
        let p = palette
        let saved = shell.views.view(shell.views.openedId)
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .center, spacing: 8) {
                if phone { phoneTitle(p, saved) } else { title(p, saved) }
                // List | Calendar beside the title (the web's PresentationToggle); the phone has an icon in its tools.
                if !phone { PresentationToggle(palette: p).padding(.leading, 4) }
                if saved != nil && modified { modifiedActions(p, saved!) }
                Spacer(minLength: 0)
                if list == .today && !phone { ProductivityLine(palette: p) }
                if phone { phoneTools(p) }
            }
            .frame(minHeight: phone ? 38 : 34)
            Text(subtitle(saved)).font(.web(14)).foregroundStyle(p.textMuted.color).lineLimit(2).padding(.top, 4)
            // A view whose workspaces were all deleted is kept: it asks for new ones (the chips on screen, then Save).
            if saved?.scopeGone == true {
                Text(L10n.appleTasksViewsScopeGone).font(.web(13.5, 500)).foregroundStyle(p.warn.color).padding(.top, 6)
            }
            if list == .today && phone { ProductivityLine(palette: p).padding(.top, 8) }
        }
    }

    /// The open saved view differs from how it is stored: its setup, list or calendar, or its workspaces (a shared view's
    /// workspace is its own).
    private var modified: Bool {
        let saved = shell.views.view(shell.views.openedId)
        let chips = saved?.sharedWorkspaceId == nil && shell.tv.chipsChanged
        return model.dirty || chips || shell.tv.presentationChanged
    }

    private func titleText(_ saved: SavedViewInfo?) -> String { saved?.name ?? list.title }

    private func title(_ p: Palette, _ saved: SavedViewInfo?) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            Text(titleText(saved)).font(.web(26, 700)).tracking(-0.52).foregroundStyle(p.text.color).lineLimit(1)
            if saved != nil && modified {
                Text(" \u{00B7} modified").font(.web(15)).foregroundStyle(p.textMuted.color)
            }
        }
    }

    /// The phone: the view's name opens the list of views and saved views.
    private func phoneTitle(_ p: Palette, _ saved: SavedViewInfo?) -> some View {
        Button { shell.menu = .taskViewsPicker } label: {
            HStack(spacing: 6) {
                Text(titleText(saved)).font(.web(24, 700)).tracking(-0.48).foregroundStyle(p.text.color).lineLimit(1)
                Icon("chevron-down", 18, p.text2.color)
            }
        }
        .buttonStyle(.plain)
        .accessibilityHint("Switch views")
    }

    private func phoneTools(_ p: Palette) -> some View {
        HStack(spacing: 2) {
            PresentationIconButton(palette: p)
            Button { searchOpen.toggle() } label: { Icon("search", 19, p.text2.color).frame(width: 40, height: 40) }
                .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
                .accessibilityLabel("Search tasks")
            Button { shell.menu = .taskViewOptions } label: { Icon("ellipsis", 19, p.text2.color).frame(width: 40, height: 40) }
                .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
                .anchor("tv-options", shell)
                .accessibilityLabel("View options")
        }
    }

    @ViewBuilder
    private func modifiedActions(_ p: Palette, _ saved: SavedViewInfo) -> some View {
        let canSave = shell.views.canManage(saved, session)
        HStack(spacing: 6) {
            SmallButton(title: canSave ? "Save" : "Save as new", primary: true, palette: p) {
                if canSave { shell.views.saveOpen(saved, shell, session) } else { shell.sheet = .savedView(.save) }
            }
            SmallButton(title: L10n.taskViewReset, primary: false, palette: p) { shell.tv.resetView() }
        }
        .padding(.leading, 4)
    }

    private func subtitle(_ saved: SavedViewInfo?) -> String {
        let across = !session.preview && session.workspaces.count > 1 && shell.tv.workspaces.count != 1
        guard let saved else { return list.subtitle(across: across) }
        let q = ViewQuery(json: saved.queryJson)
        let picked = saved.sharedWorkspaceId.map { [$0] } ?? saved.workspaceIds
        let ws = picked.compactMap { id in session.shownWorkspaces.first { $0.id == id }?.name }
        let words = shell.tv.activeKinds.filter { !(list.lockedMe && $0 == .assignee) }.map { shell.tv.summary($0, session: session) }
        let search = q.q.isEmpty ? [] : ["\u{201C}\(q.q)\u{201D}"]
        return "Saved view \u{00B7} " + ([q.base.title] + ws + words + search).joined(separator: ", ")
    }
}

/// A small button (`.btn-sm`): primary (accent) or ghost.
struct SmallButton: View {
    let title: String
    let primary: Bool
    let palette: Palette
    let action: () -> Void

    var body: some View {
        let p = palette
        Button(action: action) {
            Text(title).font(.web(13, 500)).foregroundStyle(primary ? Color.white : p.text2.color)
                .padding(.horizontal, 10).frame(height: 26)
                .background(primary ? p.accent.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
    }
}

/// Today's progress in one line beside the title ("3 done · 5 left · 🔥 4 days"); a click opens the last 7 days.
struct ProductivityLine: View {
    let palette: Palette
    @Environment(SessionModel.self) private var session
    @State private var open = false

    var body: some View {
        let p = palette
        let b = TaskBuckets(tasks: session.shownTasks, session: session)
        let progress = b.progress
        let left = b.count(.today)
        Button { open = true } label: {
            HStack(spacing: 10) {
                part("\(b.doneToday)", "done", p)
                part("\(left)", "left", p)
                if progress.streak > 0 { part("\u{1F525} \(progress.streak)", progress.streak == 1 ? "day" : "days", p) }
            }
            .padding(.horizontal, 8).frame(height: 28)
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
        .accessibilityLabel("Your progress: the last 7 days")
        .popover(isPresented: $open) {
            StatsCard(done: b.doneToday, left: left, progress: progress)
                .frame(width: 360).padding(8)
                .presentationCompactAdaptation(.popover)
        }
    }

    private func part(_ n: String, _ label: String, _ p: Palette) -> some View {
        (Text(n).font(.web(13, 700)).foregroundColor(p.text.color) + Text(" " + label).font(.web(13)).foregroundColor(p.textMuted.color))
            .lineLimit(1)
    }
}

// MARK: The filter bar

/// The bar under every list view's title (tasks-page.md §3.2): the workspace chips, search, the Me chip (locked in Today,
/// Upcoming and My Tasks), one chip per condition, "+ Filter", and at the right "9 of 21 · Reset" once anything narrows the
/// view. Phones get the chips as one strip that scrolls sideways, with the count on a line of its own.
struct TaskFilterStrip: View {
    let model: TaskViewModel
    let palette: Palette
    @Binding var searchOpen: Bool
    @Environment(\.phoneLayout) private var phone
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell

    private var kinds: [TaskFilterKind] {
        shell.tv.activeKinds.filter { !(shell.tv.lockedMe && $0 == .assignee) }
    }

    var body: some View {
        let p = palette
        VStack(alignment: .leading, spacing: phone ? 10 : 10) {
            // Show tasks from: All, or several workspaces (§4); the iPhone's menu button with more than three.
            if !session.preview && session.workspaces.count > 1 {
                WorkspaceChips(selected: Bindable(shell.tv).workspaces, workspaces: session.workspaces, menu: phone && session.workspaces.count > 3)
            }
            if phone {
                if searchOpen { TaskSearchField(palette: p, autoFocus: true).frame(maxWidth: .infinity) }
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) { chips(p) }
                }
                count(p)
            } else {
                HStack(alignment: .top, spacing: 8) {
                    TaskSearchField(palette: p, autoFocus: false).frame(width: 220)
                    FlowLayout(spacing: 6, lineSpacing: 6) { chips(p) }
                    Spacer(minLength: 0)
                    count(p).frame(height: 30)
                }
            }
        }
    }

    @ViewBuilder
    private func chips(_ p: Palette) -> some View {
        let tv = shell.tv
        if phone && !searchOpen && !tv.q.isEmpty {
            searchChip(p)
        }
        if tv.lockedMe {
            lockedMe(p)
        } else if phone && !tv.meOn {
            Button { tv.toggleMe() } label: {
                Text(L10n.taskViewMe).font(.web(12, 500)).foregroundStyle(p.text.color).padding(.horizontal, 12).frame(height: phone ? 36 : 28)
                    .background(p.bgElevated.color, in: Capsule()).overlay(Capsule().stroke(p.border.color, lineWidth: 1))
            }
            .buttonStyle(.plain)
        }
        ForEach(kinds, id: \.self) { k in TaskFilterChip(kind: k, palette: p) }
        Button {
            shell.taskMenuAnchor = "tv-add-filter"
            shell.menu = .taskKinds
        } label: {
            HStack(spacing: 5) {
                Icon("plus", 14, p.text2.color)
                Text(L10n.taskViewFilter).font(.web(12.5, 500)).foregroundStyle(p.text2.color)
            }
            .padding(.horizontal, 10).frame(height: phone ? 36 : 28)
            .overlay(Capsule().stroke(p.border.color, style: StrokeStyle(lineWidth: 1, dash: [3, 2])))
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .anchor("tv-add-filter", shell)
        .accessibilityLabel("Add filter")
    }

    /// The locked "Assignee me" of Today, Upcoming and My Tasks: part of the view, so no x.
    private func lockedMe(_ p: Palette) -> some View {
        HStack(spacing: 6) {
            (Text(L10n.taskViewAssignee).font(.web(12, 600)).foregroundColor(p.text.color) + Text(" " + L10n.taskViewAssigneeMe).font(.web(12, 500)).foregroundColor(p.accent.color))
            Icon("lock", 12, p.textMuted.color)
        }
        .padding(.horizontal, 10).frame(height: phone ? 36 : 28)
        .background(p.bgSubtle.color, in: Capsule())
        .overlay(Capsule().stroke(p.border.color, lineWidth: 1))
        .accessibilityLabel("Assignee me, always on in this view")
    }

    private func searchChip(_ p: Palette) -> some View {
        HStack(spacing: 0) {
            Button { searchOpen = true } label: {
                HStack(spacing: 4) {
                    Icon("search", 12, p.text2.color)
                    Text(shell.tv.q).font(.web(12, 500)).foregroundStyle(p.accent.color).lineLimit(1).frame(maxWidth: 140)
                }
                .padding(.leading, 10).padding(.trailing, 4).frame(maxHeight: .infinity)
            }
            .buttonStyle(.plain)
            Button { shell.tv.q = "" } label: { Icon("x", 12, p.textMuted.color).frame(width: 36, height: 36) }
                .buttonStyle(.plain)
                .accessibilityLabel("Clear search")
        }
        .frame(height: 36)
        .background(p.bgElevated.color, in: Capsule())
        .overlay(Capsule().stroke(p.border.color, lineWidth: 1))
    }

    /// "9 of 21 · Reset" (or just Reset when only the layout changed); nothing when the view is as it opened.
    @ViewBuilder
    private func count(_ p: Palette) -> some View {
        if model.dirty {
            HStack(spacing: 4) {
                if model.narrowed {
                    let n = model.list.count
                    (Text("\(n)").font(.web(13, 700)).foregroundColor(p.text.color)
                        + Text(n <= model.total ? " of \(model.total)" + (phone ? " tasks" : "") : " task" + (n == 1 ? "" : "s")).font(.web(13)).foregroundColor(p.textMuted.color))
                    if !phone { Text("\u{00B7}").font(.web(13)).foregroundStyle(p.textMuted.color) }
                }
                Button { shell.tv.resetView() } label: {
                    Text(L10n.taskViewReset).font(.web(13, 500)).foregroundStyle(p.accent.color).padding(.horizontal, 4).frame(height: 24)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Back to how this view opens")
            }
        }
    }
}

/// The search box of the filter bar (every view).
struct TaskSearchField: View {
    let palette: Palette
    let autoFocus: Bool
    @Environment(\.phoneLayout) private var phone
    @Environment(Shell.self) private var shell
    @FocusState private var focused: Bool

    var body: some View {
        let p = palette
        HStack(spacing: 6) {
            Icon("search", 14, p.textMuted.color)
            TextField(L10n.taskViewSearchTasks, text: Bindable(shell.tv).q)
                .textFieldStyle(.plain)
                .font(.web(phone ? 16 : 13.5)).foregroundStyle(p.text.color).tint(p.accent.color)
                .autocorrectionDisabled()
                .focused($focused)
                .onKeyPress(.escape) {
                    guard !shell.tv.q.isEmpty else { return .ignored }
                    shell.tv.q = ""
                    return .handled
                }
            if !shell.tv.q.isEmpty {
                Button { shell.tv.q = "" } label: { Icon("x", 12, p.textMuted.color).frame(width: 20, height: 20) }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, 10).frame(height: phone ? 38 : 30)
        .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(focused ? p.accent.color : p.border.color, lineWidth: 1))
        .onAppear { if autoFocus { DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { focused = true } } }
    }
}

/// One condition as the web's `filter-chip`: a capsule with the name in bold, the joiner muted (red for "is not"), the values
/// in the accent colour (text colour for "is not"), and an x; "is not" chips have a reddish border.
struct TaskFilterChip: View {
    let kind: TaskFilterKind
    let palette: Palette
    @Environment(\.phoneLayout) private var phone
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell

    var body: some View {
        let p = palette
        let k = kind
        let parts = shell.tv.chipParts(k, session: session)
        let border = parts.not ? p.danger.withAlphaComponent(0.4) : p.border
        let h: CGFloat = phone ? 36 : 28, xw: CGFloat = phone ? 36 : 24
        let anchor = "tv-chip-" + k.rawValue
        HStack(spacing: 0) {
            // The Page filter has no menu of its own (it comes from a note's "Open in Tasks"): only its x removes it.
            Button {
                guard k != .page else { return }
                shell.taskMenuAnchor = anchor
                shell.menu = TaskFilterMenu.menu(for: k)
            } label: {
                (Text(parts.key).font(.web(12, 600)).foregroundColor(p.text.color)
                    + Text(parts.joiner.isEmpty ? " " : " " + parts.joiner + " ").font(.web(12, parts.not ? 600 : 400)).foregroundColor((parts.not ? p.danger : p.textMuted).color)
                    + Text(parts.value).font(.web(12, 500)).foregroundColor((parts.not ? p.text : p.accent).color))
                    .lineLimit(1)
                    .padding(.leading, 10).padding(.trailing, 4).frame(maxHeight: .infinity)
            }
            .buttonStyle(.plain)
            Button { shell.tv.clear(k) } label: {
                Icon("x", 12, p.textMuted.color).frame(width: xw, height: h)
            }
            .buttonStyle(.plain)
            .help(L10n.tasksRemoveFilter(name: k.label)).accessibilityLabel(L10n.tasksRemoveFilter(name: k.label))
        }
        .frame(height: h)
        .background(p.bgElevated.color, in: Capsule())
        .overlay(Capsule().stroke(border.color, lineWidth: 1))
        .anchor(anchor, shell)
    }
}

// MARK: Upcoming's strip, the Completed section, the empty states

/// Upcoming's strip: the next 14 days with a count under each; a tap scrolls to that day.
struct WeekStrip: View {
    let list: [CoreTask]
    let palette: Palette
    let jump: (String) -> Void
    @Environment(\.phoneLayout) private var phone

    var body: some View {
        let p = palette
        var counts: [String: Int] = [:]
        for t in TaskBuckets.ownRows(list) { if let d = t.dueDate { counts[d, default: 0] += 1 } }
        return ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(TaskViewModel.upcomingDays, id: \.self) { d in
                    let n = counts[d] ?? 0
                    let date = Due.date(d) ?? Date()
                    let weekday = Calendar.current.component(.weekday, from: date)
                    let weekend = weekday == 1 || weekday == 7
                    Button { jump(d) } label: {
                        VStack(spacing: 2) {
                            Text(String(Due.format(date, "EEEEE"))).font(.web(11, 500)).foregroundStyle((weekend ? p.textMuted : p.text2).color)
                            Text(Due.format(date, "d")).font(.web(14, n > 0 ? 650 : 400)).foregroundStyle((n > 0 ? p.text : p.textMuted).color)
                            Text(n > 0 ? "\(n)" : " ").font(.web(10.5, 600)).foregroundStyle(p.accent.color)
                        }
                        .frame(width: phone ? 40 : 44, height: 54)
                        .background(n > 0 ? p.accentSoft.color.opacity(0.5) : Color.clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .disabled(n == 0)
                    .accessibilityLabel("\(Due.format(date, "EEEE d MMMM")): \(n) task\(n == 1 ? "" : "s")")
                }
            }
        }
    }
}

/// The view's finished tasks under a "Completed · 23" heading that folds (collapsed at first).
struct CompletedSection: View {
    let tasks: [CoreTask]
    let palette: Palette
    /// Status: All shows the list open, without the fold (ListViews.tsx `collapsible={status !== 'any'}`).
    var alwaysOpen = false
    @State private var folded = true

    private var open: Bool { alwaysOpen || !folded }

    var body: some View {
        let p = palette
        VStack(alignment: .leading, spacing: 0) {
            Button { if !alwaysOpen { folded.toggle() } } label: {
                HStack(spacing: 6) {
                    if !alwaysOpen { Icon(open ? "chevron-down" : "chevron-right", 13, p.textMuted.color) }
                    Text(L10n.taskViewCompleted).font(.web(13.5, 650)).foregroundStyle(p.text.color)
                    Text("\(tasks.count)").font(.web(12, 500)).foregroundStyle(p.textMuted.color)
                    Spacer(minLength: 0)
                }
                .padding(.top, 8).padding(.bottom, 6)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
            if open {
                if tasks.isEmpty {
                    Text(L10n.taskViewNothingCompleted).font(.web(13)).foregroundStyle(p.textMuted.color).padding(.vertical, 10).padding(.horizontal, 6)
                } else {
                    ForEach(tasks, id: \.id) { t in TaskRowView(task: t) }
                }
            }
        }
    }
}

/// One style for every empty view (tasks-page.md §4.8): emoji, a bold line, one muted sentence, at most one button.
struct TaskEmptyState: View {
    let model: TaskViewModel
    let palette: Palette
    @Environment(\.phoneLayout) private var phone
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell

    var body: some View {
        let p = palette
        let parts = content()
        VStack(spacing: 6) {
            if let e = parts.emoji { Text(e).font(.system(size: 40)) }
            Text(parts.title).font(.web(15, 700)).foregroundStyle(p.text.color).padding(.top, parts.emoji == nil ? 0 : 6)
            if let t = parts.text {
                Text(t).font(.web(phone ? 15 : 14)).foregroundStyle(p.textMuted.color).multilineTextAlignment(.center).padding(.top, 4)
            }
            if let a = parts.action {
                SmallButton(title: a.0, primary: false, palette: p, action: a.1)
                    .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(p.border.color, lineWidth: 1))
                    .padding(.top, 10)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 40).padding(.horizontal, 16)
    }

    private func content() -> (emoji: String?, title: String, text: String?, action: (String, () -> Void)?) {
        let tv = shell.tv
        let reset: (String, () -> Void) = ("Reset", { tv.resetView() })
        let canEdit = session.preview || session.canEditTree
        let newTask: (String, () -> Void)? = canEdit ? ("New task", { shell.openQuickAdd(session) }) : nil
        if model.narrowed {
            guard model.total > 0 else { return (nil, "No tasks match", nil, reset) }
            let words = tv.activeKinds.filter { !(tv.lockedMe && $0 == .assignee) }.map { tv.summary($0, session: session) }
            let q = tv.q.trimmingCharacters(in: .whitespaces)
            var what = "These filters"
            if let first = words.first {
                what = first + (words.count > 1 ? " and \(words.count - 1) more filter\(words.count > 2 ? "s" : "")" : "")
            } else if !q.isEmpty {
                what = "Searching \u{201C}\(q)\u{201D}"
            }
            let one = words.count == 1 || (words.isEmpty && !q.isEmpty)
            let n = model.total
            return (nil, "No tasks match", "\(what) \(one ? "hides" : "hide") \(n) task\(n == 1 ? "" : "s").", reset)
        }
        if model.chipsHideAll {
            let names = session.workspaces.filter { tv.workspaces.contains($0.id) }.map(\.name)
            return (nil, "Nothing in " + (names.isEmpty ? "these workspaces" : names.joined(separator: ", ")), "Tasks in your other workspaces are hidden.", nil)
        }
        switch model.base {
        case .today:
            return ("\u{2600}\u{FE0F}", "All clear for today", "Nothing due today or overdue.", ("Plan ahead in Upcoming", { shell.route = .tasks(.upcoming) }))
        case .upcoming:
            return ("\u{1F4C5}", "Nothing scheduled", "Your tasks due from tomorrow through the next two weeks show here.", newTask)
        case .my:
            return ("\u{1F4E5}", "Nothing assigned to you", nil, newTask)
        case .all, .team:
            return ("\u{2705}", "No tasks yet", "Add one here, or type [] on any page.", newTask)
        }
    }
}

// MARK: Menus: the ribbon's task actions, the phone's views and options

/// The Tasks ribbon's Due, Assign, Priority, Tags and Save menus, and the phone's view list and ⋯ menu.
struct TaskActionMenu: View {
    let menu: Shell.Menu
    let palette: Palette
    @Environment(\.phoneLayout) private var phone
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell

    private var targets: [CoreTask] {
        let ids = Set(shell.taskTargets)
        return session.shownTasks.filter { ids.contains($0.id) }
    }

    private func close() { shell.menu = nil }

    private static func day(_ offset: Int) -> String {
        SessionModel.dayString(Calendar.current.date(byAdding: .day, value: offset, to: Date()) ?? Date())
    }

    var body: some View {
        let p = palette
        switch menu {
        case .taskSetDue:
            MenuCard(palette: p, width: 220) {
                MenuItem(palette: p, title: L10n.taskViewToday, icon: "calendar-days") { TaskActions.due(targets, SessionModel.todayString, "Moved to today", shell, session); close() }
                MenuItem(palette: p, title: L10n.taskBulkTomorrow, icon: "calendar-clock") { TaskActions.due(targets, Self.day(1), "Moved to tomorrow", shell, session); close() }
                MenuItem(palette: p, title: L10n.taskViewNextWeek, icon: "calendar-range") { TaskActions.due(targets, SessionModel.nextMondayString, "Moved to next week", shell, session); close() }
                MenuSeparator(palette: p)
                MenuItem(palette: p, title: L10n.taskViewNoDate, icon: "x") { TaskActions.due(targets, nil, "Date removed", shell, session); close() }
            }
        case .taskSetAssignee:
            MenuCard(palette: p, width: 240, maxHeight: 380, scrolls: true) {
                MenuItem(palette: p, title: L10n.taskViewMe, icon: "user") { TaskActions.assign(targets, session.shownUser?.id, shell, session); close() }
                MenuItem(palette: p, title: L10n.taskViewUnassigned, icon: "user-minus") { TaskActions.assign(targets, nil, shell, session); close() }
                MenuSeparator(palette: p)
                // Everyone in a workspace of the tasks; someone missing from one of them is shown, disabled ("Not in …").
                ForEach(session.assignCandidates(targets).filter { $0.member.id != session.shownUser?.id }) { c in
                    MenuItem(palette: p, title: c.member.name, hint: c.missing.map { L10n.tasksBulkNotMember(workspace: $0) }, dot: c.member.color,
                             disabled: c.missing != nil) { TaskActions.assign(targets, c.member.id, shell, session); close() }
                }
            }
        case .taskSetPriority:
            MenuCard(palette: p, width: 200) {
                ForEach([UInt8(1), 2, 3, 4], id: \.self) { v in
                    MenuItem(palette: p, title: v == 4 ? "No priority" : "Priority \(v)", icon: "flag") { TaskActions.priority(targets, v, shell, session); close() }
                }
            }
        case .taskSetTags:
            MenuCard(palette: p, width: 220, maxHeight: 380, scrolls: true) {
                // Existing tags only, by name: each task gets the tag of that name in its own workspace.
                let list = targets
                let names = session.bulkTagNames(list)
                if names.isEmpty {
                    Text(L10n.taskViewNoTags).font(.web(12.5)).foregroundStyle(p.textMuted.color).padding(.horizontal, 10).padding(.vertical, 8)
                }
                ForEach(names, id: \.id) { t in
                    let on = session.allHaveTag(list, named: t.name)
                    MenuItem(palette: p, title: t.name, dot: t.color, checked: on) { TaskActions.toggleTag(list, t.name, on: !on, shell, session) }
                }
            }
        case .taskSaveMenu:
            saveMenu(p)
        case .taskViewsPicker:
            viewsPicker(p)
        case .taskViewOptions:
            viewOptions(p)
        default:
            EmptyView()
        }
    }

    @ViewBuilder
    private func saveMenu(_ p: Palette) -> some View {
        let model = shell.views
        let saved = model.view(model.openedId)
        MenuCard(palette: p, width: 260) {
            if let saved {
                let can = model.canManage(saved, session)
                MenuItem(palette: p, title: can ? "Save \u{201C}\(saved.name)\u{201D}" : "Only the owner can save \u{201C}\(saved.name)\u{201D}", icon: "bookmark",
                         disabled: !can || !shell.tv.savedViewChanged) {
                    close()
                    model.saveOpen(saved, shell, session)
                }
            }
            MenuItem(palette: p, title: "Save as new view\u{2026}", icon: "bookmark-plus") { close(); shell.sheet = .savedView(.save) }
            if let saved, model.canManage(saved, session) {
                MenuSeparator(palette: p)
                MenuLabel(palette: p, text: saved.name)
                MenuItem(palette: p, title: "Rename\u{2026}", icon: "pencil") { close(); shell.sheet = .savedView(.rename(saved.id)) }
                SavedViewShareItem(view: saved, palette: p)
                MenuItem(palette: p, title: L10n.taskViewDeleteView, icon: "trash", danger: true) { close(); shell.sheet = .savedView(.delete(saved.id)) }
            }
        }
    }

    /// The phone's list of views (built-in with counts, then saved views) and "Save this view".
    @ViewBuilder
    private func viewsPicker(_ p: Palette) -> some View {
        let counts = TaskBuckets(tasks: session.scopedTasks(shell.tv.workspaces), session: session)
        let current: Shell.TaskList? = {
            if case let .tasks(l) = shell.route { return l }
            return nil
        }()
        let openedId = shell.views.openedId
        MenuCard(palette: p, width: 320, maxHeight: 520, scrolls: true) {
            ForEach(Shell.TaskList.allCases, id: \.self) { l in
                let n = counts.count(l)
                MenuItem(palette: p, title: l.title, icon: l.icon, hint: n > 0 ? "\(n)" : nil, checked: openedId == nil && current == l) {
                    close()
                    if current == l && openedId == nil { return }
                    shell.route = .tasks(l)
                    if current == l { shell.openTaskView(l, session) }
                }
            }
            if !shell.views.listed(shell.tv, session).isEmpty {
                MenuSeparator(palette: p)
                SavedViewsList(palette: p)
            }
            MenuSeparator(palette: p)
            MenuItem(palette: p, title: "Save this view\u{2026}", icon: "bookmark-plus") { close(); shell.sheet = .savedView(.save) }
        }
    }

    /// The phone's ⋯ menu: Group, Sort, Completed, Expand subtasks, Reset, Print, and Paste when tasks are on the clipboard.
    @ViewBuilder
    private func viewOptions(_ p: Palette) -> some View {
        let tv = shell.tv
        MenuCard(palette: p, width: 300) {
            if session.preview || session.canEditTree {
                MenuItem(palette: p, title: shell.bulk.sticky ? "Done selecting" : "Select tasks", icon: "square-check-big") {
                    close()
                    shell.bulk.toggleSelectMode()
                }
                MenuSeparator(palette: p)
            }
            MenuItem(palette: p, title: L10n.taskViewGroup(value: tv.group.label), icon: "layers", trailingChevron: true) { shell.menu = .taskGroup }
            MenuItem(palette: p, title: L10n.taskViewSort(value: tv.sort.label), icon: "arrow-up-down", trailingChevron: true) { shell.menu = .taskSort }
            MenuItem(palette: p, title: L10n.taskViewShowCompleted, icon: "eye", checked: tv.showCompleted) { tv.showCompleted.toggle(); close() }
            MenuItem(palette: p, title: L10n.taskViewExpandSubtasks, icon: "list-tree", checked: tv.expandSubs) { tv.expandSubs.toggle(); close() }
            if NoteTasks.shared.supported, TaskPasteboard.read() != nil {
                MenuItem(palette: p, title: L10n.taskViewPaste, icon: "clipboard-paste") { close(); TaskActions.paste(shell, session) }
            }
            MenuSeparator(palette: p)
            MenuItem(palette: p, title: L10n.taskViewReset, icon: "funnel-x", disabled: !tv.dirty) { tv.resetView(); close() }
            MenuItem(palette: p, title: L10n.taskViewPrint, icon: "printer") { close(); shell.printTasks(session) }
        }
    }
}

// MARK: Actions on the targets

/// What the ribbon, the bulk bar and the keys do to tasks, each with one Undo. Across workspaces (§4): each task changes in
/// its own workspace; the tasks the person can't change there are left alone and counted ("3 not changed: view only").
enum TaskActions {
    static func complete(_ list: [CoreTask], _ shell: Shell, _ session: SessionModel) {
        guard !list.isEmpty else { return }
        let allDone = list.allSatisfy { session.isDone($0) }
        let ids = list.map(\.id)
        session.bulkAcross(ids, allDone ? "Reopened" : "Completed", shell: shell) { try $0.bulkTasksAcross(taskIds: ids, action: allDone ? .reopen : .complete) }
        shell.bulk.clear()
    }

    /// The same change on every task (due date, assignee, priority), in one request.
    static func set(_ list: [CoreTask], _ changes: TaskChanges, _ text: String, _ shell: Shell, _ session: SessionModel) {
        guard !list.isEmpty else { return }
        let ids = list.map(\.id)
        session.bulkAcross(ids, text, shell: shell) { try $0.bulkSetTasksAcross(taskIds: ids, changes: changes) }
        shell.bulk.clear()
    }

    static func due(_ list: [CoreTask], _ date: String?, _ text: String, _ shell: Shell, _ session: SessionModel) {
        set(list, TaskChanges(dueDate: date, clearDueDate: date == nil), text, shell, session)
    }

    static func assign(_ list: [CoreTask], _ who: String?, _ shell: Shell, _ session: SessionModel) {
        set(list, TaskChanges(assigneeId: who, clearAssignee: who == nil), "Reassigned", shell, session)
    }

    static func priority(_ list: [CoreTask], _ value: UInt8, _ shell: Shell, _ session: SessionModel) {
        set(list, TaskChanges(priority: value), "Priority set", shell, session)
    }

    /// The tag named `name` on (added to every task: the tag of that name in its own workspace) or off. Existing tags only:
    /// a task whose workspace has no such tag is left alone and counted.
    static func toggleTag(_ list: [CoreTask], _ name: String, on: Bool, _ shell: Shell, _ session: SessionModel) {
        guard !list.isEmpty else { return }
        let ids = list.map(\.id)
        session.bulkAcross(ids, on ? "Tag added" : "Tag removed", shell: shell, name: name) { try $0.bulkTagTasksAcross(taskIds: ids, tagName: name, add: on) }
    }

    /// The team named `name` on every task (that team of its own workspace), or no team; workspaces without it are counted.
    static func team(_ list: [CoreTask], _ name: String?, _ shell: Shell, _ session: SessionModel) {
        guard !list.isEmpty else { return }
        let ids = list.map(\.id)
        session.bulkAcross(ids, "Team set", shell: shell, name: name ?? "") { try $0.bulkTeamTasksAcross(taskIds: ids, teamName: name) }
        shell.bulk.clear()
    }

    /// To Trash with Undo; tasks the person can only view stay and are counted.
    static func delete(_ ids: [String], _ shell: Shell, _ session: SessionModel) {
        guard !ids.isEmpty else { return }
        let known = session.shownTasks.filter { ids.contains($0.id) }
        let (editable, skipped) = TaskBulkSkips.viewOnly(known, session)
        let extra = skipped > 0 ? L10n.tasksBulkSkippedViewOnly(count: skipped) : ""
        let go = known.isEmpty ? ids : editable.map(\.id)
        if go.isEmpty {
            if !extra.isEmpty { shell.say(extra) }
        } else {
            session.deleteWithUndo(go) { text, undo in shell.say(extra.isEmpty ? text : text + " \u{00B7} " + extra, undo: undo) }
        }
        shell.bulk.clear()
    }

    /// Paste into the list: a cut task is taken off its page, a copy is a new task.
    static func paste(_ shell: Shell, _ session: SessionModel) {
        guard NoteTasks.shared.supported, let clip = TaskPasteboard.read() else {
            shell.say("Cut or copy tasks first")
            return
        }
        session.pasteTasks(clip, to: nil, shell: shell)
    }

    static func clip(_ op: TaskClipOp, _ ids: [String], _ shell: Shell, _ session: SessionModel) {
        guard !ids.isEmpty else { return }
        if session.clipTasks(op, ids, fromPage: nil) != nil, op == .link { shell.say("Link copied: paste it into a note") }
        shell.bulk.clear()
    }

    /// Make the tasks subtasks of `parent` (one level: a subtask of a subtask goes under its top task).
    static func makeSubtasks(_ ids: [String], of parent: CoreTask, _ shell: Shell, _ session: SessionModel) {
        let top = parent.parentId ?? parent.id
        let list = session.shownTasks.filter { ids.contains($0.id) && $0.id != top }
        guard !list.isEmpty else { return }
        let was = list.map { ($0.id, $0.parentId) }
        for t in list { session.update(t.id, TaskChanges(parentId: top)) { shell.say($0) } }
        shell.say(list.count == 1 ? "Made a subtask" : "\(list.count) tasks made subtasks") {
            for (id, p) in was { session.update(id, TaskChanges(parentId: p, clearParent: p == nil)) { shell.say($0) } }
        }
        shell.bulk.clear()
    }
}

/// The task the selection becomes subtasks of (the ribbon's "Make subtask of…"): open tasks in the same workspace.
struct TaskParentPicker: View {
    let palette: Palette
    let ids: [String]
    let done: (CoreTask?) -> Void
    @Environment(SessionModel.self) private var session
    @State private var query = ""

    var body: some View {
        let p = palette
        let picked = session.shownTasks.filter { ids.contains($0.id) }
        let ws = Set(picked.map(\.workspaceId))
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let choices = session.shownTasks.filter { t in
            !ids.contains(t.id) && t.parentId == nil && !session.isDone(t) && !t.locked && ws.contains(t.workspaceId)
                && (q.isEmpty || t.title.lowercased().contains(q))
        }
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(L10n.taskBulkMakeSubtaskOf).font(.web(16, 650)).foregroundStyle(p.text.color)
                Spacer(minLength: 0)
                Button { done(nil) } label: { Icon("x", 16, p.text2.color).frame(width: 32, height: 32) }.buttonStyle(.plain)
            }
            .padding(.horizontal, 16).padding(.top, 14)
            TextField(L10n.taskViewSearchTasks, text: $query)
                .textFieldStyle(.plain).font(.web(14)).foregroundStyle(p.text.color)
                .padding(.horizontal, 10).frame(height: 34)
                .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                .padding(.horizontal, 16).padding(.vertical, 10)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(choices.prefix(200), id: \.id) { t in
                        Button { done(t) } label: {
                            HStack(spacing: 8) {
                                Circle().stroke(p.textMuted.color, lineWidth: 1.5).frame(width: 13, height: 13)
                                Text(t.title.isEmpty ? "Untitled task" : t.title).font(.web(14)).foregroundStyle(p.text.color).lineLimit(1)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 16).frame(height: 36)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(PressStyle(radius: 0, pressed: p.bgPressed.color))
                    }
                    if choices.isEmpty {
                        Text(L10n.taskViewNoMatch).font(.web(13)).foregroundStyle(p.textMuted.color).padding(16)
                    }
                }
            }
        }
        .frame(minWidth: 340, minHeight: 420)
        .background(p.bgElevated.color)
    }
}
