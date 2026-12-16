import SwiftUI

/// The shell's reactions to links, invites, workspace and route changes (split out of `AppShell.body`, whose modifier
/// chain was too long for the type-checker in Xcode 27).
struct ShellRouting: ViewModifier {
    let shell: Shell
    let session: SessionModel

    func body(content: Content) -> some View {
        content
            // A link into the app (notivelo://…, or the web address of a page): to its workspace, then the page or list.
            .onChange(of: session.pendingLink, initial: true) { _, link in
                guard let link, session.phase == .signedIn else { return }
                if shell.follow(link, session) { session.pendingLink = nil }
            }
            .onChange(of: session.tree?.pages.count) {
                guard let link = session.pendingLink, session.phase == .signedIn else { return }
                if shell.follow(link, session) { session.pendingLink = nil }
            }
            // An invite link opened in the app (NotiveloApp.onOpenURL): the join dialog, with the link looked up.
            .onChange(of: session.pendingInvite, initial: true) { _, token in
                guard let token, session.phase == .signedIn else { return }
                session.pendingInvite = nil
                shell.menu = nil
                shell.sheet = .joinInvite(token)
            }
            .onChange(of: session.workspaceId) {
                switch shell.route {
                case .page, .trashedPage: if !session.preview { shell.route = .notes }
                default: break
                }
                shell.calStatus = .open
                shell.calTags = []
                shell.calWho = .mine
                shell.tv.reset()
                shell.views.reset()
                shell.workspaceEntered(session)
                if case .tasks = shell.route { shell.views.load(session) }
            }
            // The workspace's remembered place opens once its tree is there.
            .onChange(of: session.tree?.pages.count) { shell.applyPendingPlace(session) }
            // Status is Open each time a task view is opened.
            .onChange(of: shell.route) { old, new in
                shell.rememberPlace(session)
                shell.bulk.clear()
                if case .tasks = new, old != new {
                    if shell.views.keepStatus { shell.views.keepStatus = false } else { shell.tv.status = .open }
                    shell.views.load(session)
                }
            }
    }
}
