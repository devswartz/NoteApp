import NotiveloCore
import SwiftUI

// Settings > Workspaces (unified workspaces; the web's src/pages/settings/Workspaces.tsx, screens
// docs/design/screens/settings-workspaces*.png and settings-workspace-detail*.png). The bottom-left workspace switcher is
// gone; everything it reached is here: the list (new, import, default, leave) and, per workspace, People, Teams, Tags,
// Notebooks (owners/admins), General, Activity and Trash. The per-workspace panels read `session.workspaceId`, so opening a
// workspace's detail makes it the open workspace (`focusWorkspace`).

private func roleLabel(_ role: String) -> String {
    role.prefix(1).uppercased() + role.dropFirst()
}

/// A bordered button like the settings cards' (`SettingsButton` is private to WorkspaceSettings.swift).
private struct WSButton: View {
    let title: String
    var icon: String?
    var primary = false
    let action: () -> Void
    @Environment(\.phoneLayout) private var phone
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let fg = primary ? Color.white : p.text.color
        Button(action: action) {
            HStack(spacing: 6) {
                if let icon { Icon(icon, 15, fg) }
                Text(title).font(.web(14, 500)).foregroundStyle(fg)
            }
            .padding(.horizontal, 12).frame(height: phone ? 44 : 32)
            .background(primary ? p.accentSolid.color : p.bgElevated.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(primary ? Color.clear : p.border.color, lineWidth: 1))
        }
        .buttonStyle(.plain)
    }
}

struct WorkspacesSettings: View {
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        if let detail = shell.wsDetail {
            WorkspaceDetailSettings(requested: detail)
        } else {
            WorkspaceListSettings()
        }
    }
}

// MARK: List

private struct WorkspaceListSettings: View {
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                WSButton(title: "New workspace", icon: "plus", primary: true) {
                    shell.openSheet(.workspaceDialog(.newWorkspace), session, "New workspace")
                }
                Spacer(minLength: 0)
            }
            .padding(.bottom, 16)
            list(p)
            footer(p).padding(.top, 4).padding(.bottom, 20)
            // "Import from export…" makes a new workspace from an exported .zip (the backup card's import, without export).
            WorkspaceBackupCard(admin: false)
        }
        // Icons, colours and the order may have changed on another device.
        .onAppear { session.loadWorkspaceLooks() }
    }

    private func list(_ p: Palette) -> some View {
        let all = session.shownWorkspaces
        return VStack(spacing: 0) {
            ForEach(Array(all.enumerated()), id: \.element.id) { i, ws in
                if i > 0 { Rectangle().fill(p.border.color).frame(height: 1) }
                WorkspaceListRow(workspace: ws)
            }
        }
        .background(p.bgElevated.color, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).stroke(p.border.color, lineWidth: 1))
        .padding(.bottom, 12)
    }

    private func footer(_ p: Palette) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Notebooks and tasks from every workspace show up together. The default workspace is where new notebooks and tasks go unless you pick another one. Quiet hours and reminders are in Notifications.")
                .font(.web(13)).foregroundStyle(p.textMuted.color).fixedSize(horizontal: false, vertical: true)
            Button { shell.settingsSection = "notifications" } label: {
                Text("Open Notifications").font(.web(13, 500)).foregroundStyle(p.accent.color)
                    .frame(minHeight: phone ? 44 : 22)
            }
            .buttonStyle(.plain)
        }
    }
}

private struct WorkspaceListRow: View {
    let workspace: Workspace
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone
    let theme = Theme.shared

    private var notebookCount: Int {
        session.notebookGroups.first { $0.workspace.id == workspace.id }?.notebooks.count ?? 0
    }

    private var isDefault: Bool {
        (session.preview ? session.shownWorkspaces.first?.id : session.defaultWorkspaceId) == workspace.id
    }

    var body: some View {
        let p = theme.chrome
        HStack(spacing: 12) {
            Button { open() } label: { info(p) }
                .buttonStyle(.plain)
            defaultRadio(p)
            moreMenu(p)
            Button { open() } label: { Icon("chevron-right", 16, p.textMuted.color).frame(width: 28, height: phone ? 44 : 32) }
                .buttonStyle(.plain)
                .accessibilityLabel("Open \(workspace.name)")
        }
        .padding(.horizontal, 16).padding(.vertical, phone ? 8 : 10)
    }

    private func info(_ p: Palette) -> some View {
        HStack(spacing: 12) {
            WorkspaceIcon(workspace.id, 30, p)
            VStack(alignment: .leading, spacing: 2) {
                Text(workspace.name).font(.web(14, 600)).foregroundStyle(p.text.color).lineLimit(1)
                Text("\(roleLabel(workspace.role)) \u{00B7} \(notebookCount) notebook\(notebookCount == 1 ? "" : "s")")
                    .font(.web(12.5)).foregroundStyle(p.textMuted.color).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }

    private func defaultRadio(_ p: Palette) -> some View {
        let on = isDefault
        return Button {
            if session.preview { shell.notYet("Choosing the default workspace") } else { session.setDefaultWorkspace(workspace.id) }
        } label: {
            HStack(spacing: 6) {
                ZStack {
                    Circle().stroke(on ? p.accent.color : p.border.color, lineWidth: 1.5).frame(width: 15, height: 15)
                    if on { Circle().fill(p.accent.color).frame(width: 8, height: 8) }
                }
                Text("Default").font(.web(13)).foregroundStyle(p.text2.color)
            }
            .frame(minHeight: phone ? 44 : 28)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(on ? "Default workspace" : "Make default")
    }

    private func moreMenu(_ p: Palette) -> some View {
        let ids = session.shownWorkspaces.map(\.id)
        let index = ids.firstIndex(of: workspace.id) ?? -1
        return Menu {
            Button("Activity") { openDetail(tab: "activity") }
            Button("Trash") {
                focus()
                shell.openSheet(.trash, session, "Trash")
            }
            // Your own order, as the web's row menu: after Trash, only where the row can move.
            if ids.count > 1 { Divider() }
            if WorkspaceIconRules.canMoveUp(index: index, count: ids.count) { Button(L10n.workspacesMoveUp) { move(ids, -1) } }
            if WorkspaceIconRules.canMoveDown(index: index, count: ids.count) { Button(L10n.workspacesMoveDown) { move(ids, 1) } }
            if ids.count > 1 && workspace.role != "owner" { Divider() }
            if workspace.role != "owner" {
                Button("Leave workspace", role: .destructive) {
                    focus()
                    shell.openSheet(.workspaceDialog(.leaveWorkspace), session, "Leaving a workspace")
                }
            }
        } label: {
            Icon("ellipsis", 16, p.text2.color).frame(width: 32, height: phone ? 44 : 32).contentShape(Rectangle())
        }
        .menuStyle(.borderlessButton)
        .menuIndicator(.hidden)
        .fixedSize()
        .accessibilityLabel("More for \(workspace.name)")
    }

    /// One place up or down in your own order: kept on this device at once and saved with the account.
    private func move(_ ids: [String], _ delta: Int32) {
        if session.preview { shell.notYet("Reordering workspaces"); return }
        guard let next = workspaceOrderMoved(ids: ids, id: workspace.id, delta: delta) else { return }
        session.call({ try $0.setWorkspaceOrder(ids: next) }) { result in
            switch result {
            case let .success(v): WorkspaceLookStore.shared.set(v)
            case let .failure(e):
                // The order is on this device already; only the account's copy is behind.
                if !(e is CancellationError) { shell.say(SessionModel.plainMessage(e)) }
            }
            session.showWorkspaceOrder()
        }
    }

    private func focus() {
        if !session.preview { session.focusWorkspace(workspace.id) }
    }

    private func open() { openDetail(tab: "people") }

    private func openDetail(tab: String) {
        focus()
        shell.wsTab = tab
        shell.wsDetail = workspace.id
    }
}

// MARK: Detail

private struct WorkspaceDetailSettings: View {
    /// The workspace asked for ("" = the open one).
    let requested: String
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone
    let theme = Theme.shared

    private static let tabs: [(id: String, title: String, icon: String)] = [
        ("people", "People", "users"), ("teams", "Teams", "users-round"), ("tags", "Tags", "tag"),
        ("notebooks", "Notebooks", "book-open"), ("general", "General", "settings"),
    ]

    private var wsId: String? {
        if session.preview { return session.shownWorkspace?.id }
        return requested.isEmpty ? session.workspaceId : requested
    }

    private var workspace: Workspace? {
        session.shownWorkspaces.first { $0.id == wsId } ?? session.shownWorkspace
    }

    var body: some View {
        let p = theme.chrome
        VStack(alignment: .leading, spacing: 0) {
            back(p)
            header(p)
            if shell.wsTab == "activity" {
                activityHead(p)
                ActivitySettings().id("activity-\(wsId ?? "")")
            } else {
                tabBar(p)
                content
            }
        }
        .onAppear(perform: focus)
        .onChange(of: requested) { focus() }
    }

    private func focus() {
        guard !session.preview, let id = wsId else { return }
        session.focusWorkspace(id)
    }

    private func back(_ p: Palette) -> some View {
        Button { shell.wsDetail = nil } label: {
            HStack(spacing: 2) {
                Icon("chevron-left", 16, p.accent.color)
                Text("Workspaces").font(.web(14, 500)).foregroundStyle(p.accent.color)
            }
            .frame(height: phone ? 44 : 28)
        }
        .buttonStyle(.plain)
        .padding(.bottom, 12)
    }

    private func header(_ p: Palette) -> some View {
        let name = workspace?.name ?? "Workspace"
        let titles = VStack(alignment: .leading, spacing: 2) {
            Text(name).font(.web(phone ? 22 : 20, 700)).tracking(-0.4).foregroundStyle(p.text.color).lineLimit(1)
            Text(roleLabel(workspace?.role ?? "member")).font(.web(13)).foregroundStyle(p.textMuted.color)
        }
        return VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                if let id = workspace?.id { WorkspaceIcon(id, 44, p) } else { WorkspaceIcon(icon: nil, color: nil, 44, p) }
                titles
                Spacer(minLength: 0)
                if !phone { actions }
            }
            if phone { HStack(spacing: 8) { actions } }
        }
        .padding(.bottom, 18)
    }

    @ViewBuilder private var actions: some View {
        WSButton(title: "Activity", icon: "activity") { shell.wsTab = "activity" }
        WSButton(title: "Trash", icon: "trash") { shell.openSheet(.trash, session, "Trash") }
    }

    private func activityHead(_ p: Palette) -> some View {
        HStack(spacing: 8) {
            Button { shell.wsTab = "people" } label: {
                HStack(spacing: 4) {
                    Icon("chevron-left", 14, p.accent.color)
                    Text("People, Teams, Tags…").font(.web(13, 500)).foregroundStyle(p.accent.color)
                }
                .frame(height: phone ? 44 : 28)
            }
            .buttonStyle(.plain)
            Spacer(minLength: 0)
        }
        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
        .padding(.bottom, 16)
    }

    private func tabBar(_ p: Palette) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 4) {
                ForEach(0..<Self.tabs.count, id: \.self) { i in
                    tabButton(Self.tabs[i].id, Self.tabs[i].title, Self.tabs[i].icon, p)
                }
            }
        }
        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
        .padding(.bottom, 20)
    }

    private func tabButton(_ id: String, _ title: String, _ icon: String, _ p: Palette) -> some View {
        let active = shell.wsTab == id
        let color = (active ? p.text : p.textMuted).color
        return Button { shell.wsTab = id } label: {
            HStack(spacing: 6) {
                Icon(icon, 15, color)
                Text(title).font(.web(14, active ? 600 : 500)).foregroundStyle(color)
            }
            .padding(.horizontal, 12).frame(height: phone ? 44 : 38)
            .overlay(alignment: .bottom) {
                Rectangle().fill(active ? p.accent.color : Color.clear).frame(height: 2)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private var content: some View {
        let key = wsId ?? ""
        switch shell.wsTab {
        case "teams": TeamsSettings().id("teams-\(key)")
        case "tags": TagsSettings().id("tags-\(key)")
        case "notebooks": WorkspaceNotebooksAdmin(workspace: workspace).id("notebooks-\(key)")
        case "general": VStack(alignment: .leading, spacing: 0) { WorkspaceGeneralSettings() }.id("general-\(key)")
        default: MembersCard(width: 0, listHeight: 360, embedded: true).id("people-\(key)")
        }
    }
}

// MARK: Notebooks (owners and admins)

/// Every notebook of the workspace with its owner and who has access (never content), and "Take over" for one nobody can
/// manage any more (docs/design/screens/notebook-access-admin.png).
private struct WorkspaceNotebooksAdmin: View {
    let workspace: Workspace?
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone
    @State private var list: [UWAdminNotebook] = []
    @State private var loaded = false
    @State private var error: String?
    @State private var busy: String?
    let theme = Theme.shared

    private var admin: Bool { session.preview || ["owner", "admin"].contains(workspace?.role ?? "") }

    var body: some View {
        let p = theme.chrome
        SettingsCard(title: "Notebooks", detail: "Every notebook in this workspace, its owner and who has access. Owners and admins see names and access only, never what is inside.") {
            VStack(alignment: .leading, spacing: 0) {
                if !admin {
                    SheetNote(text: "Only owners and admins see every notebook here.")
                } else {
                    if let error { SheetNote(text: error, danger: true).padding(.bottom, 8) }
                    if loaded && list.isEmpty {
                        Text("No notebooks yet.").font(.web(14)).foregroundStyle(p.textMuted.color)
                    }
                    ForEach(list) { nb in row(nb, p) }
                }
            }
        }
        .onAppear(perform: load)
    }

    private func row(_ nb: UWAdminNotebook, _ p: Palette) -> some View {
        let managed = nb.grants.contains { $0.role == .manage }
        return HStack(alignment: .center, spacing: 10) {
            LetterTile(letter: nb.name, fill: AnyShapeStyle(PlatformColor(css: nb.color).color), size: 22, radius: 6, fontSize: 11)
            VStack(alignment: .leading, spacing: 2) {
                Text(nb.name).font(.web(14, 500)).foregroundStyle(p.text.color).lineLimit(1)
                Text("Owner: \(ownerName(nb))").font(.web(12.5)).foregroundStyle(p.textMuted.color).lineLimit(1)
                Text(access(nb)).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 8)
            if !managed {
                WSButton(title: busy == nb.id ? "Working…" : "Take over") { takeOver(nb) }
                    .disabled(busy != nil)
            }
        }
        .padding(.vertical, phone ? 10 : 8)
        .overlay(alignment: .top) { Rectangle().fill(p.border.color).frame(height: 1) }
    }

    private func ownerName(_ nb: UWAdminNotebook) -> String {
        if nb.mine { return "you" }
        return session.member(nb.createdBy)?.name ?? "someone"
    }

    private func access(_ nb: UWAdminNotebook) -> String {
        if nb.grants.isEmpty { return "No one has access" }
        return nb.grants.map { g -> String in
            let who: String
            switch g.kind {
            case .workspace: who = "Everyone"
            case .team: who = g.name ?? session.teams.first(where: { $0.id == g.principalId })?.name ?? "A Team"
            case .user: who = g.principalId == session.user?.id ? "You" : (g.name ?? session.member(g.principalId)?.name ?? "Someone")
            }
            return "\(who) \u{00B7} \(g.role.label)"
        }.joined(separator: ", ")
    }

    private func load() {
        guard !session.preview, admin, let ws = workspace else {
            loaded = true
            return
        }
        let me = session.user?.id
        session.call({ try $0.uwAdminNotebooks(ws, me: me) }) { result in
            loaded = true
            switch result {
            case let .success(items):
                list = items
                error = nil
            case let .failure(e):
                if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
            }
        }
    }

    private func takeOver(_ nb: UWAdminNotebook) {
        guard busy == nil else { return }
        busy = nb.id
        let id = nb.id
        session.call({ try $0.uwTakeOver(id) }) { result in
            busy = nil
            switch result {
            case .success:
                shell.say("You can now manage “\(nb.name)”.")
                load()
            case let .failure(e):
                if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
            }
        }
    }
}
