import NotiveloCore
import SwiftUI

/// Calendar days as the web's CalendarView does them: dates are `YYYY-MM-DD` strings, weeks start on Monday.
enum CalDates {
    static let cal: Calendar = {
        var c = Calendar(identifier: .gregorian)
        c.firstWeekday = 2
        return c
    }()

    static func date(_ s: String) -> Date { Due.date(s) ?? Date() }
    static func string(_ d: Date) -> String { SessionModel.dayString(d) }

    static func add(_ s: String, days n: Int) -> String {
        string(cal.date(byAdding: .day, value: n, to: date(s)) ?? date(s))
    }

    /// Monday on or before `s`.
    static func weekStart(_ s: String) -> String {
        let wd = cal.component(.weekday, from: date(s)) // 1 is Sunday
        return add(s, days: -((wd + 5) % 7))
    }

    /// The 42 days (6 weeks, Monday first) shown for the month containing `s`.
    static func monthGrid(_ s: String) -> [String] {
        let start = weekStart(String(s.prefix(8)) + "01")
        return (0..<42).map { add(start, days: $0) }
    }

    /// The day one month (the 1st of it) or one week before (n = -1) or after (n = 1).
    static func step(_ cursor: String, month: Bool, _ n: Int) -> String {
        if !month { return add(cursor, days: 7 * n) }
        let d = date(cursor)
        let parts = cal.dateComponents([.year, .month], from: d)
        var c = DateComponents()
        c.year = parts.year
        c.month = (parts.month ?? 1) + n
        c.day = 1
        return string(cal.date(from: c) ?? d)
    }

    static func day(_ s: String) -> Int { cal.component(.day, from: date(s)) }
    static func month(_ s: String) -> Int { cal.component(.month, from: date(s)) }
    static func monthTitle(_ s: String) -> String { Due.format(date(s), "MMMM yyyy") }
    static func weekdayShort(_ i: Int) -> String { ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][i] }

    static func weekTitle(_ cursor: String) -> String {
        let a = weekStart(cursor)
        return "\(Due.format(date(a), "MMM d")) – \(Due.format(date(add(a, days: 6)), "MMM d, yyyy"))"
    }

    static func dayLabel(_ s: String) -> String { Due.format(date(s), "EEEE, MMM d") }
}

extension Shell {
    /// List | Calendar (⇧⌘C, G C, the phone's top-bar icon): the Tasks view shown the other way; from elsewhere, Tasks as a
    /// calendar (the view last open, else My Tasks).
    func togglePresentation(_ session: SessionModel) {
        if case .tasks = route {
            tv.presentation = tv.presentation == .calendar ? .list : .calendar
            return
        }
        tv.presentation = .calendar
        showTasks(session)
    }
}

/// The calendar way of showing a Tasks view (src/pages/tasks/CalendarView.tsx, LOOK.md 4.10; docs/rewrite/
/// tasks-workspaces-calendar.md §4–5): the same tasks and filters as the list (`TaskViewModel`), a month or a week of them by
/// due date, with the "No date" tray of the set's undated open tasks. Drag a task onto another day to move it (`Core.updateTask`
/// with `dueDate`), onto the tray to clear its date, when its own workspace lets you; double-tap a day (or its +) to add a task
/// there. Phones: tap a day in Month to open its week, tap a task for its sheet. Today, previous / next and Week / Month are in
/// the ribbon (wide) or the heading (phone).
struct TaskCalendarBody: View {
    let model: TaskViewModel
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone
    /// The day (or "none" for the tray) a task is being dragged over.
    @State private var dropDay: String?
    /// The day under the pointer (its + shows).
    @State private var hoverDay: String?
    let theme = Theme.shared

    /// May add tasks here (a selected workspace allows it). A task's own workspace decides whether it can be dragged.
    private var canAdd: Bool { session.preview || !session.quickAddTargets(shell.tv.workspaces).workspaces.isEmpty }
    private func canMove(_ t: CoreTask) -> Bool { session.preview || (!t.locked && session.canEdit(task: t)) }

    private struct CalData {
        var byDay: [String: [CoreTask]] = [:]
        var undated: [CoreTask] = []
    }

    /// The view's tasks: open ones (and finished ones when Status or Completed shows them) on their days; the undated open
    /// ones in the tray.
    private func data() -> CalData {
        let tv = shell.tv
        let done = model.done(tv, session)
        let shown: [CoreTask]
        switch tv.status {
        case .done: shown = done
        case .any: shown = model.list + done
        case .open: shown = tv.showCompleted ? model.list + done : model.list
        }
        var d = CalData()
        var seen: Set<String> = []
        for t in shown where !t.locked && seen.insert(t.id).inserted {
            if let day = t.dueDate {
                d.byDay[day, default: []].append(t)
            } else if !session.isDone(t) {
                d.undated.append(t)
            }
        }
        for key in d.byDay.keys {
            d.byDay[key]?.sort { a, b in
                if a.dueTime != b.dueTime { return (a.dueTime ?? "99") < (b.dueTime ?? "99") }
                if a.priority != b.priority { return a.priority < b.priority }
                return a.title < b.title
            }
        }
        d.undated.sort { $0.priority != $1.priority ? $0.priority < $1.priority : $0.title < $1.title }
        return d
    }

    var body: some View {
        let p = theme.chrome
        let d = data()
        let tv = shell.tv
        let cursor = tv.calCursor
        let days = tv.calMonth ? CalDates.monthGrid(cursor) : (0..<7).map { CalDates.add(CalDates.weekStart(cursor), days: $0) }
        VStack(alignment: .leading, spacing: 0) {
            header(p, cursor)
            if phone {
                VStack(alignment: .leading, spacing: 16) {
                    grid(p, days, d.byDay)
                    tray(p, d.undated)
                }
            } else {
                HStack(alignment: .top, spacing: 16) {
                    grid(p, days, d.byDay).frame(maxWidth: .infinity)
                    tray(p, d.undated).frame(width: 190)
                }
            }
            Text(hint).font(.web(12.5)).foregroundStyle(p.textMuted.color).padding(.top, 14)
                .accessibilityIdentifier("calendar-hint")
        }
        .padding(.top, 20)
    }

    private var hint: String {
        if phone { return shell.tv.calMonth ? L10n.appleTasksCalendarHintMonth : L10n.appleTasksCalendarHintTouch }
        #if os(macOS)
        return L10n.appleTasksCalendarHintPointer
        #else
        return L10n.appleTasksCalendarHintPad
        #endif
    }

    // MARK: Heading

    private func header(_ p: Palette, _ cursor: String) -> some View {
        let tv = shell.tv
        let title = tv.calMonth ? CalDates.monthTitle(cursor) : CalDates.weekTitle(cursor)
        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text(title).font(.web(phone ? 20 : 18, 700)).tracking(-0.36).foregroundStyle(p.text.color).lineLimit(1).minimumScaleFactor(0.8)
                Spacer(minLength: 0)
                if phone {
                    Button { tv.calCursor = SessionModel.todayString } label: {
                        Text(L10n.appleTasksCalendarToday).font(.web(13.5, 500)).foregroundStyle(p.text.color)
                            .padding(.horizontal, 10).frame(height: 30)
                            .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                            .shadowSm(p)
                    }
                    .buttonStyle(.plain)
                    Button { tv.calCursor = CalDates.step(cursor, month: tv.calMonth, -1) } label: {
                        Icon("chevron-left", 18, p.text2.color).frame(width: 40, height: 40)
                    }
                    .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
                    .help(tv.calMonth ? L10n.calendarPreviousMonth : L10n.calendarPreviousWeek)
                    .accessibilityLabel(tv.calMonth ? L10n.calendarPreviousMonth : L10n.calendarPreviousWeek)
                    Button { tv.calCursor = CalDates.step(cursor, month: tv.calMonth, 1) } label: {
                        Icon("chevron-right", 18, p.text2.color).frame(width: 40, height: 40)
                    }
                    .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
                    .help(tv.calMonth ? L10n.calendarNextMonth : L10n.calendarNextWeek)
                    .accessibilityLabel(tv.calMonth ? L10n.calendarNextMonth : L10n.calendarNextWeek)
                }
            }
            if phone {
                HStack(spacing: 8) {
                    Spacer(minLength: 0)
                    segmented(p, [L10n.appleTasksCalendarMonth, L10n.appleTasksCalendarWeek], selected: tv.calMonth ? 0 : 1) { tv.calMonth = $0 == 0 }
                }
            }
        }
        .padding(.bottom, 14)
    }

    private func segmented(_ p: Palette, _ labels: [String], selected: Int, _ pick: @escaping (Int) -> Void) -> some View {
        HStack(spacing: 2) {
            ForEach(Array(labels.enumerated()), id: \.offset) { i, label in
                Button { pick(i) } label: {
                    Text(label).font(.web(13.5, 500)).foregroundStyle(p.text.color)
                        .padding(.horizontal, 12).frame(height: 30)
                        .background(i == selected ? p.bgElevated.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        .shadow(color: i == selected ? Color.black.opacity(0.08) : .clear, radius: 1, x: 0, y: 1)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2)
        .background(p.bgHover.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    // MARK: Days

    @ViewBuilder
    private func grid(_ p: Palette, _ days: [String], _ byDay: [String: [CoreTask]]) -> some View {
        if phone && !shell.tv.calMonth {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(days, id: \.self) { day in weekRow(p, day, byDay[day] ?? []) }
            }
        } else {
            monthOrWeek(p, days, byDay)
        }
    }

    private func monthOrWeek(_ p: Palette, _ days: [String], _ byDay: [String: [CoreTask]]) -> some View {
        let today = SessionModel.todayString
        let monthView = shell.tv.calMonth
        let rowH: CGFloat = monthView ? (phone ? 78 : 112) : 320
        let month = CalDates.month(shell.tv.calCursor)
        return VStack(spacing: 0) {
            HStack(spacing: 0) {
                ForEach(0..<7, id: \.self) { i in
                    HStack(spacing: 6) {
                        Text(CalDates.weekdayShort(i)).font(.web(12, 600)).foregroundStyle(p.textMuted.color)
                        if !monthView, days.indices.contains(i) {
                            let isToday = days[i] == today
                            Text("\(CalDates.day(days[i]))").font(.web(12, 600))
                                .foregroundStyle(isToday ? Color.white : p.textMuted.color)
                                .padding(.horizontal, isToday ? 6 : 0)
                                .background(isToday ? p.accentSolid.color : Color.clear, in: Capsule())
                        }
                    }
                    .padding(.horizontal, 8).padding(.vertical, 6)
                    .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
                }
            }
            VStack(spacing: 0) {
                ForEach(0..<(days.count / 7), id: \.self) { row in
                    HStack(spacing: 0) {
                        ForEach(0..<7, id: \.self) { col in
                            let day = days[row * 7 + col]
                            cell(p, day, byDay[day] ?? [], today: today, out: monthView && CalDates.month(day) != month, height: rowH)
                        }
                    }
                }
            }
            .overlay(alignment: .top) { Rectangle().fill(p.border.color).frame(height: 1) }
            .overlay(alignment: .leading) { Rectangle().fill(p.border.color).frame(width: 1) }
        }
    }

    private func cell(_ p: Palette, _ day: String, _ items: [CoreTask], today: String, out: Bool, height: CGFloat) -> some View {
        let tv = shell.tv
        let limit = tv.calMonth ? (phone ? 2 : 4) : 99
        let isToday = day == today
        return VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 0) {
                if tv.calMonth {
                    Text("\(CalDates.day(day))").font(.web(12.5, 600))
                        .foregroundStyle(isToday ? Color.white : (out ? p.textMuted.color : p.text.color))
                        .padding(.horizontal, isToday ? 7 : 0)
                        .background(isToday ? p.accentSolid.color : Color.clear, in: Capsule())
                }
                Spacer(minLength: 0)
                // The web's `.cal-add`: a + that shows while the pointer is over the day (a phone's Week has its own: weekRow).
                if canAdd && !phone {
                    Button { shell.openQuickAdd(session, due: day) } label: {
                        Icon("plus", 13, p.textMuted.color).frame(width: 22, height: 20)
                    }
                    .buttonStyle(PressStyle(radius: 5, pressed: p.bgPressed.color))
                    .opacity(hoverDay == day ? 1 : 0)
                    .help(L10n.calendarAddTask).accessibilityLabel(L10n.calendarAddTask)
                }
            }
            .padding(.horizontal, 4).padding(.top, 2)
            ForEach(items.prefix(limit), id: \.id) { t in chip(p, t, day: day, full: !tv.calMonth) }
            if items.count > limit {
                Button { tv.calCursor = day; tv.calMonth = false } label: {
                    Text("+\(items.count - limit) more").font(.web(12)).foregroundStyle(p.textMuted.color).padding(.horizontal, 6)
                }
                .buttonStyle(.plain)
            }
            Spacer(minLength: 0)
        }
        .padding(4)
        .frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .frame(height: height)
        .background(dropDay == day ? p.accentSoft.color : (out ? p.bgSubtle.color : Color.clear))
        .overlay(alignment: .trailing) { Rectangle().fill(p.border.color).frame(width: 1) }
        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
        .clipped()
        .contentShape(Rectangle())
        .onHover { inside in if inside { hoverDay = day } else if hoverDay == day { hoverDay = nil } }
        .onTapGesture(count: 2) { if canAdd && !phone { shell.openQuickAdd(session, due: day) } }
        .onTapGesture {
            if phone {
                if tv.calMonth {
                    tv.calCursor = day
                    tv.calMonth = false
                } else if canAdd {
                    shell.openQuickAdd(session, due: day)
                }
            }
        }
        .dropDestination(for: String.self) { ids, _ in drop(ids, day: day) } isTargeted: { on in
            if on { dropDay = day } else if dropDay == day { dropDay = nil }
        }
    }

    /// One day of the phone's Week: its label with +, then its tasks full width.
    private func weekRow(_ p: Palette, _ day: String, _ items: [CoreTask]) -> some View {
        let isToday = day == SessionModel.todayString
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 0) {
                Text(CalDates.dayLabel(day)).font(.web(13.5, 650)).foregroundStyle(isToday ? p.accent.color : p.text.color)
                Spacer(minLength: 0)
                if canAdd {
                    Button { shell.openQuickAdd(session, due: day) } label: {
                        Icon("plus", 16, p.textMuted.color).frame(width: 36, height: 30)
                    }
                    .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                    .help(L10n.calendarAddTask).accessibilityLabel(L10n.calendarAddTask)
                }
            }
            ForEach(items, id: \.id) { t in chip(p, t, day: day, full: true) }
        }
        .padding(8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(dropDay == day ? p.accentSoft.color : Color.clear)
        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
        .dropDestination(for: String.self) { ids, _ in drop(ids, day: day) } isTargeted: { on in
            if on { dropDay = day } else if dropDay == day { dropDay = nil }
        }
    }

    /// A task in a day (`.cal-task`): a bar in the priority colour on its left, the time, the title; red when overdue.
    private func chip(_ p: Palette, _ t: CoreTask, day: String, full: Bool) -> some View {
        let done = session.isDone(t)
        let late = !done && !day.isEmpty && day < SessionModel.todayString
        let bar = t.priority < 4 ? priorityColor(t.priority, p) : p.textMuted
        let size: CGFloat = phone && !full ? 10.5 : (full && phone ? 13.5 : 12)
        return HStack(spacing: 4) {
            if let time = t.dueTime {
                Text(Due.clock(time)).font(.web(size, 600)).foregroundStyle(p.text2.color)
            }
            Text(t.title.isEmpty ? L10n.appleTasksCalendarUntitled : t.title).font(.web(size)).strikethrough(done)
                .foregroundStyle(done ? p.textMuted.color : (late ? p.danger.color : p.text.color))
        }
        .lineLimit(1)
        .padding(.horizontal, phone && !full ? 3 : 6).padding(.vertical, full && phone ? 7 : 2)
        .padding(.leading, 3)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(p.bgHover.color)
        .overlay(alignment: .leading) { Rectangle().fill(bar.color).frame(width: phone && !full ? 2 : 3) }
        .clipShape(RoundedRectangle(cornerRadius: 5, style: .continuous))
        .contentShape(Rectangle())
        .onTapGesture { shell.openTask(t.id) }
        // The keyboard reaches a chip too (the web's role=button, tabIndex 0): Return or Space opens it.
        .focusable()
        .onKeyPress(keys: [.return, .space]) { _ in shell.openTask(t.id); return .handled }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityAction { shell.openTask(t.id) }
        .help(t.title)
        .modifier(CalDrag(id: t.id, on: canMove(t)))
    }

    // MARK: No date

    private func tray(_ p: Palette, _ undated: [CoreTask]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Text(L10n.tasksCalendarUndated).font(.web(13.5, 650)).foregroundStyle(p.text.color)
                Text(undated.isEmpty ? "" : "\(undated.count)").font(.web(12, 500)).foregroundStyle(p.textMuted.color)
            }
            .padding(.bottom, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
            ForEach(undated, id: \.id) { t in chip(p, t, day: "", full: true) }
            if undated.isEmpty {
                Text(L10n.appleTasksCalendarDropHint).font(.web(12.5)).foregroundStyle(p.textMuted.color)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(dropDay == "none" ? p.accentSoft.color : Color.clear, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(dropDay == "none" ? p.accent.color : p.border.color, lineWidth: 1))
        .accessibilityLabel(L10n.appleTasksCalendarTrayLabel)
        .dropDestination(for: String.self) { ids, _ in drop(ids, day: nil) } isTargeted: { on in
            if on { dropDay = "none" } else if dropDay == "none" { dropDay = nil }
        }
    }

    /// A dragged task id landed on a day (set its due date) or on the tray (clear date and time).
    private func drop(_ ids: [String], day: String?) -> Bool {
        dropDay = nil
        guard let id = ids.first, let t = session.shownTasks.first(where: { $0.id == id }), canMove(t), t.dueDate != day else { return false }
        if let day {
            session.update(id, TaskChanges(dueDate: day)) { shell.say($0) }
        } else {
            session.update(id, TaskChanges(clearDueDate: true, clearDueTime: true)) { shell.say($0) }
        }
        return true
    }
}

/// The Tasks panel's small month while the view shows as a calendar (the web's CalendarPanel moved into the Tasks panel):
/// jump to a day; a dot on the days that have open tasks of the selected workspaces.
struct CalendarMiniMonth: View {
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    /// The first of the month shown (follows the big calendar when it moves).
    @State private var shown = ""
    let theme = Theme.shared

    private func first(_ day: String) -> String { String(day.prefix(8)) + "01" }

    var body: some View {
        let p = theme.chrome
        let tv = shell.tv
        let cursor = tv.calCursor
        let month = shown.isEmpty ? first(cursor) : shown
        let monthIndex = CalDates.month(month)
        let today = SessionModel.todayString
        let busy = Set(session.scopedTasks(tv.workspaces).filter { !session.isDone($0) && !$0.locked }.compactMap { $0.dueDate })
        let narrow = ["M", "T", "W", "T", "F", "S", "S"]
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 2) {
                Text(Due.format(CalDates.date(month), "MMMM yyyy")).font(.web(13.5, 600)).foregroundStyle(p.text.color)
                Spacer(minLength: 0)
                Button { shown = CalDates.step(month, month: true, -1) } label: {
                    Icon("chevron-left", 15, p.text2.color).frame(width: 28, height: 28)
                }
                .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                .help(L10n.calendarPreviousMonth).accessibilityLabel(L10n.calendarPreviousMonth)
                Button { shown = CalDates.step(month, month: true, 1) } label: {
                    Icon("chevron-right", 15, p.text2.color).frame(width: 28, height: 28)
                }
                .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                .help(L10n.calendarNextMonth).accessibilityLabel(L10n.calendarNextMonth)
            }
            .padding(.leading, 4)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 7), spacing: 2) {
                ForEach(0..<7, id: \.self) { i in
                    Text(narrow[i]).font(.web(10.5, 600)).foregroundStyle(p.textMuted.color).padding(.vertical, 2)
                }
                ForEach(CalDates.monthGrid(month), id: \.self) { d in
                    let selected = d == cursor
                    let out = CalDates.month(d) != monthIndex
                    Button { tv.calCursor = d } label: {
                        Text("\(CalDates.day(d))").font(.web(12, selected ? 600 : (d == today ? 700 : 400))).monospacedDigit()
                            .foregroundStyle(selected ? Color.white : (d == today ? p.accent.color : (out ? p.textMuted.color : p.text2.color)))
                            .frame(maxWidth: .infinity).frame(height: 24)
                            .background(selected ? p.accentSolid.color : Color.clear, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                            .overlay(alignment: .bottom) {
                                if busy.contains(d) {
                                    Circle().fill(selected ? Color.white : (out ? p.textMuted.color : p.text2.color)).opacity(0.6)
                                        .frame(width: 4, height: 4).padding(.bottom, 3)
                                }
                            }
                    }
                    .buttonStyle(PressStyle(radius: 7, pressed: p.bgPressed.color))
                }
            }
        }
        .onChange(of: tv.calCursor) { _, c in shown = first(c) }
    }
}

/// The Tasks ribbon's calendar groups (SectionRibbons.tsx's CalendarRibbon, now part of the Tasks ribbon): Navigate (Today,
/// previous, next) and Week | Month.
struct CalendarRibbonGroups: View {
    let m: RibbonMetrics
    @Environment(Shell.self) private var shell

    var body: some View {
        let tv = shell.tv
        let today = SessionModel.todayString
        RibbonGroup(label: L10n.appleTasksCalendarNavigate, m: m) {
            RibbonButton(icon: "calendar-days", m: m, help: L10n.appleTasksCalendarGoToday, enabled: tv.calCursor != today, text: L10n.appleTasksCalendarToday) {
                tv.calCursor = today
            }
            RibbonButton(icon: "chevron-left", m: m, help: tv.calMonth ? L10n.calendarPreviousMonth : L10n.calendarPreviousWeek) {
                tv.calCursor = CalDates.step(tv.calCursor, month: tv.calMonth, -1)
            }
            RibbonButton(icon: "chevron-right", m: m, help: tv.calMonth ? L10n.calendarNextMonth : L10n.calendarNextWeek) {
                tv.calCursor = CalDates.step(tv.calCursor, month: tv.calMonth, 1)
            }
        }
        RibbonSeparator(m: m)
        RibbonGroup(label: L10n.appleTasksCalendarSpan, m: m) {
            RibbonButton(icon: "calendar-range", m: m, help: L10n.appleTasksCalendarWeek, pressed: !tv.calMonth, text: L10n.appleTasksCalendarWeek) { tv.calMonth = false }
            RibbonButton(icon: "calendar-days", m: m, help: L10n.appleTasksCalendarMonth, pressed: tv.calMonth, text: L10n.appleTasksCalendarMonth) { tv.calMonth = true }
        }
    }
}

/// List | Calendar (the web's PresentationToggle): a segmented control beside the Tasks view's title (Mac, iPad); the phone
/// has one icon button in its heading instead (`PresentationIconButton`).
struct PresentationToggle: View {
    let palette: Palette
    @Environment(Shell.self) private var shell

    var body: some View {
        let p = palette
        HStack(spacing: 2) {
            segment(p, .list, "list-checks", L10n.tasksPresentationList)
            segment(p, .calendar, "calendar-days", L10n.tasksPresentationCalendar)
        }
        .padding(2)
        .background(p.bgHover.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(L10n.tasksPresentationToggle)
    }

    private func segment(_ p: Palette, _ show: TaskPresentation, _ icon: String, _ label: String) -> some View {
        let on = shell.tv.presentation == show
        return Button { shell.tv.presentation = show } label: {
            HStack(spacing: 5) {
                Icon(icon, 14, (on ? p.text : p.text2).color)
                Text(label).font(.web(12.5, 500)).foregroundStyle((on ? p.text : p.text2).color)
            }
            .padding(.horizontal, 9).frame(height: 24)
            .background(on ? p.bgElevated.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .shadow(color: on ? Color.black.opacity(0.08) : .clear, radius: 1, x: 0, y: 1)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(show == .calendar ? L10n.appleTasksPresentationCalendarHint : L10n.appleTasksPresentationShowList)
        .accessibilityAddTraits(on ? .isSelected : [])
        .accessibilityIdentifier("pres-" + show.rawValue)
    }
}

/// The phone's List | Calendar: one icon button that switches to the other.
struct PresentationIconButton: View {
    let palette: Palette
    @Environment(Shell.self) private var shell

    var body: some View {
        let toCalendar = shell.tv.presentation == .list
        Button { shell.tv.presentation = toCalendar ? .calendar : .list } label: {
            Icon(toCalendar ? "calendar-days" : "list-checks", 19, palette.text2.color).frame(width: 40, height: 40)
        }
        .buttonStyle(PressStyle(radius: 8, pressed: palette.bgPressed.color))
        .accessibilityLabel(toCalendar ? L10n.appleTasksPresentationShowCalendar : L10n.appleTasksPresentationShowList)
        .accessibilityIdentifier("pres-toggle-icon")
    }
}

/// The web's `<select class="input input-sm">` with its label (`.select-label`): 13 pt, 28 high, 1 pt border, radius 8,
/// an arrow at the right; tapping it opens the options as a menu.
struct SelectMenu<Content: View>: View {
    let palette: Palette
    let label: String?
    let value: String
    @ViewBuilder let content: () -> Content
    @Environment(\.phoneLayout) private var phone

    var body: some View {
        let p = palette
        HStack(spacing: 6) {
            if let label { Text(label).font(.web(13)).foregroundStyle(p.text2.color) }
            Menu {
                content()
            } label: {
                HStack(spacing: 6) {
                    Text(value).font(.web(phone ? 16 : 13)).foregroundStyle(p.text.color).lineLimit(1)
                    Spacer(minLength: 0)
                    Icon("chevron-down", 12, p.text2.color)
                }
                .padding(.horizontal, 8)
                .frame(minWidth: 86, minHeight: phone ? 34 : 28, maxHeight: phone ? 34 : 28)
                .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
            }
            .selectMenuStyle()
            .fixedSize()
        }
    }
}

private extension View {
    /// A menu whose label is drawn as given, on the Mac too.
    @ViewBuilder func selectMenuStyle() -> some View {
        #if os(macOS)
        self.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
        #else
        self.menuStyle(.borderlessButton).menuIndicator(.hidden)
        #endif
    }
}

/// A calendar chip is dragged only when its task may be changed (its own workspace's rights).
private struct CalDrag: ViewModifier {
    let id: String
    let on: Bool

    @ViewBuilder
    func body(content: Content) -> some View {
        if on { content.draggable(id) } else { content }
    }
}
