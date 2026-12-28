import NotiveloCore
import SwiftUI

extension AccountDeletionPreview {
    /// Password, the shared account's page, or shared without a usable address (`DeleteAccountStep`).
    var step: DeleteAccountStep { .from(confirm: deleteConfirm, url: sharedDeleteUrl) }
    /// What the server calls the shared account ("Notivelo account" when it didn't say).
    var providerName: String { sharedProvider ?? L10n.accountDeleteSharedProvider }
}

enum DeleteAccountLook {
    static let app = "Notivelo"
    /// Corpus mode has no server: the look state `delete-account-shared` shows an account on the shared login.
    static var sharedState: Bool { LookData.state == "delete-account-shared" }

    static func preview() -> AccountDeletionPreview {
        var p = AccountDeletionPreview(
            deletedWorkspaces: [DeletionWorkspace(id: "demos-space", name: "Demo’s Space")],
            transferredWorkspaces: [TransferredWorkspace(id: "demo-team", name: "Demo Team", newOwnerName: "Ana Silva")],
            sharedOwnership: [],
            leftWorkspaces: [DeletionWorkspace(id: "product", name: "Product")],
            privateNotebooks: 1)
        if sharedState {
            p.deleteConfirm = "shared"
            p.sharedDeleteUrl = "https://account.example.com/account/delete?app=notivelo"
            p.deletedWorkspaces = [DeletionWorkspace(id: "demos-space", name: "Demo’s Space", hasOthers: false)]
            p.blockedWorkspaces = [DeletionWorkspace(id: "choir", name: "Riverside Choir")]
            p.closingWorkspaces = [DeletionWorkspace(id: "drafts", name: "Recipe drafts")]
        }
        return p
    }
}

/// Settings > Profile > the web's danger zone (src/components/DeleteAccount.tsx): the card with "Delete account…". For an
/// account on the shared login the text says that the whole account goes, in every app (the web's `introShared`).
struct DeleteAccountSettingsCard: View {
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var preview: AccountDeletionPreview?
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let shared = preview?.step.isShared == true
        SettingsCard(title: "Delete account",
                     detail: shared
                         ? L10n.accountDeleteIntroShared(app: DeleteAccountLook.app, provider: preview?.providerName ?? L10n.accountDeleteSharedProvider)
                         : "Permanently deletes your Notivelo account. This can’t be undone, and we can’t recover it for you.") {
            Button { shell.sheet = .deleteAccount } label: {
                HStack(spacing: 6) {
                    Icon("trash", 15, p.danger.color)
                    Text("Delete account…").font(.web(14, 500)).foregroundStyle(p.danger.color)
                }
                .padding(.horizontal, 12).frame(height: 32)
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.danger.color.opacity(0.5), lineWidth: 1))
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
        }
        .onAppear {
            if session.preview { preview = DeleteAccountLook.preview(); return }
            session.call({ try $0.accountDeletionPreview() }) { result in
                if case let .success(p) = result { preview = p }
            }
        }
    }
}

/// The confirmation sheet: what is deleted, what stays, what happens to each workspace (the server's preview), then the
/// password and the red button. On success the core has signed out: the app goes back to its sign-in screen.
/// An account on the shared login (`DeleteAccountStep`) has no password field: the red button opens the server's page for
/// it in the system browser, where the whole account is deleted; nothing is deleted here.
struct DeleteAccountCard: View {
    let width: CGFloat
    let maxBodyHeight: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var preview: AccountDeletionPreview?
    @State private var password = ""
    @State private var busy = false
    @State private var error: String?
    /// The preview has answered (or failed): only then is it known whether this account has a password to ask for.
    @State private var loaded = false
    @State private var bodyHeight: CGFloat = 0
    @FocusState private var focused: Bool
    let theme = Theme.shared

    private func names(_ list: [DeletionWorkspace]) -> String { list.map { "“\($0.name)”" }.joined(separator: ", ") }

    private func line(_ head: String, _ rest: String, _ p: Palette) -> some View {
        var a = AttributedString(head + " ")
        a.font = .web(13, 600)
        var b = AttributedString(rest)
        b.font = .web(13)
        a.append(b)
        return Text(a).foregroundStyle(p.text2.color).fixedSize(horizontal: false, vertical: true)
    }

    private var step: DeleteAccountStep { preview?.step ?? .password }
    private var provider: String { preview?.providerName ?? L10n.accountDeleteSharedProvider }
    /// " Right now that is: …": the organisations the deletion is refused for, after the "Refused:" text.
    private var refusedNames: String {
        guard let blocked = preview?.blockedWorkspaces, !blocked.isEmpty else { return "" }
        return " " + L10n.accountDeleteSharedOwnerNames(names: names(blocked))
    }

    var body: some View {
        let p = theme.chrome
        let step = step
        DialogCard(title: step.isShared ? L10n.accountDeleteDialogTitleShared : "Delete your account?",
                   description: step.isShared
                       ? L10n.accountDeleteDialogShared(provider: provider, app: DeleteAccountLook.app)
                       : "This permanently deletes your Notivelo account and everything listed below. Enter your password to confirm.",
                   width: width, close: close) {
            VStack(alignment: .leading, spacing: 12) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        line("Deleted:", "your sign-in, your private notebooks with their pages, tasks, comments and files, your private tasks, reminders, notifications and devices, and any invitations you sent or received.", p)
                        line("Stays:", "what you shared with others in workspaces that continue: pages, tasks, comments and files. They show “Deleted user” as the author, and tasks assigned to you become unassigned.", p)
                        if step.isShared {
                            line(L10n.accountDeleteSharedHowLabel, L10n.accountDeleteSharedHowText(provider: provider), p)
                            line(L10n.accountDeleteSharedOwnerLabel, L10n.accountDeleteSharedOwnerText + refusedNames, p)
                        }
                        if let preview {
                            // Deleted for everyone (others are in it; also what an older server's list means) or only the account's own.
                            let forEveryone = preview.deletedWorkspaces.filter { $0.hasOthers != false }
                            let alone = preview.deletedWorkspaces.filter { $0.hasOthers == false }
                            if !forEveryone.isEmpty {
                                line("Workspaces deleted for everyone", "(you own them and there is no admin to hand them to): \(names(forEveryone)).", p)
                            }
                            if !alone.isEmpty {
                                line(L10n.accountDeleteWsDeletedAloneLabel, L10n.accountDeleteWsDeletedAloneText(names: names(alone)), p)
                            }
                            if !preview.closingWorkspaces.isEmpty {
                                line(L10n.accountDeleteWsClosingLabel, L10n.accountDeleteWsClosingText(names: names(preview.closingWorkspaces)), p)
                            }
                            if !preview.transferredWorkspaces.isEmpty {
                                line("Handed over:", preview.transferredWorkspaces.map { "“\($0.name)” to \($0.newOwnerName)" }.joined(separator: ", ") + ".", p)
                            }
                            if !preview.sharedOwnership.isEmpty {
                                line("Other owners carry on:", names(preview.sharedOwnership) + ".", p)
                            }
                            if !preview.leftWorkspaces.isEmpty {
                                line("You leave:", names(preview.leftWorkspaces) + ".", p)
                            }
                            if preview.privateNotebooks > 0 {
                                line("Private notebooks deleted with their contents:", "\(preview.privateNotebooks).", p)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(GeometryReader { g in
                        Color.clear
                            .onAppear { bodyHeight = g.size.height }
                            .onChange(of: g.size.height) { _, h in bodyHeight = h }
                    })
                }
                .frame(height: min(max(bodyHeight, 20), maxBodyHeight))
                if !loaded {
                    // Until the preview says which kind of account this is, neither the password nor the page is offered.
                    EmptyView()
                } else if step == .password {
                    DialogField(label: "Password", placeholder: "", text: $password, secure: true, focused: $focused) { submit() }
                } else if step == .sharedUnavailable {
                    SheetNote(text: L10n.accountDeleteSharedUnavailable(provider: provider, app: DeleteAccountLook.app), danger: true)
                }
                if let error { SheetNote(text: error, danger: true) }
            }
        } foot: {
            DialogButton(title: "Cancel", enabled: !busy) { close() }
            if case let .shared(url) = step {
                DialogButton(title: L10n.accountDeleteSharedButton(provider: provider), style: .danger, enabled: !busy) { openSharedPage(url) }
            } else if step == .password {
                DialogButton(title: busy ? "Deleting…" : "Delete my account", style: .danger,
                             enabled: loaded && !password.isEmpty && !busy) { submit() }
            }
        }
        .onAppear { load() }
    }

    private func load() {
        if session.preview { preview = DeleteAccountLook.preview(); loaded = true; return }
        session.call({ try $0.accountDeletionPreview() }) { result in
            // A preview that can't be read leaves the sheet as it was (the lists are simply missing).
            if case let .success(p) = result { preview = p }
            loaded = true
        }
    }

    /// The server's page for the shared account, in the system browser; the sheet closes, and nothing is deleted here.
    private func openSharedPage(_ url: URL) {
        if session.preview { error = "Corpus mode has no account to delete."; return }
        #if canImport(UIKit)
        UIApplication.shared.open(url)
        #else
        NSWorkspace.shared.open(url)
        #endif
        shell.sheet = nil
    }

    private func close() {
        if !busy { shell.sheet = nil }
    }

    /// What is known when DELETE said `delete_at_core` and the preview hasn't been read again yet: shared, no address.
    private func sharedFallback() -> AccountDeletionPreview {
        var p = preview ?? AccountDeletionPreview(deletedWorkspaces: [], transferredWorkspaces: [], sharedOwnership: [],
                                                  leftWorkspaces: [], privateNotebooks: 0)
        p.deleteConfirm = "shared"
        p.sharedDeleteUrl = nil
        return p
    }

    private func submit() {
        guard !password.isEmpty, !busy else { return }
        if session.preview { error = "Corpus mode has no account to delete."; return }
        busy = true
        error = nil
        let pw = password
        session.deleteAccount(password: pw) { result in
            busy = false
            guard case let .failure(e) = result, !(e is CancellationError) else { return }
            if case let .Server(status, _, code)? = e as? CoreError, status == 401, code == "wrong_password" {
                error = "Current password is incorrect."
            } else if case let .Server(_, _, code)? = e as? CoreError, code == DeleteAccountStep.deleteAtCore {
                // The account is on the shared login after all (the preview was from an older server or failed):
                // nothing was deleted. Leave the password form for good and read the preview again for the page.
                password = ""
                preview = sharedFallback()
                load()
            } else {
                error = SettingsMessage.text(e) ?? SessionModel.plainMessage(e)
            }
        }
    }
}
