import NotiveloCore
import SwiftUI

// The task views' controls: the ribbon's menus (iPad, Mac) and the phone's filter sheets and chips, the Team view, and the
// rows of grouped tasks. The state is `TaskViewState` (`shell.tv`); the web's are src/pages/tasks/*.

/// The Tasks ribbon's menus: Group, Sort, and the filter kinds. On the phone the same cards open as bottom sheets.
struct TaskFilterMenu: View {
    let menu: Shell.Menu
    let palette: Palette
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    private var list: Shell.TaskList? {
        if case let .tasks(l) = shell.route { return l }
        return nil
    }

    private func toggle<T: Hashable>(_ set: inout Set<T>, _ v: T) {
        if set.contains(v) { set.remove(v) } else { set.insert(v) }
    }

    /// The kind a menu filters, when it has an Is / Is not switch (its ticks turn into red crosses).
    private var negatedKind: TaskFilterKind? {
        switch menu {
        case .taskAssignee: return list == .upcoming ? nil : .assignee
        case .taskAssignedBy: return .assignedBy
        case .taskTeam: return .team
        case .taskPriority: return .priority
        case .taskNotebook: return .notebook
        case .taskSection: return .section
        default: return nil
        }
    }

    var body: some View {
        content.environment(\.tickNegated, negatedKind.map { shell.tv.negated.contains($0) } ?? false)
    }

    @ViewBuilder
    private var content: some View {
        let p = palette
        let tv = shell.tv
        switch menu {
        case .taskGroup:
            let options: [TaskGrouping] = list == .my ? [.due, .note, .priority] : TaskGrouping.allCases
            MenuCard(palette: p, width: 200) {
                ForEach(options, id: \.self) { g in
                    MenuItem(palette: p, title: g.label, checked: (list == .my ? tv.myGroup : tv.group) == g) {
                        if list == .my { tv.myGroup = g } else { tv.group = g }
                        if g == .team { session.loadAllDetails() }
                        shell.menu = nil
                    }
                }
            }
        case .taskSort:
            MenuCard(palette: p, width: 200) {
                // All tasks has every sort; the other lists their day order or Manual (TaskOrder.swift).
                let l = list ?? .all
                let now = TaskOrder.shared.sort(l, shell, session)
                ForEach(TaskOrder.choices(l), id: \.self) { s in
                    MenuItem(palette: p, title: s.label, checked: now == s) {
                        TaskOrder.shared.pick(s, list: l, shell, session)
                        shell.menu = nil
                    }
                }
            }
        case .taskKinds:
            MenuCard(palette: p, width: 240) {
                ForEach(TaskFilterKind.allCases.filter { ($0 != .status || list == .all) && $0 != .page }, id: \.self) { k in
                    MenuItem(palette: p, title: k.label, icon: k.icon, checked: false, trailingChevron: true) { shell.menu = Self.menu(for: k) }
                }
            }
        case .taskStatus:
            MenuCard(palette: p, width: 200) {
                ForEach(TaskStatusFilter.allCases, id: \.self) { s in
                    MenuItem(palette: p, title: s.label, checked: tv.status == s) {
                        tv.status = s
                        shell.menu = nil
                    }
                }
            }
        case .taskAssignee:
            MenuCard(palette: p, width: 220, maxHeight: 380) {
                if list == .upcoming {
                    MenuItem(palette: p, title: "Me", checked: !tv.upcomingEveryone) { tv.upcomingEveryone = false; shell.menu = nil }
                    MenuItem(palette: p, title: "Everyone", checked: tv.upcomingEveryone) { tv.upcomingEveryone = true; shell.menu = nil }
                } else {
                    let everyone = Set(["me", "others", "unassigned"] + session.members.map { $0.id })
                    modeSwitch(p, .assignee)
                    if everyone.count > Self.searchAbove { FilterSearchField(palette: p, text: Bindable(tv).filterQuery) }
                    bulk(p, count: tv.assignee.count, not: tv.negated.contains(.assignee), allOn: everyone.isSubset(of: tv.assignee),
                         all: { tv.assignee = tv.assignee.union(everyone) }, clear: { tv.assignee = [] })
                    if searching(everyone.count) {
                        assigneeSearch(p, tv)
                    } else {
                        MenuItem(palette: p, title: "Me", checked: tv.assignee.contains("me")) { toggle(&tv.assignee, "me") }
                        MenuItem(palette: p, title: "Someone else", checked: tv.assignee.contains("others")) { toggle(&tv.assignee, "others") }
                        MenuItem(palette: p, title: "Unassigned", icon: "user-minus", checked: tv.assignee.contains("unassigned")) { toggle(&tv.assignee, "unassigned") }
                        assigneeGroups(p, tv)
                    }
                    remove(.assignee, p)
                }
            }
            .onDisappear { tv.filterQuery = "" }
        case .taskAssignedBy:
            MenuCard(palette: p, width: 220, maxHeight: 380) {
                modeSwitch(p, .assignedBy)
                MenuItem(palette: p, title: "Me", checked: tv.assignedBy.contains("me")) { toggle(&tv.assignedBy, "me") }
                ForEach(session.members, id: \.id) { m in
                    MenuItem(palette: p, title: m.name, dot: m.color, checked: tv.assignedBy.contains(m.id)) { toggle(&tv.assignedBy, m.id) }
                }
                remove(.assignedBy, p)
            }
        case .taskTags:
            MenuCard(palette: p, width: 220, maxHeight: 380) {
                if session.tags.isEmpty {
                    Text("Nothing to pick yet.").font(.web(12.5)).foregroundStyle(p.textMuted.color).padding(.horizontal, 10).padding(.vertical, 8)
                }
                if session.tags.count > 1 {
                    let every = Set(session.tags.map { $0.id })
                    if every.count > Self.searchAbove { FilterSearchField(palette: p, text: Bindable(tv).filterQuery) }
                    bulk(p, count: tv.tags.count, allOn: every.isSubset(of: tv.tags), all: { tv.tags = tv.tags.union(every) }, clear: { tv.tags = [] })
                }
                let tagQuery = searching(session.tags.count) ? query : ""
                ForEach(session.tags.filter { tagQuery.isEmpty || $0.name.lowercased().contains(tagQuery) }, id: \.id) { t in
                    MenuItem(palette: p, title: t.name, dot: t.color, checked: tv.tags.contains(t.id)) { toggle(&tv.tags, t.id) }
                }
                if !tagQuery.isEmpty, !session.tags.contains(where: { $0.name.lowercased().contains(tagQuery) }) { noMatch(p) }
                remove(.tags, p)
            }
            .onDisappear { tv.filterQuery = "" }
        case .taskNoTags:
            MenuCard(palette: p, width: 220, maxHeight: 380) {
                if session.tags.isEmpty {
                    Text("Nothing to pick yet.").font(.web(12.5)).foregroundStyle(p.textMuted.color).padding(.horizontal, 10).padding(.vertical, 8)
                }
                let every = Set(session.tags.map { $0.id })
                if every.count > Self.searchAbove { FilterSearchField(palette: p, text: Bindable(tv).filterQuery) }
                if every.count > 1 { bulk(p, count: tv.noTags.count, allOn: every.isSubset(of: tv.noTags), all: { tv.noTags = tv.noTags.union(every) }, clear: { tv.noTags = [] }) }
                let tagQuery = searching(every.count) ? query : ""
                ForEach(session.tags.filter { tagQuery.isEmpty || $0.name.lowercased().contains(tagQuery) }, id: \.id) { t in
                    MenuItem(palette: p, title: t.name, dot: t.color, checked: tv.noTags.contains(t.id)) { toggle(&tv.noTags, t.id) }
                }
                if !tagQuery.isEmpty, !session.tags.contains(where: { $0.name.lowercased().contains(tagQuery) }) { noMatch(p) }
                remove(.noTags, p)
            }
            .onDisappear { tv.filterQuery = "" }
        case .taskNotebook:
            MenuCard(palette: p, width: 220, maxHeight: 380) {
                let books = session.shownTree.map { TreeIndex($0).notebooks } ?? []
                let every = Set(books.map { $0.id })
                modeSwitch(p, .notebook)
                if every.count > Self.searchAbove { FilterSearchField(palette: p, text: Bindable(tv).filterQuery) }
                bulk(p, count: tv.notebooks.count, not: tv.negated.contains(.notebook), allOn: every.isSubset(of: tv.notebooks),
                     all: { tv.notebooks = tv.notebooks.union(every) }, clear: { tv.notebooks = [] })
                let bookQuery = searching(every.count) ? query : ""
                ForEach(books.filter { bookQuery.isEmpty || $0.name.lowercased().contains(bookQuery) }, id: \.id) { nb in
                    MenuItem(palette: p, title: nb.name, checked: tv.notebooks.contains(nb.id)) { toggle(&tv.notebooks, nb.id) }
                }
                if books.isEmpty || (!bookQuery.isEmpty && !books.contains(where: { $0.name.lowercased().contains(bookQuery) })) { noMatch(p) }
                remove(.notebook, p)
            }
            .onDisappear { tv.filterQuery = "" }
        case .taskSection:
            MenuCard(palette: p, width: 240, maxHeight: 380) {
                sectionMenu(p, tv)
            }
            .onDisappear { tv.filterQuery = "" }
        case .taskTeam:
            MenuCard(palette: p, width: 240, maxHeight: 380) {
                if session.teams.isEmpty {
                    Text("No teams yet. Owners and admins add them in Settings → Teams.").font(.web(12.5)).foregroundStyle(p.textMuted.color)
                        .padding(.horizontal, 10).padding(.vertical, 8).frame(width: 216, alignment: .leading)
                } else {
                    // "No team" is an option like the others, so the web's Select all ticks it too (FilterChips `pickable`).
                    let every = Set(session.teams.map { $0.id } + ["none"])
                    let teamQuery = searching(every.count) ? query : ""
                    modeSwitch(p, .team)
                    if every.count > Self.searchAbove { FilterSearchField(palette: p, text: Bindable(tv).filterQuery) }
                    bulk(p, count: tv.teams.count, not: tv.negated.contains(.team), allOn: every.isSubset(of: tv.teams),
                         all: { tv.teams = tv.teams.union(every); session.loadAllDetails() }, clear: { tv.teams = [] })
                    let shownTeams = orderedTeams(session.teams).filter { teamQuery.isEmpty || teamLabel($0.team, session.teams).lowercased().contains(teamQuery) }
                    ForEach(shownTeams) { entry in
                        MenuItem(palette: p, title: teamLabel(entry.team, session.teams), hint: entry.team.memberIds.isEmpty || !teamQuery.isEmpty ? nil : String(entry.team.memberIds.count),
                                 dot: entry.team.color, checked: tv.teams.contains(entry.team.id)) {
                            toggle(&tv.teams, entry.team.id)
                            session.loadAllDetails()
                        }
                    }
                    if teamQuery.isEmpty || "no team".contains(teamQuery) {
                        MenuItem(palette: p, title: "No team", checked: tv.teams.contains("none")) {
                            toggle(&tv.teams, "none")
                            session.loadAllDetails()
                        }
                    } else if shownTeams.isEmpty {
                        noMatch(p)
                    }
                }
                // The web shows this once a ticked team has subteams.
                if session.teams.contains(where: { t in t.parentId.map { tv.teams.contains($0) } ?? false }) {
                    MenuSeparator(palette: p)
                    MenuItem(palette: p, title: "Include subteams", checked: tv.includeSubteams) { tv.includeSubteams.toggle() }
                }
                remove(.team, p)
            }
            .onDisappear { tv.filterQuery = "" }
        case .taskPriority:
            MenuCard(palette: p, width: 200) {
                modeSwitch(p, .priority)
                ForEach(1...4, id: \.self) { n in
                    MenuItem(palette: p, title: n == 4 ? "No priority" : "Priority \(n)", icon: "flag", checked: tv.priority.contains(n)) { toggle(&tv.priority, n) }
                }
                remove(.priority, p)
            }
        case .taskMore:
            MenuCard(palette: p, width: 220) {
                MenuLabel(palette: p, text: "Due")
                ForEach(TaskDueFilter.allCases.filter { $0 != .any }, id: \.self) { d in
                    MenuItem(palette: p, title: d.label, checked: tv.due == d) { tv.due = tv.due == d ? .any : d }
                }
                MenuLabel(palette: p, text: "Source")
                modeSwitch(p, .source)
                Group {
                    MenuItem(palette: p, title: "On pages", checked: tv.source.contains("notes")) { toggle(&tv.source, "notes") }
                    MenuItem(palette: p, title: "Standalone", checked: tv.source.contains("standalone")) { toggle(&tv.source, "standalone") }
                }
                .environment(\.tickNegated, tv.negated.contains(.source))
                MenuSeparator(palette: p)
                MenuItem(palette: p, title: "Assigned by", icon: "user", checked: tv.isOn(.assignedBy), trailingChevron: true) { shell.menu = .taskAssignedBy }
                MenuItem(palette: p, title: "Without tags", icon: "tag", checked: tv.isOn(.noTags), trailingChevron: true) { shell.menu = .taskNoTags }
                MenuItem(palette: p, title: "Notebook", icon: "book-open", checked: tv.isOn(.notebook), trailingChevron: true) { shell.menu = .taskNotebook }
                MenuItem(palette: p, title: "Section", icon: "folder", checked: tv.isOn(.section), trailingChevron: true) { shell.menu = .taskSection }
                if tv.isOn(.due) || tv.isOn(.source) {
                    MenuSeparator(palette: p)
                    MenuItem(palette: p, title: "Remove these filters", icon: "filter-x") {
                        tv.clear(.due)
                        tv.clear(.source)
                        shell.menu = nil
                    }
                }
            }
        default:
            EmptyView()
        }
    }

    /// One section of the Section filter: it, and its place in the notebook.
    private struct SectionRowInfo { let section: CoreSection; let level: Int; let path: String }

    /// The sections of every notebook, nested as in the tree (the web's `sectionsInOrder`).
    private func sectionRows() -> [(Notebook, [SectionRowInfo])] {
        guard let tree = session.shownTree else { return [] }
        let index = TreeIndex(tree)
        func walk(_ nb: Notebook, _ list: [CoreSection], _ level: Int, _ path: [String]) -> [SectionRowInfo] {
            list.flatMap { s -> [SectionRowInfo] in
                let here = path + [s.name]
                return [SectionRowInfo(section: s, level: level, path: ([nb.name] + here).joined(separator: " \u{203A} "))]
                    + walk(nb, index.sections(in: s), level + 1, here)
            }
        }
        return index.notebooks.compactMap { nb in
            let rows = walk(nb, index.sections(in: nb), 0, [])
            return rows.isEmpty ? nil : (nb, rows)
        }
    }

    @ViewBuilder
    private func sectionMenu(_ p: Palette, _ tv: TaskViewState) -> some View {
        let groups = sectionRows()
        let all = groups.flatMap { $0.1 }
        let every = Set(all.map { $0.section.id })
        modeSwitch(p, .section)
        if every.count > Self.searchAbove { FilterSearchField(palette: p, text: Bindable(tv).filterQuery) }
        bulk(p, count: tv.sections.count, not: tv.negated.contains(.section), allOn: every.isSubset(of: tv.sections),
             all: { tv.sections = tv.sections.union(every) }, clear: { tv.sections = [] })
        if searching(every.count) {
            let hits = all.filter { $0.path.lowercased().contains(query) }
            ForEach(hits, id: \.section.id) { r in
                MenuItem(palette: p, title: r.path, checked: tv.sections.contains(r.section.id)) { toggle(&tv.sections, r.section.id) }
            }
            if hits.isEmpty { noMatch(p) }
        } else {
            ForEach(groups, id: \.0.id) { group in
                MenuLabel(palette: p, text: group.0.name)
                ForEach(group.1, id: \.section.id) { r in
                    MenuItem(palette: p, title: r.section.name, checked: tv.sections.contains(r.section.id), indent: CGFloat(r.level) * 12) { toggle(&tv.sections, r.section.id) }
                }
            }
            if groups.isEmpty { noMatch(p) }
        }
        remove(.section, p)
    }

    private func openCounts() -> [String: Int] {
        var open: [String: Int] = [:]
        for t in session.tasks where !t.done {
            if let who = t.assigneeId { open[who, default: 0] += 1 }
        }
        return open
    }

    private func countHint(_ n: Int) -> String? { n > 0 ? String(n) : nil }

    /// Everyone under their team (a heading ticks or clears the team's people), those in no team last, as the web's filter.
    @ViewBuilder
    private func assigneeGroups(_ p: Palette, _ tv: TaskViewState) -> some View {
        let byId = Dictionary(session.members.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        // Open tasks per person (the web's hint on the right; a team heading counts its people's).
        let open = openCounts()
        ForEach(AssigneeGroups.group(teams: session.teams, people: session.members)) { g in
            let headed = !g.name.isEmpty
            if headed {
                let tick = AssigneeGroups.tick(g.all, tv.assignee)
                MenuItem(palette: p, title: g.name, hint: countHint(g.all.reduce(0) { $0 + (open[$1] ?? 0) }), dot: g.color, checked: tick == .all,
                         indent: CGFloat(g.depth) * 12, partial: tick == .some) {
                    tv.assignee = AssigneeGroups.toggled(g.all, tv.assignee)
                }
            }
            ForEach(g.direct, id: \.self) { id in
                if let m = byId[id] {
                    MenuItem(palette: p, title: m.name, hint: countHint(open[m.id] ?? 0), dot: m.color, checked: tv.assignee.contains(m.id),
                             indent: headed ? CGFloat(g.depth + 1) * 12 : 0) { toggle(&tv.assignee, m.id) }
                }
            }
        }
    }

    /// The web shows the search box above 7 options.
    static let searchAbove = 7

    private var query: String { shell.tv.filterQuery.trimmingCharacters(in: .whitespaces).lowercased() }
    private func searching(_ optionCount: Int) -> Bool { optionCount > Self.searchAbove && !query.isEmpty }

    private func modeSwitch(_ p: Palette, _ kind: TaskFilterKind) -> some View {
        FilterModeSwitch(palette: p, isNot: shell.tv.negated.contains(kind)) { shell.tv.setNegated(kind, $0) }
    }

    private func noMatch(_ p: Palette) -> some View {
        Text("No match").font(.web(12.5)).foregroundStyle(p.textMuted.color).padding(.horizontal, 10).padding(.vertical, 8)
    }

    /// A search across the Assignee list: the three fixed choices and the people by name, flat (no team headings).
    @ViewBuilder
    private func assigneeSearch(_ p: Palette, _ tv: TaskViewState) -> some View {
        let q = query
        let fixed = [("me", "Me"), ("others", "Someone else"), ("unassigned", "Unassigned")].filter { $0.1.lowercased().contains(q) }
        // A person's teams are matched too (searching a team lists its people, with the teams in muted text).
        let teamsOf: (String) -> String = { id in session.teams.filter { $0.memberIds.contains(id) }.map { $0.name }.joined(separator: ", ") }
        let people = session.members.filter { "\($0.name) \(teamsOf($0.id))".lowercased().contains(q) }
        ForEach(fixed, id: \.0) { f in
            MenuItem(palette: p, title: f.1, checked: tv.assignee.contains(f.0)) { toggle(&tv.assignee, f.0) }
        }
        ForEach(people, id: \.id) { m in
            // Their teams in muted text, as the web's search shows them.
            MenuItem(palette: p, title: m.name, sub: teamsOf(m.id), dot: m.color, checked: tv.assignee.contains(m.id)) { toggle(&tv.assignee, m.id) }
        }
        if fixed.isEmpty, people.isEmpty { noMatch(p) }
    }

    /// "N selected" with Select all and Clear on top of a many-valued filter list (the web's `fp-bulk`).
    /// Select all is off once every option is ticked, as on the web.
    private func bulk(_ p: Palette, count: Int, not: Bool = false, allOn: Bool, all: @escaping () -> Void, clear: @escaping () -> Void) -> some View {
        HStack(spacing: 10) {
            Text(count > 0 ? "\(count) \(not ? "left out" : "selected")" : "None selected").font(.web(12)).foregroundStyle(p.textMuted.color)
            Spacer(minLength: 0)
            Button("Select all", action: all).buttonStyle(.plain).font(.web(12, 500)).foregroundStyle(p.accent.color).disabled(allOn).opacity(allOn ? 0.4 : 1)
            Button("Clear", action: clear).buttonStyle(.plain).font(.web(12, 500)).foregroundStyle(p.accent.color).disabled(count == 0).opacity(count == 0 ? 0.4 : 1)
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
    }

    @ViewBuilder
    private func remove(_ kind: TaskFilterKind, _ p: Palette) -> some View {
        if shell.tv.isOn(kind) {
            MenuSeparator(palette: p)
            MenuItem(palette: p, title: "Remove \(kind.label) filter", icon: "filter-x") {
                shell.tv.clear(kind)
                shell.menu = nil
            }
        }
    }

    /// The ribbon button a menu opens under (the extra filter kinds hang off the "more" button).
    static func anchor(_ menu: Shell.Menu) -> String {
        switch menu {
        case .taskAssignedBy, .taskNoTags, .taskNotebook, .taskSection: return "rb-taskMore"
        default: return "rb-" + String(describing: menu)
        }
    }

    static func menu(for kind: TaskFilterKind) -> Shell.Menu {
        switch kind {
        case .status: return .taskStatus
        case .assignee: return .taskAssignee
        case .assignedBy: return .taskAssignedBy
        case .tags: return .taskTags
        case .noTags: return .taskNoTags
        case .notebook: return .taskNotebook
        case .section: return .taskSection
        case .team: return .taskTeam
        case .priority: return .taskPriority
        case .due, .source, .page: return .taskMore
        }
    }
}

/// The phone's filter bar (the web's `FilterChips`): "Add filter" and one chip per condition that is on; a chip's x removes it.
struct TaskFilterBar: View {
    let list: Shell.TaskList
    let palette: Palette
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone

    var body: some View {
        let p = palette
        let tv = shell.tv
        let kinds = list == .all ? tv.activeKinds : tv.activeFilters
        FlowLayout(spacing: 6, lineSpacing: 6) {
            Button { shell.menu = .taskKinds } label: {
                HStack(spacing: 6) {
                    Icon("plus", 15, p.text.color)
                    Text("Add filter").font(.web(13.5, 500)).foregroundStyle(p.text.color)
                }
                .padding(.horizontal, 10).frame(height: 28)
                .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                .shadowSm(p)
            }
            .buttonStyle(.plain)
            ForEach(kinds, id: \.self) { k in
                chip(k, p, tv)
            }
        }
    }
}

extension TaskFilterBar {
    /// One condition as the web's `filter-chip`: a capsule with the name in bold, the joiner muted (red for "is not"), the values in the
    /// accent colour (text colour for "is not"), and an x; "is not" chips have a reddish border.
    private func chip(_ k: TaskFilterKind, _ p: Palette, _ tv: TaskViewState) -> some View {
        let parts = tv.chipParts(k, session: session)
        let border = parts.not ? p.danger.withAlphaComponent(0.4) : p.border
        // The web's chip is 28 pt high (x 24 pt wide); 36 pt each on a phone.
        let h: CGFloat = phone ? 36 : 28, xw: CGFloat = phone ? 36 : 24
        return HStack(spacing: 0) {
            // The Page filter has no menu of its own (it comes from a note's "Open in Tasks"): only its x removes it.
            Button { if k != .page { shell.menu = TaskFilterMenu.menu(for: k) } } label: {
                (Text(parts.key).font(.web(12, 600)).foregroundColor(p.text.color)
                    + Text(parts.joiner.isEmpty ? " " : " " + parts.joiner + " ").font(.web(12, parts.not ? 600 : 400)).foregroundColor((parts.not ? p.danger : p.textMuted).color)
                    + Text(parts.value).font(.web(12, 500)).foregroundColor((parts.not ? p.text : p.accent).color))
                    .lineLimit(1)
                    .padding(.leading, 10).padding(.trailing, 4).frame(maxHeight: .infinity)
            }
            .buttonStyle(.plain)
            Button { tv.clear(k) } label: {
                Icon("x", 12, p.textMuted.color).frame(width: xw, height: h)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Remove \(k.label) filter")
        }
        .frame(height: h)
        .background(p.bgElevated.color, in: Capsule())
        .overlay(Capsule().stroke(border.color, lineWidth: 1))
    }
}

/// The line under the heading on iPad and Mac: what is filtered, and Clear filters (the web's `ViewFilterBar`).
struct TaskFilterLine: View {
    let palette: Palette
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        let p = palette
        let tv = shell.tv
        let kinds = tv.activeFilters
        if !kinds.isEmpty {
            HStack(spacing: 8) {
                Text("Filtered by " + kinds.map { tv.summary($0, session: session) }.joined(separator: " · "))
                    .font(.web(13)).foregroundStyle(p.textMuted.color).lineLimit(2)
                Button { tv.clearAll() } label: {
                    Text("Clear filters").font(.web(13, 500)).foregroundStyle(p.text2.color)
                        .padding(.horizontal, 8).frame(height: 24)
                }
                .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                Spacer(minLength: 0)
            }
        }
    }
}

/// The web's `.segmented`: a few choices in one rounded track, the current one raised.
struct SegmentedPick: View {
    let options: [String]
    let selected: Int
    let palette: Palette
    let pick: (Int) -> Void

    var body: some View {
        let p = palette
        HStack(spacing: 2) {
            ForEach(Array(options.enumerated()), id: \.offset) { i, label in
                let active = i == selected
                Button { pick(i) } label: {
                    Text(label).font(.web(13.5, 500)).foregroundStyle(p.text.color)
                        .padding(.horizontal, 12).frame(height: 26)
                        .background(active ? p.bgElevated.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        .shadow(color: active ? Color.black.opacity(0.08) : .clear, radius: 1, x: 0, y: 1)
                }
                .buttonStyle(.plain)
            }
        }
        .padding(2)
        .background(p.bgHover.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .fixedSize()
    }
}

/// Grouped tasks: a heading with its count, the rows, and "Add task" under a day (the web's `TaskGroups`).
struct TaskBlocksView: View {
    let blocks: [TaskBlock]
    var emptyText = ""
    let palette: Palette
    /// The list whose rows can be put in manual order (a grip at the left of each row, Option+↑/↓, Move up / down); nil: not.
    var reorder: Shell.TaskList? = nil
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell
    @Environment(\.phoneLayout) private var phone
    @FocusState private var focusedRow: String?
    /// Parents whose subtasks are shown under them (collapsed by default).
    @State private var openSubs: Set<String> = []
    /// Manual order: the row frames, the drag going on, the row under the pointer (Mac: its grip shows), the grip's menu.
    @State private var rowFrames: [String: CGRect] = [:]
    @State private var drag: TaskRowDrag?
    @GestureState private var dragging = false
    @State private var hovered: String?
    @State private var gripMenu: String?
    @State private var escape = TaskDragEscape()
    static let space = "task-blocks"

    /// Task model: an undated subtask whose parent is in the list shows only under its parent; a dated one also has its own
    /// row in its group, with a "↳ Parent" link (docs/design/task-model.md §2).
    private func visible(_ g: TaskBlock, _ shown: Set<String>) -> [CoreTask] {
        g.tasks.filter { t in !(t.dueDate == nil && (t.parentId.map { shown.contains($0) } ?? false)) }
    }

    var body: some View {
        let p = palette
        let shown = Set(blocks.flatMap { $0.tasks.map(\.id) })
        VStack(alignment: .leading, spacing: 22) {
            ForEach(Array(blocks.enumerated()), id: \.offset) { _, g in
                let rows = visible(g, shown)
                VStack(alignment: .leading, spacing: 0) {
                    if !g.title.isEmpty {
                        HStack(spacing: 8) {
                            Text(g.title).font(.web(13.5, 650)).foregroundStyle(g.overdue ? p.danger.color : p.text.color)
                            Text("\(rows.count)").font(.web(12, 500)).foregroundStyle(p.textMuted.color)
                        }
                        .padding(.top, 8).padding(.bottom, 6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
                    }
                    ForEach(rows, id: \.id) { t in
                        orderable(TaskRowView(task: t), t.id, p)
                        if let pid = t.parentId, let parent = session.shownTasks.first(where: { $0.id == pid }) {
                            parentLink(parent, p)
                        }
                        subtasks(of: t, p)
                    }
                    if g.canAdd {
                        Button { shell.openQuickAdd(session, due: g.dueDate) } label: {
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
            }
        }
        .coordinateSpace(name: Self.space)
        .onPreferenceChange(TaskRowFrames.self) { rowFrames = $0 }
        .overlay(alignment: .topLeading) {
            if let d = drag, !d.cancelled, let r = dropRect(d) { TaskDropLine(rect: r, color: p.accent.color) }
        }
        .onChange(of: dragging) { _, on in
            // A cancelled touch (or a lost drag) drops nothing.
            if !on, drag != nil { endDrag(drop: false) }
        }
        .environment(\.taskRowNav, TaskRowNav(ids: blocks.flatMap { visible($0, shown).map(\.id) }, focus: $focusedRow,
                                               shift: reorder == nil ? nil : { id, delta in stepRow(id, delta) }))
        .onAppear { shell.registerPrintable(blocks) }
        .onChange(of: blocks.map { $0.key + $0.tasks.map(\.id).joined() }) { shell.registerPrintable(blocks) }
    }
}

extension TaskBlocksView {
    /// The shown rows of each group (top-level rows, as the order keeps them).
    var groups: [[String]] {
        let shown = Set(blocks.flatMap { $0.tasks.map(\.id) })
        return blocks.map { visible($0, shown).map(\.id) }
    }

    func stepRow(_ id: String, _ delta: Int) {
        guard let list = reorder else { return }
        TaskOrder.shared.step(id, by: delta, in: groups, list: list, shell, session)
    }

    /// A row with its frame reported and, in a list that can be ordered, its grip and Move up / Move down.
    @ViewBuilder
    func orderable(_ row: TaskRowView, _ id: String, _ p: Palette) -> some View {
        if reorder != nil {
            let place = groups.first { $0.contains(id) }.flatMap { r in r.firstIndex(of: id).map { (i: $0, n: r.count) } }
            let canUp = (place?.i ?? 0) > 0
            let canDown = place.map { $0.i < $0.n - 1 } ?? false
            row
                .background(GeometryReader { geo in Color.clear.preference(key: TaskRowFrames.self, value: [id: geo.frame(in: .named(Self.space))]) })
                .overlay(alignment: .leading) { grip(id, canUp: canUp, canDown: canDown, p) }
                .onHover { on in
                    if on { hovered = id } else if hovered == id { hovered = nil }
                }
                #if os(macOS)
                .contextMenu {
                    Button("Move up") { stepRow(id, -1) }.disabled(!canUp)
                    Button("Move down") { stepRow(id, 1) }.disabled(!canDown)
                }
                #endif
        } else {
            row
        }
    }

    /// The drag grip, in the gutter left of the row: on hover on the Mac, always on touch screens. A drag (6 pt slop) moves
    /// the row; a click or tap opens Move up / Move down.
    func grip(_ id: String, canUp: Bool, canDown: Bool, _ p: Palette) -> some View {
        #if os(macOS)
        let shown = hovered == id || drag?.id == id || gripMenu == id
        #else
        let shown = true
        #endif
        return Icon("grip-vertical", 14, p.textMuted.color)
            .frame(width: phone ? 12 : 16, height: 28)
            .contentShape(Rectangle())
            .opacity(shown ? 1 : 0)
            .offset(x: phone ? 0 : -18)
            .highPriorityGesture(
                DragGesture(minimumDistance: 6, coordinateSpace: .named(Self.space))
                    .updating($dragging) { _, state, _ in state = true }
                    .onChanged { v in dragMoved(id, v.location.y) }
                    .onEnded { _ in endDrag(drop: true) }
            )
            .onTapGesture { gripMenu = id }
            .popover(isPresented: Binding(get: { gripMenu == id }, set: { if !$0 { gripMenu = nil } })) {
                VStack(alignment: .leading, spacing: 2) {
                    MenuItem(palette: p, title: "Move up", icon: "chevron-up", disabled: !canUp) { gripMenu = nil; stepRow(id, -1) }
                    MenuItem(palette: p, title: "Move down", icon: "chevron-down", disabled: !canDown) { gripMenu = nil; stepRow(id, 1) }
                }
                .padding(6).frame(width: 180)
                .presentationCompactAdaptation(.popover)
            }
            .accessibilityLabel("Reorder")
    }

    /// The pointer's height alone picks the gap: the row under it (or the nearest one in the group), its top half the gap
    /// above, its bottom half the gap below.
    func dragMoved(_ id: String, _ y: CGFloat) {
        let g = groups
        guard let gi = g.firstIndex(where: { $0.contains(id) }) else { return }
        if drag == nil {
            drag = TaskRowDrag(id: id, group: gi, gap: nil)
            escape.start { drag?.cancelled = true }
        }
        guard drag?.cancelled == false else { return }
        let rows = g[gi]
        var best: (i: Int, d: CGFloat)?
        for (i, rid) in rows.enumerated() {
            guard let f = rowFrames[rid] else { continue }
            let d = y < f.minY ? f.minY - y : (y > f.maxY ? y - f.maxY : 0)
            if let b = best, b.d <= d { continue }
            best = (i, d)
        }
        guard let b = best, let f = rowFrames[rows[b.i]] else { return }
        drag?.gap = y < f.midY ? b.i : b.i + 1
    }

    func endDrag(drop: Bool) {
        escape.stop()
        guard let d = drag else { return }
        drag = nil
        guard drop, !d.cancelled, let gap = d.gap, let list = reorder else { return }
        TaskOrder.shared.move(d.id, toGap: gap, in: groups, list: list, shell, session)
    }

    /// Where the indicator goes: the top of the row after the gap, or the bottom of the group's last row.
    func dropRect(_ d: TaskRowDrag) -> CGRect? {
        let g = groups
        guard let gap = d.gap, d.group < g.count else { return nil }
        let rows = g[d.group]
        guard !rows.isEmpty, let first = rows.lazy.compactMap({ rowFrames[$0] }).first else { return nil }
        let y: CGFloat
        if gap < rows.count, let f = rowFrames[rows[gap]] {
            y = f.minY
        } else if let f = rowFrames[rows[rows.count - 1]] {
            y = f.maxY
        } else {
            return nil
        }
        return CGRect(x: first.minX, y: y, width: first.width, height: 0)
    }

    /// "↳ Parent task" under a subtask's own row: opens the parent.
    func parentLink(_ parent: CoreTask, _ p: Palette) -> some View {
        Button { shell.openTask(parent.id) } label: {
            HStack(spacing: 4) {
                Icon("corner-down-right", 12, p.textMuted.color)
                Text(parent.title.isEmpty ? "Untitled task" : parent.title).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
            }
            .padding(.leading, 34).padding(.bottom, 6)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Subtask of \(parent.title)")
    }

    /// A parent's open subtasks: "▸ 3 subtasks", and their rows (with their date chips) when opened.
    @ViewBuilder
    func subtasks(of t: CoreTask, _ p: Palette) -> some View {
        let subs = session.shownTasks.filter { $0.parentId == t.id && !session.isDone($0) }
        if !subs.isEmpty {
            let open = openSubs.contains(t.id)
            Button {
                if open { openSubs.remove(t.id) } else { openSubs.insert(t.id) }
            } label: {
                HStack(spacing: 4) {
                    Icon(open ? "chevron-down" : "chevron-right", 12, p.textMuted.color)
                    Text("\(subs.count) subtask\(subs.count == 1 ? "" : "s")").font(.web(12, 500)).foregroundStyle(p.textMuted.color)
                }
                .padding(.leading, 34).padding(.vertical, 4)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if open {
                ForEach(subs, id: \.id) { s in TaskRowView(task: s).padding(.leading, 28) }
            }
        }
    }
}

/// Team: who is working on what (cards per person with their numbers, then their open tasks), or the open tasks by team.
struct TeamTasks: View {
    let palette: Palette
    @Environment(\.phoneLayout) private var phone
    @Environment(SessionModel.self) private var session
    @Environment(Shell.self) private var shell

    var body: some View {
        let p = palette
        let tv = shell.tv
        let hasTeams = !session.teams.isEmpty
        let byTeam = tv.teamByTeam && hasTeams
        VStack(alignment: .leading, spacing: 0) {
            if hasTeams {
                SegmentedPick(options: ["By person", "By team"], selected: byTeam ? 1 : 0, palette: p) { i in
                    tv.teamByTeam = i == 1
                    if i == 1 { session.loadAllDetails() }
                }
                .padding(.top, 16)
            }
            if byTeam { teams(p) } else { people(p) }
        }
        .onAppear { if hasTeams { session.loadAllDetails() } }
    }

    private var open: [CoreTask] { session.shownTasks.filter { !session.isDone($0) && !$0.locked } }

    @ViewBuilder
    private func teams(_ p: Palette) -> some View {
        let blocks = TaskOrder.shared.arranged(TaskViewState.grouped(shell.tv.filter(open, session: session), by: .team, sort: .due, session: session),
                                               list: .team, shell, session)
        if blocks.isEmpty {
            Text("No open tasks.").font(.web(14)).foregroundStyle(p.textMuted.color).frame(maxWidth: .infinity).padding(.vertical, 40)
        } else {
            TaskBlocksView(blocks: blocks, palette: p, reorder: .team).padding(.top, 20)
        }
    }

    private struct Person: Identifiable {
        let id: String
        let member: WorkspaceMember?
        var name: String { member?.name ?? "Unassigned" }
    }

    @ViewBuilder
    private func people(_ p: Palette) -> some View {
        let tv = shell.tv
        let all = session.shownTasks.filter { !$0.locked }
        let weekAgo = Date().addingTimeInterval(-7 * 86400)
        let persons: [Person] = session.members
            .filter { m in m.role != "viewer" || all.contains { $0.assigneeId == m.id } }
            .map { m in Person(id: m.id, member: m) } + [Person(id: "none", member: nil)]
        let assigned: (Person) -> [CoreTask] = { person in all.filter { person.member == nil ? $0.assigneeId == nil : $0.assigneeId == person.id } }
        let stats: (Person) -> (open: Int, overdue: Int, done: Int) = { person in
            let mine = assigned(person)
            let openOnes = mine.filter { !session.isDone($0) }
            let overdue = openOnes.filter { t in t.dueDate != nil && (Due.days(t.dueDate) ?? 0) < 0 }.count
            let done = mine.filter { t in
                guard session.isDone(t), let at = t.completedAt, let d = Due.instant(at) else { return false }
                return d > weekAgo
            }.count
            return (openOnes.count, overdue, done)
        }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: phone ? 150 : 210), spacing: 10)], spacing: 10) {
            ForEach(persons) { person in
                let s = stats(person)
                let total = s.open + s.done
                let active = tv.teamFocus == person.id
                Button { tv.teamFocus = active ? nil : person.id } label: {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(spacing: 8) {
                            AvatarView(name: person.name, color: person.member.map { PlatformColor(css: $0.color) } ?? p.textMuted, size: 28)
                            Text(person.name).font(.web(14, 650)).foregroundStyle(p.text.color).lineLimit(1)
                        }
                        HStack(spacing: 10) {
                            Text("\(s.open) open").font(.web(12.5)).foregroundStyle(p.text2.color)
                            if s.overdue > 0 { Text("\(s.overdue) overdue").font(.web(12.5)).foregroundStyle(p.danger.color) }
                            Text("\(s.done) done this week").font(.web(12.5)).foregroundStyle(p.text2.color).lineLimit(1)
                        }
                        GeometryReader { g in
                            ZStack(alignment: .leading) {
                                Capsule().fill(p.bgHover.color)
                                Capsule().fill(p.success.color).frame(width: total > 0 ? g.size.width * CGFloat(s.done) / CGFloat(total) : 0)
                            }
                        }
                        .frame(height: 4)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(active ? p.accent.color : p.border.color, lineWidth: 1))
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.top, 16)
        VStack(alignment: .leading, spacing: 22) {
            ForEach(persons.filter { tv.teamFocus == nil || tv.teamFocus == $0.id }) { person in
                let rows = TaskViewState.sorted(tv.filter(assigned(person).filter { !session.isDone($0) }, session: session), by: .due)
                if !(tv.teamFocus == nil && rows.isEmpty) {
                    VStack(alignment: .leading, spacing: 0) {
                        HStack(spacing: 8) {
                            Text(person.name).font(.web(13.5, 650)).foregroundStyle(p.text.color)
                            if !rows.isEmpty { Text("\(rows.count)").font(.web(12, 500)).foregroundStyle(p.textMuted.color) }
                        }
                        .padding(.top, 8).padding(.bottom, 6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
                        ForEach(rows, id: \.id) { t in TaskRowView(task: t) }
                        if rows.isEmpty {
                            Text("No open tasks.").font(.web(13)).foregroundStyle(p.textMuted.color).padding(.vertical, 10).padding(.horizontal, 6)
                        }
                    }
                }
            }
        }
        .padding(.top, 20)
    }
}
