import NotiveloCore
import SwiftUI

/// Quick add (src/components/QuickAdd.tsx, LOOK.md 4.12): one line of natural language ("Review proposal tomorrow 3pm
/// p1 @alex every week"), read by the core's `parseQuickAdd`, then the task is made with `createTaskWith`, the way the
/// web does: `@name` and `+team` are looked up (kept in the title when nobody matches), `#tags` are found or made
/// (`createTag`), and the assignee defaults to you.
struct QuickAddSeed: Equatable {
    /// The page the task is written on (the page's Task button), if any.
    var pageId: String?
    /// A day to start from (the Calendar's + on a day).
    var dueDate: String?
    /// Words to start with (the search palette's "Create task …").
    var text = ""
}

struct QuickAddCard: View {
    let seed: QuickAddSeed
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone
    @State private var text = ""
    @State private var desc = ""
    @State private var busy = false
    /// Due date and priority picked from the chips take precedence over what the line says.
    @State private var dueOverride: String?
    @State private var dueCleared = false
    @State private var priorityOverride: UInt8?
    /// The assignee picked from its chip (`.some(nil)`: Unassigned), the team picked, and tags ticked (names), over the line's.
    @State private var assigneeOverride: String??
    @State private var teamOverride: String??
    @State private var tagPicks: [String] = []
    @State private var pickingDate = false
    /// A standalone task's workspace when picked here (else: the single workspace chip on, or the default workspace).
    @State private var wsPick: String?
    /// Who sees a standalone task: you and the assignee (the default), a Team, or everyone in the workspace.
    @State private var audience: UWAudience = .private
    @State private var audienceTeam: String?
    @FocusState private var focused: Bool
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let q = parseQuickAdd(text: text, today: SessionModel.todayString)
        let due = finalDue(q)
        let priority = priorityOverride ?? q.priority ?? 4
        let me = session.shownUser
        let people = session.members(in: target).isEmpty ? session.members : session.members(in: target)
        let teamList = session.teams(in: target)
        let mentioned: WorkspaceMember? = q.assignee.flatMap { m in
            resolveMember(mention: m, members: people, me: me?.id ?? "").flatMap { id in people.first { $0.id == id } }
        }
        let typedTeam: String? = audience == .team ? audienceTeam : (teamOverride ?? q.team.flatMap { t in resolveTeam(text: t, teams: teamList) })
        let teamName: String? = typedTeam.flatMap { id in teamList.first { $0.id == id }?.name }
        let pageTitle = seed.pageId.flatMap { id in session.shownTree?.pages.first { $0.id == id }?.title }
        let ready = !q.title.trimmingCharacters(in: .whitespaces).isEmpty && !busy
        VStack(alignment: .leading, spacing: 0) {
            TextField("", text: $text,
                      prompt: Text(phone ? "e.g. Call Sam tomorrow 3pm p1" : "e.g. Review proposal tomorrow 3pm p1 @alex every week")
                          .foregroundStyle(p.textPlaceholder.color))
                .font(.web(17, 500))
                .foregroundStyle(p.text.color)
                .tint(p.accent.color)
                .focused($focused)
                .submitLabel(.done)
                .onSubmit { if ready { submit(q, keepOpen: false) } }
                .frame(minHeight: 31)
            TextField("", text: $desc,
                      prompt: Text("Description").foregroundStyle(p.textPlaceholder.color),
                      axis: .vertical)
                .font(.web(14))
                .foregroundStyle(p.text2.color)
                .tint(p.accent.color)
                .lineLimit(1...5)
                .padding(.top, 2).padding(.bottom, 8)
            FlowLayout(spacing: 6, lineSpacing: 6) {
                dueChip(due, time: q.dueTime, p)
                priorityChip(priority, p)
                assigneeChip(mentioned: mentioned, me: me, people: people, typed: q.assignee != nil, p)
                teamChip(teamName, teamList, p)
                tagsChip(q.tags, p)
                if let rule = q.recurrence {
                    chip("repeat", describeRecurrence(rule: rule, dueDate: due), active: true, p)
                }
                if let pageTitle {
                    chip("file-text", pageTitle.isEmpty ? "Untitled" : pageTitle, active: false, p)
                } else if !session.preview {
                    // Several workspaces it could go to (the Tasks filter's, or every one when none is picked): pick here.
                    if session.quickAddTargets(shell.tv.workspaces).workspaces.count > 1 { workspaceChip(p) }
                    audienceChip(teamList, p)
                }
            }
            .padding(.bottom, 12)
            HStack(spacing: 8) {
                Spacer(minLength: 0)
                Button { shell.sheet = nil } label: {
                    Text("Cancel").font(.web(14, 500)).foregroundStyle(p.text.color)
                        .padding(.horizontal, 12).frame(height: phone ? 44 : 32)
                        .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
                }
                .buttonStyle(.plain)
                Button { submit(q, keepOpen: false) } label: {
                    Text("Add task").font(.web(14, 500)).foregroundStyle(.white)
                        .padding(.horizontal, 12).frame(height: phone ? 44 : 32)
                        .background(p.accentSolid.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
                .disabled(!ready)
                .opacity(ready ? 1 : 0.5)
            }
            .overlay(alignment: .leading) {
                if !phone {
                    Text(L10n.quickAddKeyHint).font(.web(12)).foregroundStyle(p.textMuted.color)
                }
            }
            .padding(.top, 12)
            .overlay(alignment: .top) { Rectangle().fill(p.border.color).frame(height: 1) }
        }
        .padding(.horizontal, 16).padding(.top, 14).padding(.bottom, 12)
        .frame(width: width, alignment: .leading)
        .background(p.bgElevated.color, in: cardShape)
        .overlay(cardShape.stroke(p.border.color, lineWidth: 1))
        .shadowLg(p)
        .background {
            // Command-Return adds the task and keeps the dialog for the next one.
            Button("") { if ready { submit(q, keepOpen: true) } }
                .keyboardShortcut(.return, modifiers: .command).opacity(0).accessibilityHidden(true)
        }
        // No keyboard in the look shots (it would cover the dialog).
        .onAppear { text = seed.text; focused = LookData.state == nil }
    }

    /// The web's dialog (radius 14), or on the phone a bottom sheet (radius 16 on top).
    private var cardShape: UnevenRoundedRectangle {
        let top: CGFloat = phone ? 16 : 14
        let bottom: CGFloat = phone ? 0 : 14
        return UnevenRoundedRectangle(cornerRadii: .init(topLeading: top, bottomLeading: bottom, bottomTrailing: bottom, topTrailing: top), style: .continuous)
    }

    private func finalDue(_ q: QuickAddResult) -> String? {
        if dueCleared { return nil }
        return dueOverride ?? q.dueDate ?? seed.dueDate
    }

    // MARK: Chips

    private func chipLabel(_ icon: String, _ label: String, active: Bool, _ p: Palette, color: Color? = nil) -> some View {
        HStack(spacing: 6) {
            Icon(icon, 13, color ?? (active ? p.accent.color : p.text2.color))
            Text(label).font(.web(12.5, 500)).foregroundStyle(active ? p.accent.color : p.text2.color).lineLimit(1)
        }
        .padding(.horizontal, phone ? 14 : 9).frame(height: phone ? 44 : 28)
        .background(active ? p.accentSoft.color : p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(active ? Color.clear : p.border.color, lineWidth: 1))
    }

    private func chip(_ icon: String, _ label: String, active: Bool, _ p: Palette) -> some View {
        chipLabel(icon, label, active: active, p)
    }

    private func dueChip(_ due: String?, time: String?, _ p: Palette) -> some View {
        let label = due.flatMap { Due.words($0, time: time) } ?? "Due date"
        let cal = Calendar.current
        let today = cal.startOfDay(for: Date())
        let nextMonday = cal.nextDate(after: today, matching: DateComponents(weekday: 2), matchingPolicy: .nextTime) ?? today
        return Menu {
            Button("Today") { setDue(SessionModel.dayString(today)) }
            Button("Tomorrow") { setDue(SessionModel.dayString(cal.date(byAdding: .day, value: 1, to: today) ?? today)) }
            Button(L10n.quickAddThisWeekend) { setDue(SessionModel.dayString(Self.weekend(today))) }
            Button("Next week") { setDue(SessionModel.dayString(nextMonday)) }
            Button(L10n.quickAddPickDate) { pickingDate = true }
            Divider()
            Button("No date") { dueCleared = true; dueOverride = nil }
        } label: {
            chipLabel("calendar-days", label, active: due != nil, p)
        }
        .plainMenu()
        .fixedSize()
        .help(L10n.quickAddDueDate)
        .popover(isPresented: $pickingDate) {
            DatePicker("Due date", selection: Binding(
                get: { due.flatMap { Due.date($0) } ?? Date() },
                set: { d in setDue(SessionModel.dayString(d)); pickingDate = false }
            ), displayedComponents: .date)
            .datePickerStyle(.graphical).labelsHidden()
            .padding(12)
        }
    }

    /// This weekend: the coming Saturday (today when it is Saturday or Sunday), as the web DueMenu.
    static func weekend(_ today: Date) -> Date {
        let cal = Calendar.current
        let wd = cal.component(.weekday, from: today)
        if wd == 7 || wd == 1 { return today }
        return cal.date(byAdding: .day, value: 7 - wd, to: today) ?? today
    }

    /// Assignee: Me (the default), a person named with @ in the line, or one picked here; Unassigned.
    private func assigneeChip(mentioned: WorkspaceMember?, me: User?, people: [WorkspaceMember], typed: Bool, _ p: Palette) -> some View {
        let picked: WorkspaceMember? = assigneeOverride.flatMap { id in id.flatMap { i in people.first { $0.id == i } } }
        let unassigned = assigneeOverride == .some(nil) || (assigneeOverride == nil && mentioned == nil && typed)
        let who = picked ?? (assigneeOverride == nil ? mentioned : nil)
        return Menu {
            if let me { Button(L10n.taskViewMe) { assigneeOverride = .some(me.id) } }
            Button(L10n.taskViewUnassigned) { assigneeOverride = .some(nil) }
            Divider()
            ForEach(people.filter { $0.id != me?.id }, id: \.id) { m in
                Button(m.name) { assigneeOverride = .some(m.id) }
            }
        } label: {
            if let who, who.id != me?.id {
                chipLabel("user-round", who.name, active: true, p)
            } else if unassigned {
                chipLabel("user-round", "Unassigned", active: false, p)
            } else {
                HStack(spacing: 6) {
                    AvatarView(name: me?.name ?? "Me", color: PlatformColor(css: me?.color ?? "#5B5BD6"), size: 14)
                    Text(L10n.taskViewMe).font(.web(12.5, 500)).foregroundStyle(p.text2.color)
                }
                .padding(.horizontal, phone ? 14 : 9).frame(height: phone ? 44 : 28)
                .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
            }
        }
        .plainMenu()
        .fixedSize()
        .help(L10n.quickAddAssignee).accessibilityLabel(L10n.quickAddAssignee)
    }

    private func teamChip(_ name: String?, _ teams: [TaskTeam], _ p: Palette) -> some View {
        Menu {
            Button(L10n.quickAddNoTeam) {
                teamOverride = .some(nil)
                if audience == .team { audience = .private; audienceTeam = nil }
            }
            ForEach(teams, id: \.id) { t in
                Button(t.name) {
                    teamOverride = .some(t.id)
                    if audience == .team { audienceTeam = t.id }
                }
            }
        } label: {
            chipLabel("users", name ?? "Team", active: name != nil, p)
        }
        .plainMenu()
        .fixedSize()
        .disabled(teams.isEmpty)
        .help(L10n.quickAddTeam).accessibilityLabel(L10n.quickAddTeam)
    }

    private func tagsChip(_ typed: [String], _ p: Palette) -> some View {
        let all = Self.mergedTags(typed, tagPicks)
        return Menu {
            ForEach(session.tags(in: target), id: \.id) { t in
                let on = all.contains { $0.caseInsensitiveCompare(t.name) == .orderedSame }
                Button {
                    if on { tagPicks.removeAll { $0.caseInsensitiveCompare(t.name) == .orderedSame } } else { tagPicks.append(t.name) }
                } label: {
                    if on { Label(t.name, systemImage: "checkmark") } else { Text(t.name) }
                }
            }
        } label: {
            chipLabel("tag", all.isEmpty ? "Tags" : all.joined(separator: ", "), active: !all.isEmpty, p)
        }
        .plainMenu()
        .fixedSize()
        .disabled(session.tags(in: target).isEmpty)
        .help(L10n.quickAddTags).accessibilityLabel(L10n.quickAddTags)
    }

    /// The line's #tags, then the ones ticked in the chip's menu (no repeats).
    static func mergedTags(_ typed: [String], _ picked: [String]) -> [String] {
        var out: [String] = []
        for t in typed + picked where !out.contains(where: { $0.caseInsensitiveCompare(t) == .orderedSame }) { out.append(t) }
        return out
    }

    private func setDue(_ day: String) {
        dueCleared = false
        dueOverride = day
    }

    private func priorityChip(_ priority: UInt8, _ p: Palette) -> some View {
        Menu {
            ForEach([UInt8(1), 2, 3, 4], id: \.self) { n in
                Button(n == 4 ? "No priority" : "Priority \(n)") { priorityOverride = n }
            }
        } label: {
            chipLabel("flag", priority < 4 ? "P\(priority)" : "Priority", active: priority < 4, p,
                      color: priority < 4 ? priorityColor(priority, p).color : nil)
        }
        .plainMenu()
        .fixedSize()
        .help(L10n.quickAddPriority)
    }

    // MARK: Workspace and audience (standalone tasks)

    /// Where the task goes (§4 quick-add): the page's workspace; else the one picked here; else the single selected workspace
    /// of the Tasks filter, the last used, the default (`quickAddTargets`; never a workspace the person can only view).
    private var target: String? {
        if let page = seed.pageId { return session.workspaceOf(page: page) ?? session.workspaceId }
        if let wsPick { return wsPick }
        return session.quickAddTargets(shell.tv.workspaces).start ?? session.defaultWorkspaceId ?? session.workspaceId
    }

    private func workspaceChip(_ p: Palette) -> some View {
        let name = session.workspaceNamed(target)?.name ?? "Workspace"
        return Menu {
            SwiftUI.Section(L10n.tasksQuickAddWorkspace) {
                ForEach(session.quickAddTargets(shell.tv.workspaces).workspaces, id: \.id) { ws in
                    Button {
                        wsPick = ws.id
                        if audience == .team { audience = .private; audienceTeam = nil }
                    } label: {
                        if ws.id == target { Label(ws.name, systemImage: "checkmark") } else { Text(ws.name) }
                    }
                }
            }
        } label: {
            chipLabel("building-complex", L10n.tasksQuickAddWorkspace + " " + name, active: wsPick != nil, p)
        }
        .plainMenu()
        .help(L10n.quickAddWorkspace).accessibilityLabel(L10n.tasksQuickAddWorkspace + " " + name)
    }

    private func audienceLabel(_ teams: [TaskTeam]) -> (icon: String, text: String) {
        switch audience {
        case .private: return ("lock", "Only me and the assignee")
        case .team: return ("users-round", teams.first { $0.id == audienceTeam }?.name ?? "Team")
        case .workspace: return ("globe", "Everyone in \(session.workspaceNamed(target)?.name ?? "the workspace")")
        }
    }

    private func audienceChip(_ teams: [TaskTeam], _ p: Palette) -> some View {
        let label = audienceLabel(teams)
        return Menu {
            Button { audience = .private; audienceTeam = nil } label: { Label("Only me and the assignee", systemImage: "lock") }
            if !teams.isEmpty {
                SwiftUI.Section("Team") {
                    ForEach(teams, id: \.id) { t in
                        Button { audience = .team; audienceTeam = t.id } label: { Label(t.name, systemImage: "person.2") }
                    }
                }
            }
            Button { audience = .workspace; audienceTeam = nil } label: {
                Label("Everyone in \(session.workspaceNamed(target)?.name ?? "the workspace")", systemImage: "globe")
            }
        } label: {
            chipLabel(label.icon, label.text, active: audience != .private, p)
        }
        .plainMenu()
        .help(L10n.quickAddWhoSeesIt).accessibilityLabel("Who sees it: \(label.text)")
    }

    // MARK: Adding

    private func submit(_ q: QuickAddResult, keepOpen: Bool) {
        var title = q.title
        let me = session.shownUser?.id
        var assignee = me
        let people = session.members(in: target).isEmpty ? session.members : session.members(in: target)
        if let mention = q.assignee {
            if let id = resolveMember(mention: mention, members: people, me: me ?? "") {
                assignee = id
            } else {
                title += " @" + mention
            }
        }
        if let picked = assigneeOverride { assignee = picked }
        var teamId: String?
        if let picked = teamOverride {
            teamId = picked
        } else if let t = q.team {
            if let id = resolveTeam(text: t, teams: session.teams(in: target)) { teamId = id } else { title += " +" + t }
        }
        if audience == .team, let team = audienceTeam { teamId = team }
        title = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !title.isEmpty else { return }
        // The web's convenience: a time with no day is today.
        var due = finalDue(q)
        if due == nil, q.dueTime != nil { due = SessionModel.todayString }
        let fields = SessionModel.NewTaskFields(
            title: title, description: desc.trimmingCharacters(in: .whitespacesAndNewlines), priority: priorityOverride ?? q.priority ?? 4,
            dueDate: due, dueTime: dueCleared ? nil : q.dueTime, recurrence: q.recurrence, assigneeId: assignee, teamId: teamId,
            tagNames: Self.mergedTags(q.tags, tagPicks), pageId: seed.pageId, workspaceId: target, audience: audience)
        busy = true
        let ws = target
        session.addTask(fields) { error in
            busy = false
            if let error {
                shell.say(error)
                return
            }
            if seed.pageId == nil { session.rememberQuickAddWorkspace(ws) }
            shell.say("Task added")
            if keepOpen {
                text = ""
                desc = ""
                dueOverride = nil
                dueCleared = false
                priorityOverride = nil
                assigneeOverride = nil
                teamOverride = nil
                tagPicks = []
                focused = true
            } else {
                shell.sheet = nil
            }
        }
    }
}

extension SessionModel {
    /// What a quick-add line (or the Calendar's + on a day) makes.
    struct NewTaskFields {
        var title: String
        var description = ""
        var priority: UInt8 = 4
        var dueDate: String?
        var dueTime: String?
        var recurrence: TaskRecurrence?
        var assigneeId: String?
        var teamId: String?
        var tagNames: [String] = []
        var pageId: String?
        /// The workspace it goes to (nil: the page's, else the open one).
        var workspaceId: String?
        /// Who sees it when it is on no page (unified workspaces; default: you and the assignee).
        var audience: UWAudience = .private
    }

    /// Make a task (`Core.createTaskWith`; missing tags are made first with `createTag`). Offline the core keeps it and
    /// sends it later. `done` gets nil, or the message when it was refused.
    func addTask(_ f: NewTaskFields, done: @escaping (String?) -> Void) {
        guard !preview else {
            done("Tasks can’t be added in the preview.")
            return
        }
        guard let ws = f.workspaceId ?? workspaceOf(page: f.pageId) ?? workspaceId else {
            done("Pick a workspace first.")
            return
        }
        call({ (core: Core) throws -> CoreTask in
            var tagIds: [String] = []
            for name in f.tagNames { tagIds.append(try core.createTag(workspaceId: ws, name: name, color: nil).id) }
            let input = NewTaskInput(
                id: nil, title: f.title, pageId: f.pageId, parentId: nil, done: false,
                description: f.description.isEmpty ? nil : f.description, priority: f.priority,
                dueDate: f.dueDate, dueTime: f.dueTime, recurrence: f.recurrence, reminderAt: nil,
                assigneeId: f.assigneeId, teamId: f.teamId, tagIds: tagIds.isEmpty ? nil : tagIds)
            // Tasks on a page follow the page; a standalone task gets its audience.
            if f.pageId != nil { return try core.createTaskWith(workspaceId: ws, task: input) }
            return try core.uwCreateTask(ws, input, audience: f.audience)
        }) { result in
            switch result {
            case let .success(created):
                self.appendTask(created)
                self.scheduleTaskRefresh()
                done(nil)
            case let .failure(e):
                if e is CancellationError { done("Couldn’t add the task.") } else { done(CoreBridge.message(e)) }
            }
        }
    }
}

extension View {
    /// A menu whose label is drawn as given (the chips, the bulk bar's buttons), on the Mac too: no system bezel, no chevron.
    @ViewBuilder func plainMenu() -> some View {
        #if os(macOS)
        self.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
        #else
        self.menuStyle(.borderlessButton).menuIndicator(.hidden)
        #endif
    }
}
