import NotiveloCore
import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

// The dialogs that need the server: sharing a page or a notebook, version history, the Trash, and the locked pages' password.
// They look like the tree dialogs (`DialogCard`, `DialogField`, `DialogButton` in Dialogs.swift) and are shown by `DialogLayer`.
// Core calls: pageShares, sharePageWithMember, sharePageByEmail, setPageShareEdit, removePageShare, revokePageInvite,
// the notebook grants (UnifiedAPI.swift: uwNotebookGrants, uwAddGrant, uwRemoveGrant, uwShareCandidates), pageVersions, pageVersion, restoreVersion, trash,
// restoreFromTrash, deleteForever, emptyTrash, setLockedNotesPassword, lockPage, removePageLock.

enum LockMode: Equatable {
    case setPassword
    case changePassword
    case lockPage(String)
    case removeLock(String)
}

enum ShellSheet: Equatable {
    case sharePage(String)
    case shareNotebook(String)
    /// "Move to workspace…" on a notebook (`MoveNotebookWorkspace.swift`).
    case moveNotebookWorkspace(String)
    /// A notebook dropped on a workspace group in the notebook dropdown: the same move flow, already aimed at that workspace
    /// (notebook id, workspace id); its dry run and confirm step still come first.
    case moveNotebookDrop(String, String)
    case history(String)
    case trash
    case lockReset
    case lock(LockMode)
    case quickAdd(QuickAddSeed)
    case members
    /// Join by invite link: the token when a link was opened in the app, nil to paste one.
    case joinInvite(String?)
    /// Settings > Profile > Delete account.
    case deleteAccount
    /// "Send feedback" (`Feedback.swift`).
    case feedback
    /// "Request access" on a page that could not be opened (its id), and the request a notification opens (`AccessRequests.swift`).
    case requestAccess(String)
    case accessRequest(String)
    /// Templates: save the open page as one, a new page from one, a section's default, rename and delete a saved one.
    case saveTemplate(String)
    case newFromTemplate(String)
    case defaultTemplate(String)
    case renameTemplate(String)
    case deleteTemplate(String)
    /// "Available in…" on a saved template: the sections it is offered in.
    case templateScope(String)
    /// Workspace management: new, delete, leave; teams and tags (`WorkspaceDialogs.swift`).
    case workspaceDialog(WorkspaceDialog)
    /// Saved views: save the current filters, rename, delete.
    case savedView(SavedViewDialog)
    /// Print on a section or notebook: all its pages, or a contents list (`PrintContainer.swift`).
    case printChoice(TreeKind, String)
    /// Print with text selected: the selection or the whole page (`PrintSelection.swift`).
    case printSelection
    /// The one-time "Welcome to the new Notivelo" sheet (`Welcome.swift`).
    case welcome
    /// The `?` overlay: every shortcut, with a filter (the web's `ShortcutsHelp`).
    case shortcuts
}

func copyToClipboard(_ text: String) {
    #if canImport(UIKit)
    UIPasteboard.general.string = text
    #else
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    #endif
}

// MARK: Small parts

/// A list that scrolls when it is long and is just as tall as its rows when it is short.
struct ListBox<Content: View>: View {
    let count: Int
    let height: CGFloat
    @ViewBuilder let content: () -> Content

    var body: some View {
        if count > 4 {
            ScrollView { VStack(alignment: .leading, spacing: 0) { content() } }
                .frame(height: height)
        } else {
            VStack(alignment: .leading, spacing: 0) { content() }
        }
    }
}

struct SheetNote: View {
    let text: String
    var danger = false
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        Text(text).font(.web(12.5)).foregroundStyle((danger ? p.danger : p.textMuted).color)
            .fixedSize(horizontal: false, vertical: true)
    }
}

struct Chip: View {
    let text: String
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        Text(text).font(.web(11, 500)).foregroundStyle(p.textMuted.color)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .overlay(Capsule().stroke(p.border.color, lineWidth: 1))
    }
}

/// "Can edit" | "Can view".
private struct LevelSegments: View {
    let canEdit: Bool
    let set: (Bool) -> Void
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        HStack(spacing: 2) {
            segment("Can edit", on: canEdit) { set(true) }
            segment("Can view", on: !canEdit) { set(false) }
        }
        .padding(2)
        .background(p.bgSubtle.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
    }

    private func segment(_ title: String, on: Bool, _ action: @escaping () -> Void) -> some View {
        let p = theme.chrome
        return Button(action: action) {
            Text(title).font(.web(12.5, 500)).foregroundStyle((on ? p.text : p.text2).color)
                .padding(.horizontal, 10).frame(height: 26)
                .background(on ? p.bg.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        }
        .buttonStyle(.plain)
    }
}

/// A person: avatar, name and address.
struct PersonLine: View {
    let name: String
    let email: String
    let color: String
    var chip: String?
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        HStack(spacing: 10) {
            AvatarView(name: name, color: PlatformColor(css: color), size: 28)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 6) {
                    Text(name).font(.web(14)).foregroundStyle(p.text.color).lineLimit(1)
                    if let chip { Chip(text: chip) }
                }
                Text(email).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
    }
}

func sheetIconButton(_ icon: String, _ label: String, _ p: Palette, _ action: @escaping () -> Void) -> some View {
    Button(action: action) { Icon(icon, 15, p.textMuted.color).frame(width: 32, height: 32) }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
        .accessibilityLabel(label)
}

// MARK: Share a page

/// The web's `PageShareDialog`: people with "Can view" or "Can edit" on this one page, by member or (owners and admins) by email.
struct PageShareCard: View {
    let pageId: String
    let width: CGFloat
    let listHeight: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var data: PageShares?
    @State private var q = ""
    @State private var canEdit = true
    @State private var busy = false
    @State private var inviteUrl: String?
    @State private var error: String?
    @State private var copied = false
    @FocusState private var focused: Bool
    let theme = Theme.shared

    private var canShareOutside: Bool {
        let role = session.workspace?.role
        return role == "owner" || role == "admin"
    }

    /// Members matching the typed words who don't have the page yet.
    private func matches(_ needle: String) -> [WorkspaceMember] {
        if needle.isEmpty { return [] }
        var sharedIds = Set<String>()
        for s in data?.shares ?? [] { sharedIds.insert(s.userId) }
        var out: [WorkspaceMember] = []
        for m in session.members {
            if m.id == session.user?.id || sharedIds.contains(m.id) { continue }
            let text = (m.name + " " + m.email).lowercased()
            if text.contains(needle) { out.append(m) }
            if out.count == 6 { break }
        }
        return out
    }

    private static func looksLikeEmail(_ s: String) -> Bool {
        let parts = s.split(separator: "@", omittingEmptySubsequences: false)
        guard parts.count == 2, !parts[0].isEmpty, !s.contains(" ") else { return false }
        let host = parts[1]
        return host.contains(".") && !host.hasPrefix(".") && !host.hasSuffix(".")
    }

    var body: some View {
        let p = theme.chrome
        let title = session.shownTree?.pages.first { $0.id == pageId }?.title
            ?? session.sharedPages.first { $0.id == pageId }?.title ?? ""
        let needle = q.trimmingCharacters(in: .whitespaces).lowercased()
        let suggestions = matches(needle)
        let isEmail = Self.looksLikeEmail(needle)
        let byEmail = session.members.first { $0.email.lowercased() == needle }
        let outside = isEmail && byEmail == nil
        let canSubmit = !busy && (suggestions.count == 1 || byEmail != nil || (outside && canShareOutside))
        DialogCard(title: "Share “\(title.isEmpty ? "Untitled" : title)”",
                   description: canShareOutside
                       ? "Only this page, not its notebook or other pages. You can also share it with people outside the workspace by email."
                       : "Only this page, not its notebook or other pages. You can share it with members of this workspace.",
                   width: width, close: { shell.sheet = nil }) {
            VStack(alignment: .leading, spacing: 12) {
                DialogField(label: nil, placeholder: canShareOutside ? "Name or email" : "Name or email of a member", text: $q, icon: "search", focused: $focused) {
                    submit(suggestions, byEmail, outside, canSubmit)
                }
                HStack(spacing: 8) {
                    LevelSegments(canEdit: canEdit) { canEdit = $0 }
                    Spacer(minLength: 0)
                    DialogButton(title: "Share", style: .primary, enabled: canSubmit) { submit(suggestions, byEmail, outside, canSubmit) }
                }
                if outside && !canShareOutside {
                    SheetNote(text: "\(q.trimmingCharacters(in: .whitespaces)) isn’t a member of this workspace. Ask a workspace owner or admin to share with people outside it.")
                }
                if !suggestions.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(suggestions, id: \.id) { m in
                            Button { add(userId: m.id, email: nil, label: m.name) } label: {
                                HStack {
                                    PersonLine(name: m.name, email: m.email, color: m.color, chip: m.role == "viewer" ? "view only" : nil)
                                }
                                .padding(.vertical, 4).padding(.horizontal, 6)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
                            .disabled(busy)
                        }
                    }
                }
                if let inviteUrl { inviteBox(inviteUrl, p) }
                if let error { SheetNote(text: error, danger: true) }
                peopleList(p)
                PublicLinkSection(pageId: pageId)
            }
        } foot: {
            DialogButton(title: "Done", style: .primary) { shell.sheet = nil }
        }
        .onAppear {
            load()
            if LookData.state == nil { DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { focused = true } }
        }
    }

    private func inviteBox(_ url: String, _ p: Palette) -> some View {
        HStack(spacing: 8) {
            Text(url).font(.system(size: 12, design: .monospaced)).foregroundStyle(p.text2.color).lineLimit(2).truncationMode(.middle)
            Spacer(minLength: 0)
            Button {
                copyToClipboard(url)
                copied = true
            } label: {
                HStack(spacing: 4) {
                    Icon(copied ? "check" : "copy", 14, p.text.color)
                    Text(copied ? "Copied" : "Copy link").font(.web(12.5, 500)).foregroundStyle(p.text.color)
                }
                .padding(.horizontal, 8).frame(height: 28)
            }
            .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
        }
        .padding(8)
        .background(p.bgSubtle.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
    }

    @ViewBuilder private func peopleList(_ p: Palette) -> some View {
        if let data {
            if data.shares.isEmpty && data.invites.isEmpty {
                SheetNote(text: "Not shared with anyone yet.")
            } else {
                ListBox(count: data.shares.count + data.invites.count, height: listHeight) {
                    ForEach(data.shares, id: \.userId) { s in shareRow(s, p) }
                    ForEach(data.invites, id: \.email) { i in inviteRow(i, p) }
                }
            }
        } else if error == nil {
            SheetNote(text: "Loading…")
        }
    }

    private func shareRow(_ s: PageShareEntry, _ p: Palette) -> some View {
        // A member's rights are the smaller of the share and their role: a viewer only views.
        let viewerOnly = s.member && session.members.first { $0.id == s.userId }?.role == "viewer"
        let edit = s.canEdit && !viewerOnly
        return HStack(spacing: 6) {
            PersonLine(name: s.name, email: s.email, color: s.color, chip: s.member ? nil : "outside the workspace")
            Button { setEdit(s, !edit) } label: {
                HStack(spacing: 4) {
                    Text(edit ? "Can edit" : "Can view").font(.web(12.5, 500)).foregroundStyle(p.text2.color)
                    if !viewerOnly { Icon("chevron-down", 12, p.textMuted.color) }
                }
                .padding(.horizontal, 8).frame(height: 28)
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(p.border.color, lineWidth: 1))
            }
            .buttonStyle(.plain)
            .disabled(viewerOnly)
            sheetIconButton("x", "Stop sharing with \(s.name)", p) { remove(s) }
        }
        .padding(.vertical, 4)
    }

    private func inviteRow(_ i: PageInviteEntry, _ p: Palette) -> some View {
        HStack(spacing: 6) {
            Circle().fill(p.bgSubtle.color).frame(width: 28, height: 28)
                .overlay(Icon("mail", 14, p.textMuted.color))
            VStack(alignment: .leading, spacing: 1) {
                Text(i.email).font(.web(14)).foregroundStyle(p.text.color).lineLimit(1)
                Text("Invited: can \(i.canEdit ? "edit" : "view") once they sign up").font(.web(12)).foregroundStyle(p.textMuted.color)
            }
            Spacer(minLength: 0)
            sheetIconButton("x", "Cancel the invite for \(i.email)", p) { revoke(i) }
        }
        .padding(.vertical, 4)
    }

    private func fail(_ e: Error) {
        if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
    }

    private func load() {
        if session.preview {
            data = PageShares(shares: [
                PageShareEntry(userId: "ana", name: "Ana Silva", email: "ana@example.com", color: "#ec4899", canEdit: true, member: true),
                PageShareEntry(userId: "chen", name: "Chen Wei", email: "chen@example.com", color: "#10b981", canEdit: false, member: true),
            ], invites: [])
            return
        }
        session.call({ try $0.pageShares(pageId: pageId) }) { result in
            switch result {
            case let .success(shares): data = shares
            case let .failure(e): fail(e)
            }
        }
    }

    private func submit(_ suggestions: [WorkspaceMember], _ byEmail: WorkspaceMember?, _ outside: Bool, _ ok: Bool) {
        guard ok else { return }
        if let byEmail {
            add(userId: byEmail.id, email: nil, label: byEmail.name)
        } else if suggestions.count == 1, !outside {
            add(userId: suggestions[0].id, email: nil, label: suggestions[0].name)
        } else if outside {
            let email = q.trimmingCharacters(in: .whitespaces)
            add(userId: nil, email: email, label: email)
        }
    }

    private func add(userId: String?, email: String?, label: String) {
        busy = true
        error = nil
        let edit = canEdit
        session.call({ core -> PageShareResult in
            if let userId { return try core.sharePageWithMember(pageId: pageId, userId: userId, canEdit: edit) }
            return try core.sharePageByEmail(pageId: pageId, email: email ?? "", canEdit: edit)
        }) { result in
            busy = false
            switch result {
            case let .success(r):
                data = r.shares
                q = ""
                copied = false
                if r.status == "invited" {
                    // Always offered, in case the email lands in spam or the server sends none.
                    inviteUrl = r.inviteUrl
                    shell.say(r.emailed ? "Invite sent to \(label). You can also copy the link." : "Invite created for \(label): copy the link.")
                } else {
                    inviteUrl = nil
                    shell.say("Shared with \(label)")
                }
            case let .failure(e):
                fail(e)
            }
        }
    }

    private func setEdit(_ s: PageShareEntry, _ edit: Bool) {
        error = nil
        session.call({ try $0.setPageShareEdit(pageId: pageId, userId: s.userId, canEdit: edit) }) { result in
            switch result {
            case let .success(shares): data = shares
            case let .failure(e): fail(e)
            }
        }
    }

    private func remove(_ s: PageShareEntry) {
        error = nil
        session.call({ try $0.removePageShare(pageId: pageId, userId: s.userId) }) { result in
            switch result {
            case let .success(shares):
                data = shares
                shell.say("Stopped sharing with \(s.name)")
            case let .failure(e):
                fail(e)
            }
        }
    }

    private func revoke(_ i: PageInviteEntry) {
        error = nil
        session.call({ try $0.revokePageInvite(pageId: pageId, email: i.email) }) { result in
            switch result {
            case let .success(shares): data = shares
            case let .failure(e): fail(e)
            }
        }
    }
}

// MARK: Share a notebook

/// The notebook's Share dialog (unified workspaces, docs/design/screens/share-dialog.png): who can open it, as grants to
/// people, Teams or everyone in the workspace, each View / Edit / Manage. Changes apply at once (as on the web); only Manage
/// holders can make them. Core calls through `UnifiedAPI.swift` (`uwNotebookGrants`, `uwAddGrant`, `uwRemoveGrant`,
/// `uwShareCandidates`).
struct NotebookShareCard: View {
    let notebookId: String
    let width: CGFloat
    let listHeight: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone
    @State private var grants: [UWGrant] = []
    @State private var createdBy = ""
    @State private var candidates: UWCandidates?
    @State private var loaded = false
    @State private var refused = false
    @State private var busy = false
    @State private var error: String?
    @State private var query = ""
    @State private var newRole: UWRole = .edit
    @FocusState private var searching: Bool
    let theme = Theme.shared

    private var workspaceId: String? { session.workspaceOf(notebook: notebookId) }
    private var workspace: Workspace? { session.workspaceNamed(workspaceId) }
    private var workspaceName: String { workspace?.name ?? candidates?.workspaceName ?? "this workspace" }
    private var canManage: Bool { !refused && session.role(notebook: notebookId) == .manage }
    private var rowHeight: CGFloat { phone ? 44 : 32 }

    /// Grants to people and Teams, people first (the "Everyone" row is separate).
    private var listed: [UWGrant] {
        let people = grants.filter { $0.kind == .user }
        let teams = grants.filter { $0.kind == .team }
        return people + teams
    }

    private var everyoneRole: UWRole? { grants.first { $0.kind == .workspace }?.role }

    var body: some View {
        let name = session.shownTree?.notebooks.first { $0.id == notebookId }?.name ?? "notebook"
        DialogCard(title: "Share “\(name)”",
                   description: "In \(workspaceName). Only the people, Teams and everyone listed here can open it.",
                   width: width, close: { shell.sheet = nil }) {
            content
        } foot: {
            DialogButton(title: "Cancel") { shell.sheet = nil }
            DialogButton(title: "Done", style: .primary) { shell.sheet = nil }
        }
        .onAppear(perform: load)
    }

    @ViewBuilder private var content: some View {
        let p = theme.chrome
        VStack(alignment: .leading, spacing: 10) {
            if canManage { addRow(p) }
            if canManage && (searching || !query.isEmpty) { candidateList(p) }
            if !loaded && error == nil {
                SheetNote(text: "Loading who has access…")
            } else {
                grantList(p)
                Rectangle().fill(p.border.color).frame(height: 1).padding(.vertical, 2)
                everyoneRow(p)
            }
            if loaded && !canManage { SheetNote(text: "Only people with Manage can change who has access.") }
            if let error { SheetNote(text: error, danger: true) }
        }
    }

    // MARK: Add people or Teams

    private func addRow(_ p: Palette) -> some View {
        HStack(spacing: 8) {
            HStack(spacing: 8) {
                Icon("search", 15, p.textMuted.color)
                TextField("", text: $query, prompt: Text("Add people or Teams").foregroundStyle(p.textPlaceholder.color))
                    .font(.web(14))
                    .foregroundStyle(p.text.color)
                    .tint(p.accent.color)
                    .focused($searching)
                    .autocorrectionDisabled()
                    .onSubmit(addFirst)
            }
            .padding(.horizontal, 10)
            .frame(height: phone ? 44 : 34)
            .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(searching ? p.accent.color : p.border.color, lineWidth: 1))
            roleMenu(newRole, includeNone: false, enabled: true, p) { role in
                if let role { newRole = role }
            }
        }
    }

    private struct Candidate: Identifiable {
        let kind: UWPrincipal
        let principalId: String
        let name: String
        let detail: String
        let color: String
        var id: String { "\(kind.rawValue):\(principalId)" }
    }

    private var shownCandidates: [Candidate] {
        guard let c = candidates else { return [] }
        let taken = Set(grants.map(\.id))
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        var out: [Candidate] = []
        for m in c.people where !taken.contains("user:\(m.id)") {
            if q.isEmpty || m.name.lowercased().contains(q) || m.email.lowercased().contains(q) {
                out.append(Candidate(kind: .user, principalId: m.id, name: m.name, detail: m.email, color: m.color))
            }
        }
        for t in c.teams where !taken.contains("team:\(t.id)") {
            if q.isEmpty || t.name.lowercased().contains(q) {
                out.append(Candidate(kind: .team, principalId: t.id, name: t.name, detail: teamDetail(t.memberIds.count), color: t.color))
            }
        }
        return out
    }

    @ViewBuilder private func candidateList(_ p: Palette) -> some View {
        let list = shownCandidates
        if candidates == nil {
            SheetNote(text: "Loading people and Teams…")
        } else if list.isEmpty {
            SheetNote(text: query.isEmpty ? "Everyone in \(workspaceName) already has access." : "No one matches “\(query)”.")
        } else {
            ListBox(count: list.count, height: min(listHeight, 220)) {
                ForEach(list) { c in
                    Button { add(c) } label: { candidateRow(c, p) }
                        .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
                        .disabled(busy)
                }
            }
            .padding(4)
            .background(p.bgSubtle.color, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(p.border.color, lineWidth: 1))
        }
    }

    private func candidateRow(_ c: Candidate, _ p: Palette) -> some View {
        HStack(spacing: 10) {
            if c.kind == .team { teamTile(p) } else { AvatarView(name: c.name, color: PlatformColor(css: c.color), size: 28) }
            VStack(alignment: .leading, spacing: 1) {
                Text(c.name).font(.web(14)).foregroundStyle(p.text.color).lineLimit(1)
                Text(c.detail).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 6).frame(height: phone ? 48 : 40)
        .contentShape(Rectangle())
    }

    // MARK: Who has access

    @ViewBuilder private func grantList(_ p: Palette) -> some View {
        let list = listed
        if list.isEmpty {
            SheetNote(text: "No one has been given access yet.")
        } else {
            ListBox(count: list.count, height: listHeight) {
                ForEach(list) { g in grantRow(g, p) }
            }
        }
    }

    private func grantRow(_ g: UWGrant, _ p: Palette) -> some View {
        HStack(spacing: 10) {
            if g.kind == .team { teamTile(p) } else { AvatarView(name: personName(g), color: PlatformColor(css: personColor(g)), size: 30) }
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(g.kind == .team ? teamName(g) : personName(g)).font(.web(14, 500)).foregroundStyle(p.text.color).lineLimit(1)
                    if let note = personNote(g) { Text(note).font(.web(13)).foregroundStyle(p.textMuted.color).lineLimit(1) }
                }
                Text(grantDetail(g)).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
            }
            Spacer(minLength: 0)
            roleMenu(g.role, includeNone: false, enabled: canManage && !busy, p) { role in
                if let role, role != g.role { change(g, to: role) }
            }
            if canManage {
                Button { remove(g.kind, g.principalId) } label: {
                    Icon("x", 15, p.textMuted.color).frame(width: phone ? 44 : 28, height: phone ? 44 : 28)
                }
                .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                .disabled(busy)
                .accessibilityLabel("Remove access")
            }
        }
        .padding(.vertical, 6)
    }

    private func everyoneRow(_ p: Palette) -> some View {
        HStack(spacing: 10) {
            Icon("globe", 16, p.textMuted.color)
                .frame(width: 30, height: 30)
                .background(p.bgSubtle.color, in: Circle())
                .overlay(Circle().stroke(p.border.color, lineWidth: 1))
            VStack(alignment: .leading, spacing: 1) {
                Text("Everyone in \(workspaceName)").font(.web(14, 500)).foregroundStyle(p.text.color).lineLimit(1)
                Text("Every member, including people who join later").font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(2)
            }
            Spacer(minLength: 0)
            roleMenu(everyoneRole, includeNone: true, enabled: canManage && !busy, p) { role in
                setEveryone(role)
            }
            if canManage { Color.clear.frame(width: phone ? 44 : 28, height: 1) }
        }
        .padding(.vertical, 6)
    }

    private func teamTile(_ p: Palette) -> some View {
        Icon("users", 15, .white)
            .frame(width: 30, height: 30)
            .background(p.accentSolid.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    /// A role picker: a bordered box with the role and a chevron (the web's select). `nil` reads "No access".
    private func roleMenu(_ role: UWRole?, includeNone: Bool, enabled: Bool, _ p: Palette, pick: @escaping (UWRole?) -> Void) -> some View {
        Menu {
            ForEach(UWRole.allCases, id: \.self) { r in
                Button { pick(r) } label: {
                    if r == role { Label(r.label, systemImage: "checkmark") } else { Text(r.label) }
                }
            }
            if includeNone {
                Divider()
                Button { pick(nil) } label: {
                    if role == nil { Label("No access", systemImage: "checkmark") } else { Text("No access") }
                }
            }
        } label: {
            HStack(spacing: 6) {
                Text(role?.label ?? "No access").font(.web(13.5, 500)).foregroundStyle(p.text.color).lineLimit(1)
                Spacer(minLength: 0)
                Icon("chevron-down", 13, p.textMuted.color)
            }
            .padding(.horizontal, 10)
            .frame(width: 112, height: phone ? 44 : 32)
            .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.7)
    }

    // MARK: Names

    private func member(_ id: String) -> WorkspaceMember? {
        candidates?.people.first { $0.id == id } ?? session.member(id)
    }

    private func personName(_ g: UWGrant) -> String {
        member(g.principalId)?.name ?? g.name ?? (g.principalId == session.user?.id ? session.user?.name ?? "You" : "Someone")
    }

    private func personColor(_ g: UWGrant) -> String {
        member(g.principalId)?.color ?? (g.principalId == session.user?.id ? session.user?.color ?? "#6366f1" : "#6366f1")
    }

    private func personNote(_ g: UWGrant) -> String? {
        guard g.kind == .user else { return nil }
        let me = g.principalId == session.user?.id
        let owner = !createdBy.isEmpty && g.principalId == createdBy
        switch (me, owner) {
        case (true, true): return "(you, owner)"
        case (true, false): return "(you)"
        case (false, true): return "(owner)"
        default: return nil
        }
    }

    private func team(_ g: UWGrant) -> TaskTeam? {
        candidates?.teams.first { $0.id == g.principalId } ?? session.teams.first { $0.id == g.principalId }
    }

    private func teamName(_ g: UWGrant) -> String { team(g)?.name ?? g.name ?? "Team" }

    private func teamDetail(_ count: Int) -> String { "Team · \(count) \(count == 1 ? "person" : "people")" }

    private func grantDetail(_ g: UWGrant) -> String {
        if g.kind == .team { return teamDetail(team(g)?.memberIds.count ?? 0) }
        return member(g.principalId)?.email ?? (g.principalId == session.user?.id ? session.user?.email ?? "" : "")
    }

    // MARK: Server

    private func fail(_ e: Error) {
        if e is CancellationError { return }
        if case let .Server(status, _, _)? = e as? CoreError, status == 403 { refused = true }
        error = SessionModel.plainMessage(e)
    }

    private func load() {
        guard let ws = workspaceId, let w = workspace else {
            error = "This notebook’s workspace isn’t loaded yet."
            return
        }
        let id = notebookId
        session.call({ core in try core.uwNotebookGrants(id, workspaceId: ws) }) { result in
            switch result {
            case let .success(g):
                grants = g.grants
                createdBy = g.createdBy
                loaded = true
            case let .failure(e):
                loaded = true
                fail(e)
            }
        }
        session.call({ core in try core.uwShareCandidates(w) }) { result in
            if case let .success(c) = result { candidates = c }
        }
    }

    /// Run a grant write; its answer is the new list.
    private func write(_ work: @escaping (Core, String) throws -> UWGrants) {
        guard let ws = workspaceId, canManage else { return }
        busy = true
        error = nil
        session.call({ core in try work(core, ws) }) { result in
            busy = false
            switch result {
            case let .success(g):
                grants = g.grants
                createdBy = g.createdBy
                session.syncNow()
            case let .failure(e):
                fail(e)
            }
        }
    }

    private func add(_ c: Candidate) {
        let grant = UWGrant(kind: c.kind, principalId: c.principalId, role: newRole, name: c.name)
        let id = notebookId
        query = ""
        write { core, ws in try core.uwAddGrant(id, workspaceId: ws, grant) }
    }

    private func addFirst() {
        if let first = shownCandidates.first, !query.isEmpty { add(first) }
    }

    private func change(_ g: UWGrant, to role: UWRole) {
        var next = g
        next.role = role
        let id = notebookId
        write { core, ws in try core.uwAddGrant(id, workspaceId: ws, next) }
    }

    private func remove(_ kind: UWPrincipal, _ principalId: String) {
        let id = notebookId
        write { core, ws in try core.uwRemoveGrant(id, workspaceId: ws, kind: kind, principalId: principalId) }
    }

    private func setEveryone(_ role: UWRole?) {
        guard let ws = workspaceId, role != everyoneRole else { return }
        if let role {
            let id = notebookId
            let grant = UWGrant(kind: .workspace, principalId: ws, role: role, name: nil)
            write { core, ws in try core.uwAddGrant(id, workspaceId: ws, grant) }
        } else {
            remove(.workspace, ws)
        }
    }
}

// MARK: Version history

/// The web's version history: the page's earlier versions, a preview of the chosen one, and "Restore".
struct VersionHistoryCard: View {
    let pageId: String
    let width: CGFloat
    let listHeight: CGFloat
    let previewHeight: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var versions: [PageVersion]?
    @State private var selected: String?
    @State private var preview: String?
    @State private var restoring = false
    @State private var error: String?
    let theme = Theme.shared

    /// Restoring goes through the open live page.
    private var live: LivePageModel? {
        guard let live = shell.openLive, live.pageId == pageId else { return nil }
        return live
    }

    private var canRestore: Bool { live != nil && session.canEdit(page: pageId) }

    private static func when(_ iso: String) -> String {
        Due.instant(iso).map { Due.format($0, "d MMM yyyy, HH:mm") } ?? iso
    }

    var body: some View {
        let p = theme.chrome
        DialogCard(title: "Version history", width: width, close: { shell.sheet = nil }) {
            VStack(alignment: .leading, spacing: 10) {
                if let versions {
                    if versions.isEmpty {
                        SheetNote(text: "No earlier versions yet. Snapshots are taken every few minutes while a page is being edited.")
                    } else {
                        ListBox(count: versions.count, height: listHeight) {
                            ForEach(versions, id: \.id) { v in row(v, p) }
                        }
                        previewBox(p)
                    }
                } else if error == nil {
                    SheetNote(text: "Loading…")
                }
                if let error { SheetNote(text: error, danger: true) }
            }
        } foot: {
            DialogButton(title: "Close") { shell.sheet = nil }
            if canRestore, selected != nil {
                DialogButton(title: restoring ? "Restoring…" : "Restore this version", style: .primary, enabled: !restoring && preview != nil) { restore() }
            }
        }
        .onAppear(perform: load)
    }

    private func row(_ v: PageVersion, _ p: Palette) -> some View {
        let active = selected == v.id
        let who = v.authorId == nil ? "Unknown" : session.personName(v.authorId)
        let tag = v.reason == "restore" ? " · before restore" : v.reason == "manual" ? " · saved" : ""
        return Button { select(v.id) } label: {
            VStack(alignment: .leading, spacing: 1) {
                Text(Self.when(v.at)).font(.web(14, 500)).foregroundStyle(p.text.color)
                Text("\(who) · \(Due.ago(v.at))\(tag)").font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(active ? p.accentSoft.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
    }

    @ViewBuilder private func previewBox(_ p: Palette) -> some View {
        if selected != nil {
            ScrollView {
                Text(preview ?? "Loading…")
                    .font(.web(13)).foregroundStyle((preview == nil ? p.textMuted : p.text).color)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
            }
            .frame(height: previewHeight)
            .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
        } else {
            SheetNote(text: "Select a version.")
        }
    }

    private func fail(_ e: Error) {
        if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
    }

    private func load() {
        session.call({ try $0.pageVersions(pageId: pageId) }) { result in
            switch result {
            case let .success(list):
                versions = list
                if let first = list.first { select(first.id) }
            case let .failure(e):
                versions = []
                fail(e)
            }
        }
    }

    private func select(_ id: String) {
        selected = id
        preview = nil
        error = nil
        session.call({ core -> String in
            let doc = try core.pageVersion(pageId: pageId, versionId: id)
            let text = try pageMarkdown(update: doc.document, title: doc.version.title, tasks: [:])
            return text.isEmpty ? "(an empty page)" : text
        }) { result in
            guard selected == id else { return }
            switch result {
            case let .success(text): preview = text
            case let .failure(e):
                preview = "Can’t show this version."
                fail(e)
            }
        }
    }

    private func restore() {
        guard let live, let id = selected else { return }
        restoring = true
        error = nil
        live.restore(versionId: id) { result in
            restoring = false
            switch result {
            case let .success(before):
                shell.sheet = nil
                var undo: (() -> Void)?
                if let before {
                    undo = { live.restore(versionId: before) { _ in shell.say("Back to the version before") } }
                }
                shell.say("Version restored", undo: undo)
            case let .failure(e):
                fail(e)
            }
        }
    }
}

// MARK: Trash

/// A row of the Trash: a page, section or notebook (`Core.trash`), or a task deleted on its own (`Core.trashedTasks`).
enum TrashItem: Identifiable {
    case entry(TrashEntry)
    case task(TrashedTask)

    /// Unique across kinds (the key says which list it came from).
    var id: String {
        switch self {
        case let .entry(e): return "\(e.kind)-\(e.id)"
        case let .task(t): return "task-\(t.id)"
        }
    }

    var deletedAt: String {
        switch self {
        case let .entry(e): return e.deletedAt
        case let .task(t): return t.deletedAt
        }
    }

    var name: String {
        switch self {
        case let .entry(e): return e.name.isEmpty ? "Untitled" : e.name
        case let .task(t): return t.title.isEmpty ? L10n.trashUntitledTask : t.title
        }
    }

    /// Both lists in one, newest first (the server's order; ISO instants sort as text).
    static func merged(_ entries: [TrashEntry], _ tasks: [TrashedTask]) -> [TrashItem] {
        (entries.map(TrashItem.entry) + tasks.map(TrashItem.task)).sorted { $0.deletedAt > $1.deletedAt }
    }
}

/// The workspace's Trash: what was deleted in the last 60 days (pages, sections, notebooks and tasks), with Restore and
/// Delete forever (the web's `TrashView.tsx`).
struct TrashCard: View {
    let width: CGFloat
    let listHeight: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var items: [TrashItem]?
    /// The item whose "Delete forever" was tapped once, or "all".
    @State private var confirming: String?
    @State private var error: String?
    let theme = Theme.shared

    private var canEmpty: Bool {
        let role = session.workspace?.role
        return role == "owner" || role == "admin"
    }

    var body: some View {
        let p = theme.chrome
        DialogCard(title: "Trash", description: L10n.trashDescription, width: width, close: { shell.sheet = nil }) {
            VStack(alignment: .leading, spacing: 10) {
                if let items {
                    if items.isEmpty {
                        SheetNote(text: L10n.trashEmpty)
                    } else {
                        ListBox(count: items.count, height: listHeight) {
                            ForEach(items) { i in row(i, p) }
                        }
                    }
                } else if error == nil {
                    SheetNote(text: "Loading…")
                }
                if let error { SheetNote(text: error, danger: true) }
            }
        } foot: {
            if canEmpty, let items, !items.isEmpty {
                if confirming == "all" {
                    DialogButton(title: "Empty it for good", style: .danger) { emptyAll() }
                } else {
                    DialogButton(title: "Empty Trash") { confirming = "all" }
                }
            }
            DialogButton(title: "Done", style: .primary) { shell.sheet = nil }
        }
        .onAppear(perform: load)
    }

    private func detail(_ i: TrashItem) -> String {
        var parts: [String] = []
        switch i {
        case let .entry(e):
            if !e.path.isEmpty { parts.append(e.path) }
            parts.append(e.daysLeft == 1 ? L10n.trashDayLeft : L10n.trashDaysLeft(count: Int(e.daysLeft)))
            if e.pages > 1 || e.sections > 0 { parts.append(e.pages == 1 ? L10n.trashPageOne : L10n.trashPages(count: Int(e.pages))) }
        case let .task(t):
            if !t.path.isEmpty { parts.append(t.path) }
            if t.subtasks > 0 { parts.append(t.subtasks == 1 ? L10n.trashSubtaskOne : L10n.trashSubtasks(count: Int(t.subtasks))) }
            parts.append(t.daysLeft == 1 ? L10n.trashDayLeft : L10n.trashDaysLeft(count: Int(t.daysLeft)))
        }
        return parts.joined(separator: " · ")
    }

    @ViewBuilder
    private func leading(_ i: TrashItem, _ p: Palette) -> some View {
        switch i {
        case let .entry(e):
            if let emoji = e.icon, !emoji.isEmpty, e.kind == .page {
                Text(emoji).font(.system(size: 15)).frame(width: 18)
            } else {
                Icon(e.kind == .page ? "file-text" : e.kind == .section ? "folder" : "book-open", 15, p.textMuted.color).frame(width: 18)
            }
        case .task:
            Icon("square-check-big", 15, p.textMuted.color).frame(width: 18)
        }
    }

    private func row(_ i: TrashItem, _ p: Palette) -> some View {
        HStack(spacing: 8) {
            leading(i, p)
            // A page's name opens it, read-only (the web links it to the page).
            Button { if case let .entry(e) = i, e.kind == .page { shell.openTrashedPage(e.id, title: e.name) } } label: {
                HStack(spacing: 0) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(i.name).font(.web(14)).foregroundStyle(p.text.color).lineLimit(1)
                        Text(detail(i)).font(.web(12)).foregroundStyle(p.textMuted.color).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if confirming == i.id {
                DialogButton(title: "Delete forever", style: .danger) { deleteForever(i) }
                    .accessibilityIdentifier("trash-confirm-\(i.id)")
            } else {
                Button { restore(i) } label: {
                    Text("Restore").font(.web(12.5, 500)).foregroundStyle(p.accent.color).padding(.horizontal, 8).frame(height: 28)
                }
                .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                .accessibilityIdentifier("trash-restore-\(i.id)")
                sheetIconButton("trash", "Delete \(i.name) forever", p) { confirming = i.id }
                    .accessibilityIdentifier("trash-delete-\(i.id)")
            }
        }
        .padding(.vertical, 4)
    }

    private func fail(_ e: Error) {
        if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
    }

    private func load() {
        // Corpus mode (`-lookState trash`, UI tests and screenshots): demo entries, no server.
        if session.preview {
            items = LookData.state == "trash" ? TrashItem.merged(LookData.trashEntries, LookData.trashedTasks) : []
            return
        }
        guard let ws = session.workspaceId else { return }
        session.call({ core in (try core.trash(workspaceId: ws), try core.trashedTasks(workspaceId: ws)) }) { result in
            switch result {
            case let .success((entries, tasks)): items = TrashItem.merged(entries, tasks)
            case let .failure(e):
                items = []
                fail(e)
            }
        }
    }

    private func restore(_ i: TrashItem) {
        error = nil
        if session.preview {
            items?.removeAll { $0.id == i.id }
            shell.say(L10n.trashRestored)
            return
        }
        switch i {
        case let .entry(e):
            session.changeTree({ core, ws in try core.restoreFromTrash(workspaceId: ws, kind: e.kind, id: e.id) }) { result in
                switch result {
                case let .success(place):
                    items?.removeAll { $0.id == i.id }
                    shell.say(place.map { "Restored to \($0)" } ?? L10n.trashRestored)
                    session.scheduleTaskRefresh()
                case let .failure(err):
                    fail(err)
                }
            }
        case let .task(t):
            // The same call as a delete's Undo: back from the server's Trash with its subtasks and its line.
            session.call({ try $0.restoreTask(taskId: t.id) }) { result in
                switch result {
                case let .success(ok):
                    if ok {
                        items?.removeAll { $0.id == i.id }
                        shell.say(L10n.trashRestored)
                    } else {
                        error = L10n.trashRestoreFailed
                    }
                    session.refreshTasks()
                case let .failure(err):
                    fail(err)
                }
            }
        }
    }

    private func deleteForever(_ i: TrashItem) {
        error = nil
        confirming = nil
        if session.preview {
            items?.removeAll { $0.id == i.id }
            return
        }
        switch i {
        case let .entry(e):
            session.changeTree({ core, ws -> Void in try core.deleteForever(workspaceId: ws, kind: e.kind, id: e.id) }) { result in
                switch result {
                case .success:
                    items?.removeAll { $0.id == i.id }
                    session.scheduleTaskRefresh()
                case let .failure(err):
                    fail(err)
                }
            }
        case let .task(t):
            session.call({ try $0.deleteTaskForever(taskId: t.id) }) { result in
                switch result {
                case .success:
                    items?.removeAll { $0.id == i.id }
                case let .failure(err):
                    fail(err)
                }
            }
        }
    }

    private func emptyAll() {
        error = nil
        confirming = nil
        session.changeTree({ core, ws in try core.emptyTrash(workspaceId: ws) }) { result in
            switch result {
            case .success:
                items = []
                session.scheduleTaskRefresh()
            case let .failure(err):
                fail(err)
            }
        }
    }
}

// MARK: Locked pages' password

/// Set or change the locked pages' password, lock a page, or take a page's lock off (it asks for the password).
struct LockCard: View {
    let mode: LockMode
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var current = ""
    @State private var first = ""
    @State private var again = ""
    @State private var error: String?
    @State private var busy = false
    @FocusState private var f1: Bool
    @FocusState private var f2: Bool
    @FocusState private var f3: Bool
    let theme = Theme.shared

    /// Which fields the card shows.
    private enum Form { case newPassword(withCurrent: Bool), confirm, password }

    private var hasPassword: Bool { session.lockStatus?.hasPassword ?? true }

    private var form: Form {
        switch mode {
        case .setPassword: return .newPassword(withCurrent: false)
        case .changePassword: return .newPassword(withCurrent: true)
        case .lockPage: return hasPassword ? .confirm : .newPassword(withCurrent: false)
        case .removeLock: return .password
        }
    }

    private var title: String {
        switch mode {
        case .setPassword: return "Locked pages password"
        case .changePassword: return "Change locked pages password"
        case .lockPage: return "Lock this page"
        case .removeLock: return "Remove the lock"
        }
    }

    private var detail: String {
        switch (mode, form) {
        case (.lockPage, .confirm):
            return "Only you will be able to open it, with your locked pages password. A locked page can’t be shared or duplicated."
        case (.lockPage, _):
            return "Locked pages open with one password, separate from your sign-in password. Choose it now (6 characters or more)."
        case (.setPassword, _):
            return "One password opens all your locked pages. It is separate from your sign-in password (6 characters or more)."
        case (.changePassword, _):
            return "Changing it locks your other devices and removes their Face ID."
        case (.removeLock, _):
            return "The page becomes an ordinary page again. Enter your locked pages password."
        }
    }

    private var confirmLabel: String {
        switch mode {
        case .setPassword: return "Set password"
        case .changePassword: return "Change password"
        case .lockPage: return "Lock page"
        case .removeLock: return "Remove lock"
        }
    }

    private var ready: Bool {
        if busy { return false }
        switch form {
        case let .newPassword(withCurrent):
            let n = first.utf8.count
            return n >= 6 && n <= 72 && first == again && (!withCurrent || !current.isEmpty)
        case .confirm: return true
        case .password: return !current.isEmpty
        }
    }

    var body: some View {
        DialogCard(title: title, description: detail, width: width, close: { shell.sheet = nil }, hasBody: hasFields) {
            VStack(alignment: .leading, spacing: 10) {
                switch form {
                case let .newPassword(withCurrent):
                    if withCurrent {
                        DialogField(label: "Current password", placeholder: "", text: $current, secure: true, focused: $f1) { f2 = true }
                    }
                    DialogField(label: "New password", placeholder: "", text: $first, secure: true, focused: $f2) { f3 = true }
                    DialogField(label: "Repeat new password", placeholder: "", text: $again, secure: true, focused: $f3) { if ready { send() } }
                    if !again.isEmpty && first != again { SheetNote(text: "The two passwords differ.") }
                case .password:
                    DialogField(label: "Password", placeholder: "", text: $current, secure: true, focused: $f1) { if ready { send() } }
                case .confirm:
                    EmptyView()
                }
                if let error { SheetNote(text: error, danger: true) }
            }
        } foot: {
            DialogButton(title: "Cancel") { shell.sheet = nil }
            DialogButton(title: confirmLabel, style: .primary, enabled: ready) { send() }
        }
        .onAppear {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                switch form {
                case .newPassword(let withCurrent): if withCurrent { f1 = true } else { f2 = true }
                case .password: f1 = true
                case .confirm: break
                }
            }
        }
    }

    private var hasFields: Bool {
        if case .confirm = form { return error != nil }
        return true
    }

    private func finish(_ problem: String?, _ message: String) {
        busy = false
        if let problem {
            error = problem
        } else {
            shell.sheet = nil
            shell.say(message)
        }
    }

    private func send() {
        guard ready else { return }
        busy = true
        error = nil
        switch mode {
        case .setPassword:
            session.setLockPassword(first, current: nil) { finish($0, "Locked pages password set") }
        case .changePassword:
            session.setLockPassword(first, current: current) { finish($0, "Password changed") }
        case let .lockPage(id):
            if hasPassword {
                session.lock(page: id) { finish($0, "Page locked") }
            } else {
                session.setLockPassword(first, current: nil) { problem in
                    if let problem { finish(problem, "") } else { session.lock(page: id) { finish($0, "Page locked") } }
                }
            }
        case let .removeLock(id):
            session.removeLock(page: id, password: current) { finish($0, "Lock removed") }
        }
    }
}

/// A radio or tick box: the accent tick when on, an empty outline when off.
private struct Mark: View {
    let on: Bool
    let round: Bool
    let p: Palette

    var body: some View {
        Group {
            if on {
                Icon(round ? "circle-check" : "square-check", 18, p.accent.color)
            } else if round {
                Circle().stroke(p.textMuted.color, lineWidth: 1.5).frame(width: 16, height: 16)
            } else {
                RoundedRectangle(cornerRadius: 4, style: .continuous).stroke(p.textMuted.color, lineWidth: 1.5).frame(width: 16, height: 16)
            }
        }
        .frame(width: 18, height: 18)
    }
}
