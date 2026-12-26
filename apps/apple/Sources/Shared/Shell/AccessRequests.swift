import NotiveloCore
import SwiftUI

// "Request access" to a notebook (the web's RequestAccess.tsx and AccessRequestPage.tsx, v1.5.40). Someone who meets a page they
// cannot open asks the people who manage its notebook; they get a notification, open the request and Approve or Decline it.
// The words are the core's (`accessRequest…`, one copy for every app). The web shows a request as a page; here it is a dialog.

extension GrantRole {
    /// The server's word, as `AccessRequestRules` speaks of roles.
    var word: String {
        switch self {
        case .view: return "view"
        case .edit: return "edit"
        case .manage: return "manage"
        }
    }

    init?(word: String?) {
        switch word {
        case "view": self = .view
        case "edit": self = .edit
        case "manage": self = .manage
        default: return nil
        }
    }
}

extension AccessRequestRules {
    /// The request an `access_request` notification opens (its link is /w/<workspace>/requests/<id>); none for the others.
    static func requestId(_ n: AppNotification) -> String? {
        n.kind == "access_request" ? accessRequestIdInLink(link: n.link) : nil
    }

    /// Why asking failed, as the web words it.
    static func askError(_ error: Error) -> String {
        if case let .Server(status, message, _)? = error as? CoreError { return accessRequestAskError(status: status, message: message) }
        return SettingsMessage.text(error) ?? SessionModel.plainMessage(error)
    }

    static func actions(_ r: AccessRequest) -> Actions {
        actions(pending: r.status == .pending, canDecide: r.canDecide, mine: r.mine)
    }
}

extension Shell {
    /// Ask the server once whether it knows access requests ("Page not found" shows the button only then, as the web does).
    func checkAccessRequests(_ session: SessionModel) {
        guard !accessRequestsSupported else { return }
        session.call({ try $0.accessRequests() }) { [weak self] result in
            if case let .success(list) = result { self?.accessRequestsSupported = list.supported }
        }
    }
}

/// "Request access" on "Page not found" (shown once the server says it knows the feature); once asked, the "Access requested"
/// note with Withdraw.
struct RequestAccessBlock: View {
    let pageId: String
    let palette: Palette
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var busy = false

    var body: some View {
        let p = palette
        Group {
            if let r = shell.accessRequested[pageId] {
                VStack(spacing: 6) {
                    Text(accessRequestPendingNote(notebookName: r.notebookName)).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                        .multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true).frame(maxWidth: 360)
                    Button { withdraw(r) } label: {
                        Text(L10n.accessRequestWithdraw).font(.web(13, 500)).foregroundStyle(p.text2.color)
                            .padding(.horizontal, 10).frame(height: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                    .disabled(busy)
                    .accessibilityIdentifier("request-access-withdraw")
                }
                .accessibilityIdentifier("request-access-pending")
            } else {
                Button { shell.openSheet(.requestAccess(pageId), session, "Requesting access") } label: {
                    HStack(spacing: 6) {
                        Icon("key-round", 15, .white)
                        Text(L10n.accessRequestRequest).font(.web(14, 500)).foregroundStyle(.white)
                    }
                    .padding(.horizontal, 12).frame(height: 32)
                    .background(p.accentSolid.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("request-access-open")
            }
        }
    }

    private func withdraw(_ r: AccessRequest) {
        guard !busy else { return }
        busy = true
        let id = r.id
        session.call({ try $0.withdrawAccessRequest(id: id) }) { result in
            busy = false
            switch result {
            case .success:
                shell.accessRequested[pageId] = nil
                shell.say(L10n.accessRequestWithdrawn)
            case let .failure(e):
                if let message = SettingsMessage.text(e) { shell.say(message) }
            }
        }
    }
}

/// The ask dialog: View / Edit / Either, an optional message, "Send request".
struct RequestAccessCard: View {
    let pageId: String
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var role = AccessRequestRules.askDefault
    @State private var message = ""
    @State private var busy = false
    @State private var error: String?
    @FocusState private var focused: Bool
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        DialogCard(title: L10n.accessRequestRequest, description: accessRequestAskDescription(name: nil, page: true), width: width, close: close) {
            VStack(alignment: .leading, spacing: 12) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(L10n.accessRequestAskTo).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                    SegmentedPick(options: AccessRequestRules.askRoles, selected: role, palette: p) { role = $0 }
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text(L10n.accessRequestMessage).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                    TextField("", text: $message, prompt: Text(L10n.accessRequestMessageHint).foregroundStyle(p.textPlaceholder.color), axis: .vertical)
                        .font(.web(14)).foregroundStyle(p.text.color).tint(p.accent.color)
                        .lineLimit(3...6)
                        .focused($focused)
                        .padding(.horizontal, 10).padding(.vertical, 8)
                        .frame(minHeight: 72, alignment: .topLeading)
                        .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(focused ? p.accent.color : p.border.color, lineWidth: 1))
                        .accessibilityIdentifier("request-access-message")
                        .onChange(of: message) { _, text in
                            if text.count > AccessRequestRules.maxMessage { message = String(text.prefix(AccessRequestRules.maxMessage)) }
                        }
                }
                if let error { SheetNote(text: error, danger: true) }
            }
        } foot: {
            DialogButton(title: L10n.commonCancel) { close() }
            DialogButton(title: busy ? L10n.accessRequestSending : L10n.accessRequestSend, style: .primary, enabled: !busy) { send() }
        }
    }

    private func close() {
        if !busy { shell.sheet = nil }
    }

    private func send() {
        guard !busy else { return }
        busy = true
        error = nil
        let page = pageId
        let asked = GrantRole(word: AccessRequestRules.askRole(role))
        let text = AccessRequestRules.message(message)
        session.call({ try $0.requestNotebookAccess(notebookId: nil, pageId: page, role: asked, message: text) }) { result in
            busy = false
            switch result {
            case let .success(r):
                shell.accessRequested[page] = r
                shell.sheet = nil
                shell.say(accessRequestSentText(request: r))
            case let .failure(e):
                error = AccessRequestRules.askError(e)
            }
        }
    }
}

/// The request a notification opens: who asked for which notebook, then Approve / Decline (for someone who manages it) or where
/// it stands (and "Withdraw request" for who asked).
struct AccessRequestCard: View {
    let id: String
    let width: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var request: AccessRequest?
    @State private var missing: (title: String, text: String)?
    @State private var role = 0
    @State private var busy = false
    let theme = Theme.shared

    var body: some View {
        Group {
            if let r = request {
                loaded(r)
            } else if let missing {
                DialogCard(title: missing.title, description: missing.text, width: width, close: close, hasBody: false) { EmptyView() } foot: {
                    DialogButton(title: L10n.commonClose, style: .secondary) { close() }
                }
            } else {
                DialogCard(title: L10n.accessRequestTitle, description: L10n.accessRequestLoading, width: width, close: close, hasBody: false, hasFoot: false) { EmptyView() } foot: { EmptyView() }
            }
        }
        .onAppear(perform: load)
    }

    @ViewBuilder private func loaded(_ r: AccessRequest) -> some View {
        let p = theme.chrome
        let actions = AccessRequestRules.actions(r)
        DialogCard(title: r.notebookName, description: L10n.accessRequestTitleIn(workspace: r.workspaceName), width: width, close: close) {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .top, spacing: 10) {
                    AvatarView(name: r.requesterName, color: PlatformColor(css: "#8a8f98"), size: 30)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(accessRequestWho(request: r)).font(.web(14)).foregroundStyle(p.text.color)
                            .fixedSize(horizontal: false, vertical: true)
                        Text(accessRequestAskedLine(request: r, ago: InboxCard.ago(r.createdAt))).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if !r.message.isEmpty {
                    Text(r.message).font(.web(14)).foregroundStyle(p.text2.color).fixedSize(horizontal: false, vertical: true)
                        .padding(.leading, 12).padding(.vertical, 4)
                        .overlay(alignment: .leading) { Rectangle().fill(p.border.color).frame(width: 3) }
                        .accessibilityIdentifier("access-request-message")
                }
                if actions == .decide {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(accessRequestGiveLabel(request: r)).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                        SegmentedPick(options: AccessRequestRules.decideRoles, selected: role, palette: p) { role = $0 }
                        SheetNote(text: accessRequestRoleHelp(role: given))
                    }
                } else {
                    Text(accessRequestOutcome(request: r, ago: r.decidedAt.map(InboxCard.ago) ?? "")).font(.web(14)).foregroundStyle(p.text.color)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("access-request-outcome")
                }
            }
        } foot: {
            switch actions {
            case .decide:
                DialogButton(title: L10n.accessRequestDecline, style: .secondary, enabled: !busy) { decide(r, approve: false) }
                DialogButton(title: L10n.accessRequestApprove, style: .primary, enabled: !busy) { decide(r, approve: true) }
            case .withdraw:
                DialogButton(title: L10n.accessRequestWithdrawRequest, style: .secondary, enabled: !busy) { withdraw(r) }
                DialogButton(title: L10n.commonClose) { close() }
            case .none:
                DialogButton(title: L10n.commonClose, style: .secondary) { close() }
            }
        }
    }

    private var given: GrantRole { GrantRole(word: AccessRequestRules.decideRole(role)) ?? .view }

    private func close() {
        if !busy { shell.sheet = nil }
    }

    private func load() {
        let id = id
        session.call({ try $0.accessRequest(id: id) }) { result in
            switch result {
            case let .success(r):
                if request == nil { role = AccessRequestRules.decideIndex(r.role?.word) }
                request = r
                missing = nil
            case let .failure(e):
                request = nil
                if case let .Server(status, _, _)? = e as? CoreError, status == 404 {
                    missing = (L10n.accessRequestNotFound, L10n.accessRequestNotFoundText)
                } else {
                    missing = (L10n.accessRequestTitle, SettingsMessage.text(e) ?? SessionModel.plainMessage(e))
                }
            }
        }
    }

    private func decide(_ r: AccessRequest, approve: Bool) {
        guard !busy else { return }
        busy = true
        let id = r.id
        let role = given
        let work: (Core) throws -> AccessRequest = { core in
            if approve { return try core.approveAccessRequest(id: id, role: role) }
            return try core.declineAccessRequest(id: id)
        }
        session.call(work) { result in
            busy = false
            switch result {
            case let .success(done):
                request = done
                shell.say(approve ? accessRequestApprovedText(request: r, role: role) : accessRequestDeclinedText(request: r))
            case let .failure(e):
                // Someone else decided meanwhile, or the requester left: say so and show the request as it is now.
                if let message = SettingsMessage.text(e) { shell.say(message) }
                load()
            }
        }
    }

    private func withdraw(_ r: AccessRequest) {
        guard !busy else { return }
        busy = true
        let id = r.id
        session.call({ try $0.withdrawAccessRequest(id: id) }) { result in
            busy = false
            switch result {
            case .success:
                shell.accessRequested = shell.accessRequested.filter { $0.value.id != id }
                shell.say(L10n.accessRequestWithdrawn)
            case let .failure(e):
                if let message = SettingsMessage.text(e) { shell.say(message) }
            }
            load()
        }
    }
}
