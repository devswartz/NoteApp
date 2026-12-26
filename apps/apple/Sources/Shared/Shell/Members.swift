import AuthenticationServices
import NotiveloCore
import SwiftUI

// Workspace members and invites, and joining by invite link. They look like the sharing dialogs (Sheets.swift).
// Core calls: workspacePeople, membershipPolicy, inviteMember, resendInvite, revokeInvite, setMemberRole, removeMember,
// leaveWorkspace, inviteInfo, acceptInvite; inviteExtras and inviteMemberWith for an invite's Teams and notebooks.

private func looksLikeEmail(_ s: String) -> Bool {
    let parts = s.split(separator: "@", omittingEmptySubsequences: false)
    guard parts.count == 2, !parts[0].isEmpty, !s.contains(" ") else { return false }
    let host = parts[1]
    return host.contains(".") && !host.hasPrefix(".") && !host.hasSuffix(".")
}

/// The workspace's people (MembersPanel.tsx): members with their roles, pending invites (owners and admins), an invite
/// field, and "Leave workspace".
struct MembersCard: View {
    let width: CGFloat
    let listHeight: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    /// ASWebAuthenticationSession, for "Sign in again" (as SignInScreen's "Sign in with <core>").
    @Environment(\.webAuthenticationSession) private var webAuth
    @State private var data: WorkspacePeople?
    /// What this sign-in may do here (`Core.membershipPolicy`); nil until it loads, or when it fails (the fallbacks below).
    @State private var policy: MembershipPolicy?
    @State private var email = ""
    @State private var role = "member"
    @State private var busy = false
    @State private var error: String?
    /// The failed call's code: "core_reauth_required" offers "Sign in again".
    @State private var errorCode: String?
    @State private var inviteUrl: String?
    @State private var copied = false
    @State private var confirmLeave = false
    /// What an invite can carry besides the role (`Core.inviteExtras`): the workspace's Teams and the notebooks you manage.
    /// Nil or both empty: no pickers.
    @State private var extras: InviteExtras?
    @State private var teamIds: [String] = []
    @State private var give: [InviteExtrasRules.Give] = []
    @FocusState private var focused: Bool
    let theme = Theme.shared

    private var myRole: String { policy?.myRole ?? session.workspace?.role ?? "member" }
    private var canManage: Bool { myRole == "owner" || myRole == "admin" }
    /// Only owners give admin and owner (Q7).
    private var roles: [String] {
        if let policy { return policy.assignableRoles }
        switch myRole {
        case "owner": return ["owner", "admin", "member", "viewer"]
        case "admin": return ["member", "viewer"]
        default: return []
        }
    }
    /// Membership changes can't be made from this sign-in (the sentence says why): the people stay listed, nothing changes.
    private var blocked: Bool { policy?.blockedReason != nil }
    private var canInvite: Bool { canManage && !blocked && policy?.personal != true && policy?.canInvite != false }
    private var canLeave: Bool { policy?.canLeave ?? true }

    /// In Settings (Workspace > Members) the list sits on the page; as a sheet it is a dialog with Done.
    var embedded = false

    private var intro: String {
        "People in “\(session.workspace?.name ?? "Workspace")”." + (canInvite ? " Invite someone by email, or change what a member can do." : "")
    }

    @ViewBuilder private func inner(_ p: Palette) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if let reason = policy?.blockedReason { SheetNote(text: reason) }
            if policy?.personal == true {
                SheetNote(text: L10n.membersPersonalNote)
            } else if canInvite {
                inviteRow(p)
                if let extras, InviteExtrasRules.offered(teams: extras.teams.count, notebooks: extras.notebooks.count) {
                    extrasRow(extras, p)
                    if !teamIds.isEmpty || !give.isEmpty { giveChips(extras, p) }
                }
            }
            if let inviteUrl { inviteBox(inviteUrl, p) }
            if let error { SheetNote(text: error, danger: true) }
            if error != nil && errorCode == "core_reauth_required" {
                HStack(spacing: 8) {
                    DialogButton(title: L10n.membersSignInAgain, style: .primary, enabled: !session.busy) { signInAgain() }
                    Spacer(minLength: 0)
                }
            }
            list(p)
        }
    }

    var body: some View {
        let p = theme.chrome
        let name = session.workspace?.name ?? "Workspace"
        if embedded {
            SettingsCard(detail: intro) {
                VStack(alignment: .leading, spacing: 12) {
                    inner(p)
                    if canLeave {
                        HStack(spacing: 8) {
                            Spacer(minLength: 0)
                            if confirmLeave {
                                DialogButton(title: "Cancel") { confirmLeave = false }
                                DialogButton(title: "Leave “\(name)”", style: .danger, enabled: !busy) { leave() }
                            } else {
                                DialogButton(title: "Leave workspace") { confirmLeave = true }
                            }
                        }
                    }
                }
            }
            .onAppear { load() }
        } else {
            DialogCard(title: "Members", description: intro, width: width, close: { shell.sheet = nil }) {
                inner(p)
            } foot: {
                if confirmLeave && canLeave {
                    DialogButton(title: "Cancel") { confirmLeave = false }
                    DialogButton(title: "Leave “\(name)”", style: .danger, enabled: !busy) { leave() }
                } else {
                    if canLeave { DialogButton(title: "Leave workspace") { confirmLeave = true } }
                    DialogButton(title: "Done", style: .primary) { shell.sheet = nil }
                }
            }
            .onAppear { load() }
        }
    }

    private func inviteRow(_ p: Palette) -> some View {
        let ok = !busy && looksLikeEmail(email.trimmingCharacters(in: .whitespaces))
        return HStack(spacing: 8) {
            DialogField(label: nil, placeholder: "Email address", text: $email, icon: "mail", focused: $focused) { if ok { invite() } }
            roleMenu(role, p) { role = $0 }
            DialogButton(title: "Invite", style: .primary, enabled: ok) { invite() }
        }
    }

    // MARK: Teams and notebooks of the invite (MembersPanel.tsx, `invite-extras` and `invite-gives`)

    private func extrasLabel(_ icon: String, _ text: String, _ p: Palette) -> some View {
        HStack(spacing: 6) {
            Icon(icon, 14, p.text2.color)
            Text(text).font(.web(12.5, 500)).foregroundStyle(p.text2.color)
        }
        .padding(.horizontal, 8).frame(height: 28)
        .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(p.border.color, lineWidth: 1))
    }

    private func extrasRow(_ x: InviteExtras, _ p: Palette) -> some View {
        HStack(spacing: 8) {
            if !x.teams.isEmpty {
                Menu {
                    SwiftUI.Section(InviteExtrasRules.teamsTitle) {
                        ForEach(x.teams, id: \.id) { t in
                            Button { teamIds = InviteExtrasRules.toggleTeam(teamIds, t.id) } label: {
                                if teamIds.contains(t.id) { Label(t.name, systemImage: "checkmark") } else { Text(t.name) }
                            }
                        }
                    }
                } label: {
                    extrasLabel("users-round", InviteExtrasRules.teamsLabel(teamIds.count), p)
                }
                .plainMenu()
                .fixedSize()
                .help(InviteExtrasRules.teamsTitle)
            }
            if !x.notebooks.isEmpty {
                Menu {
                    SwiftUI.Section(InviteExtrasRules.notebooksHeading) {
                        ForEach(x.notebooks, id: \.id) { n in
                            Button { give = InviteExtrasRules.toggleNotebook(give, n.id) } label: {
                                if give.contains(where: { $0.id == n.id }) { Label(n.name, systemImage: "checkmark") } else { Text(n.name) }
                            }
                        }
                    }
                } label: {
                    extrasLabel("book-open", InviteExtrasRules.notebooksLabel(give.count), p)
                }
                .plainMenu()
                .fixedSize()
                .help(InviteExtrasRules.notebooksTitle)
            }
            Spacer(minLength: 0)
        }
    }

    private func giveChip<Middle: View>(_ icon: String, _ text: String, _ removeLabel: String, _ p: Palette,
                                        remove: @escaping () -> Void, @ViewBuilder middle: () -> Middle) -> some View {
        HStack(spacing: 4) {
            Icon(icon, 12, p.text2.color)
            Text(text).font(.web(12, 500)).foregroundStyle(p.text2.color).lineLimit(1)
            middle()
            Button(action: remove) { Icon("x", 12, p.textMuted.color).frame(width: 18, height: 18) }
                .buttonStyle(PressStyle(radius: 9, pressed: p.bgPressed.color))
                .accessibilityLabel(removeLabel)
        }
        .padding(.leading, 7).padding(.trailing, 2).frame(height: 22)
        .background(p.bgHover.color, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
    }

    private func teamChip(_ id: String, _ x: InviteExtras, _ p: Palette) -> some View {
        let name = x.teams.first { $0.id == id }?.name
        return giveChip("users-round", InviteExtrasRules.teamChip(name), InviteExtrasRules.removeTeamLabel(name), p,
                        remove: { teamIds = InviteExtrasRules.toggleTeam(teamIds, id) }) { EmptyView() }
    }

    private func notebookChip(_ g: InviteExtrasRules.Give, _ x: InviteExtras, _ p: Palette) -> some View {
        let name = x.notebooks.first { $0.id == g.id }?.name
        return giveChip("book-open", InviteExtrasRules.notebookChip(name), InviteExtrasRules.removeNotebookLabel(name), p,
                        remove: { give = InviteExtrasRules.toggleNotebook(give, g.id) }) {
            Menu {
                ForEach(InviteExtrasRules.roles, id: \.self) { r in
                    Button { give = InviteExtrasRules.setRole(give, g.id, r) } label: {
                        if r == g.role { Label(InviteExtrasRules.roleLabel(r), systemImage: "checkmark") } else { Text(InviteExtrasRules.roleLabel(r)) }
                    }
                }
            } label: {
                Text(InviteExtrasRules.roleLabel(g.role)).font(.web(12, 500)).foregroundStyle(p.accent.color)
            }
            .plainMenu()
            .fixedSize()
            .accessibilityLabel(InviteExtrasRules.accessLabel(name))
        }
    }

    private func giveChips(_ x: InviteExtras, _ p: Palette) -> some View {
        FlowLayout(spacing: 6, lineSpacing: 6) {
            ForEach(teamIds, id: \.self) { id in teamChip(id, x, p) }
            ForEach(give, id: \.id) { g in notebookChip(g, x, p) }
        }
    }

    private static func grantRole(_ role: String) -> GrantRole {
        switch role {
        case "view": return .view
        case "manage": return .manage
        default: return .edit
        }
    }

    private func roleMenu(_ current: String, _ p: Palette, enabled: Bool = true, _ pick: @escaping (String) -> Void) -> some View {
        Menu {
            ForEach(roles, id: \.self) { r in Button(r.capitalized) { pick(r) } }
        } label: {
            HStack(spacing: 4) {
                Text(current.capitalized).font(.web(12.5, 500)).foregroundStyle(p.text2.color)
                if enabled { Icon("chevron-down", 12, p.textMuted.color) }
            }
            .padding(.horizontal, 8).frame(height: 28)
            .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(p.border.color, lineWidth: 1))
        }
        .disabled(!enabled)
        .plainMenu()
        .fixedSize()
    }

    @ViewBuilder private func list(_ p: Palette) -> some View {
        if let data {
            ListBox(count: data.members.count + data.invites.count, height: listHeight) {
                ForEach(data.members, id: \.id) { m in memberRow(m, p) }
                if !data.invites.isEmpty {
                    Text("PENDING INVITES").font(.web(11, 600)).tracking(0.5).foregroundStyle(p.textMuted.color)
                        .padding(.top, 10).padding(.bottom, 2)
                    ForEach(data.invites, id: \.email) { i in inviteLine(i, p) }
                }
            }
        } else if error == nil {
            SheetNote(text: "Loading…")
        }
    }

    private func memberRow(_ m: WorkspaceMember, _ p: Palette) -> some View {
        let me = m.id == session.user?.id
        // Only an owner changes or removes an owner or an admin (Q7).
        let editable = canManage && !blocked && !me && (myRole == "owner" || m.role == "member" || m.role == "viewer")
        return HStack(spacing: 6) {
            // Someone without a Notivelo account yet (a member of the identity core's organisation only) has no email here.
            PersonLine(name: m.name, email: m.email.isEmpty ? L10n.membersNoAccount : m.email, color: m.color, chip: me ? "you" : nil)
            roleMenu(m.role, p, enabled: editable) { setRole(m, $0) }
            if editable { sheetIconButton("x", "Remove \(m.name)", p) { remove(m) } }
        }
        .padding(.vertical, 4)
    }

    private func inviteLine(_ i: PendingInvite, _ p: Palette) -> some View {
        HStack(spacing: 6) {
            Circle().fill(p.bgSubtle.color).frame(width: 28, height: 28).overlay(Icon("mail", 14, p.textMuted.color))
            VStack(alignment: .leading, spacing: 1) {
                Text(i.email).font(.web(14)).foregroundStyle(p.text.color).lineLimit(1)
                Text("Invited as \(i.role)").font(.web(12)).foregroundStyle(p.textMuted.color)
            }
            Spacer(minLength: 0)
            Button { resend(i) } label: {
                Text("Resend").font(.web(12.5, 500)).foregroundStyle(p.text2.color).padding(.horizontal, 8).frame(height: 28)
            }
            .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
            sheetIconButton("x", "Cancel the invite for \(i.email)", p) { revoke(i) }
        }
        .padding(.vertical, 4)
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

    private static func code(_ e: Error) -> String? {
        if case let .Server(_, _, code)? = e as? CoreError { return code }
        return nil
    }

    private func fail(_ e: Error) {
        busy = false
        if !(e is CancellationError) {
            error = SessionModel.plainMessage(e)
            errorCode = Self.code(e)
        }
    }

    private func load() {
        guard let ws = session.workspaceId else { return }
        session.call({ try $0.workspacePeople(workspaceId: ws) }) { result in
            switch result {
            case let .success(d): data = d
            case let .failure(e): fail(e)
            }
        }
        // Online only: when it fails the role-based fallbacks stand (only "sign in again" is worth saying).
        session.call({ try $0.membershipPolicy(workspaceId: ws) }) { result in
            switch result {
            case let .success(p): policy = p
            case let .failure(e):
                if Self.code(e) == "core_reauth_required" { fail(e) }
            }
        }
        // The Teams and notebooks an invite can carry; none (or it can't be read): no pickers.
        session.call({ try $0.inviteExtras(workspaceId: ws) }) { result in
            switch result {
            case let .success(x):
                extras = x
                teamIds = teamIds.filter { id in x.teams.contains { $0.id == id } }
                give = give.filter { g in x.notebooks.contains { $0.id == g.id } }
            case .failure:
                extras = nil
                teamIds = []
                give = []
            }
        }
    }

    /// "Sign in again" (core_reauth_required): the same flow as SignInScreen's "Sign in with <core>"; it replaces this
    /// sign-in for the same account, then the list again.
    private func signInAgain() {
        error = nil
        errorCode = nil
        _Concurrency.Task { @MainActor in
            guard !session.busy, let url = await session.beginCoreSignIn() else {
                takeSessionError()
                return
            }
            do {
                let callback = try await webAuth.authenticate(using: url, callbackURLScheme: SessionModel.coreCallbackScheme, preferredBrowserSession: .shared)
                session.finishCoreSignIn(callback: callback) { ok in
                    if ok { load() } else { takeSessionError() }
                }
            } catch {
                // Cancelled by the person (or the sheet couldn't open): nothing changes.
            }
        }
    }

    /// The sign-in's failure (SessionModel.error, shown on the sign-in screen otherwise), here instead.
    private func takeSessionError() {
        guard let message = session.error else { return }
        error = message
        session.error = nil
    }

    /// The list again, and the session's own members (the assignee and share pickers read them).
    private func refresh() {
        busy = false
        load()
        session.loadLookups()
    }

    private func invite() {
        guard let ws = session.workspaceId else { return }
        let to = email.trimmingCharacters(in: .whitespaces)
        let r = role
        busy = true
        error = nil
        copied = false
        let teams = teamIds
        let notebooks = give.map { InviteNotebook(id: $0.id, role: Self.grantRole($0.role)) }
        session.call({ try $0.inviteMemberWith(workspaceId: ws, email: to, role: r, teamIds: teams, notebooks: notebooks) }) { result in
            switch result {
            case let .success(res):
                email = ""
                teamIds = []
                give = []
                if res.status == "invited" {
                    // Always offered, in case the email lands in spam or the server sends none.
                    inviteUrl = res.inviteUrl
                    shell.say(res.emailed ? "Invite sent to \(to). You can also copy the link." : "Invite created for \(to): copy the link.")
                } else {
                    inviteUrl = nil
                    shell.say("\(to) is a member now")
                }
                refresh()
            case let .failure(e): fail(e)
            }
        }
    }

    private func resend(_ i: PendingInvite) {
        guard let ws = session.workspaceId else { return }
        error = nil
        copied = false
        session.call({ try $0.resendInvite(workspaceId: ws, email: i.email) }) { result in
            switch result {
            case let .success(res):
                inviteUrl = res.inviteUrl
                shell.say(res.emailed ? "Invite sent again to \(i.email)" : "New link made for \(i.email): copy it.")
                load()
            case let .failure(e): fail(e)
            }
        }
    }

    private func revoke(_ i: PendingInvite) {
        guard let ws = session.workspaceId else { return }
        error = nil
        session.call({ try $0.revokeInvite(workspaceId: ws, email: i.email) }) { result in
            switch result {
            case .success: load()
            case let .failure(e): fail(e)
            }
        }
    }

    private func setRole(_ m: WorkspaceMember, _ r: String) {
        guard let ws = session.workspaceId, r != m.role else { return }
        error = nil
        session.call({ try $0.setMemberRole(workspaceId: ws, userId: m.id, role: r) }) { result in
            switch result {
            case .success:
                shell.say("\(m.name) is \(r) now")
                refresh()
            case let .failure(e): fail(e)
            }
        }
    }

    private func remove(_ m: WorkspaceMember) {
        guard let ws = session.workspaceId else { return }
        error = nil
        session.call({ try $0.removeMember(workspaceId: ws, userId: m.id) }) { result in
            switch result {
            case .success:
                shell.say("Removed \(m.name)")
                refresh()
            case let .failure(e): fail(e)
            }
        }
    }

    private func leave() {
        guard let ws = session.workspaceId else { return }
        busy = true
        error = nil
        session.call({ try $0.leaveWorkspace(workspaceId: ws) }) { result in
            switch result {
            case .success:
                shell.sheet = nil
                shell.say("You left the workspace")
                session.leftWorkspace(ws)
            case let .failure(e):
                confirmLeave = false
                fail(e)
            }
        }
    }
}

// MARK: Join by invite link

/// An invite link (InvitePage.tsx): paste the link or its last part, see what it is for, accept. The account's email
/// must be the invited one (the server says so otherwise).
struct JoinInviteCard: View {
    let token: String?
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var text = ""
    @State private var info: InviteInfo?
    @State private var shownToken = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool
    let theme = Theme.shared

    /// The token of a pasted link (`…/invite/<token>`) or the token itself.
    static func token(from text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        let path = URL(string: trimmed)?.pathComponents.filter { $0 != "/" } ?? []
        if let i = path.firstIndex(where: { $0 == "invite" || $0 == "invites" }), i + 1 < path.count { return path[i + 1] }
        return trimmed.split(separator: "/").last.map(String.init) ?? trimmed
    }

    var body: some View {
        let p = theme.chrome
        DialogCard(title: "Join with an invite link", width: width, close: { shell.sheet = nil }) {
            VStack(alignment: .leading, spacing: 12) {
                if let info {
                    infoBox(info, p)
                } else {
                    DialogField(label: "Invite link", placeholder: "Paste the link from your email", text: $text, icon: "link-2", focused: $focused) { look() }
                }
                if let error { SheetNote(text: error, danger: true) }
            }
        } foot: {
            DialogButton(title: "Cancel") { shell.sheet = nil }
            if let info {
                DialogButton(title: busy ? "Joining…" : (info.page != nil ? "Open the page" : "Join"), style: .primary, enabled: !busy && !info.expired) { accept() }
            } else {
                DialogButton(title: busy ? "Looking…" : "Continue", style: .primary,
                             enabled: !busy && !text.trimmingCharacters(in: .whitespaces).isEmpty) { look() }
            }
        }
        .onAppear {
            if let token, !token.isEmpty {
                text = token
                look()
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { focused = true }
            }
        }
    }

    private func infoBox(_ i: InviteInfo, _ p: Palette) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            if let page = i.page {
                Text("\(i.invitedByName) shared “\(page.title.isEmpty ? "Untitled" : page.title)” with you")
                    .font(.web(14, 500)).foregroundStyle(p.text.color)
                Text("In “\(i.workspaceName)”. You can \(page.canEdit ? "edit" : "view") it.").font(.web(13)).foregroundStyle(p.text2.color)
            } else {
                Text("\(i.invitedByName) invited you to “\(i.workspaceName)”").font(.web(14, 500)).foregroundStyle(p.text.color)
                Text("You join as \(i.role).").font(.web(13)).foregroundStyle(p.text2.color)
            }
            Text("Sent to \(i.email). Only that account can accept it.").font(.web(12.5)).foregroundStyle(p.textMuted.color)
            if i.expired { SheetNote(text: "This invite has expired. Ask for a new one.", danger: true) }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(p.bgSubtle.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
    }

    private func look() {
        let t = Self.token(from: text)
        guard !t.isEmpty, !busy else { return }
        busy = true
        error = nil
        session.call({ try $0.inviteInfo(token: t) }) { result in
            busy = false
            switch result {
            case let .success(i):
                info = i
                shownToken = t
            case let .failure(e):
                if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
            }
        }
    }

    private func accept() {
        busy = true
        error = nil
        let t = shownToken
        let name = info?.workspaceName ?? "the workspace"
        let isPage = info?.page != nil
        session.call({ try $0.acceptInvite(token: t) }) { result in
            busy = false
            switch result {
            case let .success(a):
                shell.sheet = nil
                session.joined(a)
                if let pageId = a.pageId { shell.open(page: pageId) }
                shell.say(isPage ? "The page is shared with you" : "You joined “\(name)”")
            case let .failure(e):
                if !(e is CancellationError) { error = SessionModel.plainMessage(e) }
            }
        }
    }
}
