import SwiftUI

/// The shell's reactions to links, invites, workspace and route changes (split out of `AppShell.body`, whose modifier
/// chain was too long for the type-checker in Xcode 27).
struct ShellRouting: ViewModifier {
    let shell: Shell
    let session: SessionModel

    /// What `followInvite` depends on: the kept invite, the workspace list, and whether the server's list is still coming.
    private var inviteWatch: [String] {
        guard let invite = session.pendingInvite else { return [] }
        return [invite.token, invite.workspaceId ?? "", invite.pageId ?? "", session.loading ? "loading" : ""] + session.workspaces.map(\.id)
    }

    /// Whether the page tree has not arrived yet (a named Bool keeps the `onChange` below cheap to type-check).
    private var treeMissing: Bool { session.tree == nil }

    // Two stages, each type-checked on its own: Xcode 26 on the Intel build Mac gave up on the single chain ("unable to
    // type-check this expression in reasonable time"). Same modifiers, same order.
    func body(content: Content) -> some View {
        history(routes(links(content)))
    }

    /// Page-link actions, links into the app and invites.
    private func links<V: View>(_ content: V) -> some View {
        content
            // Page-link pills in the canvases: Open goes to the page here; Copy link takes its web address.
            .onAppear {
                PageLinkActions.open = { [weak shell] id in shell?.open(page: id) }
                // notivelo://… and this server's own page / list addresses in a note open here, as from outside the app.
                PageLinkActions.openInApp = { [weak session] url in
                    guard let session else { return false }
                    let scheme = url.scheme?.lowercased()
                    if scheme == "http" || scheme == "https" {
                        guard let host = url.host?.lowercased(), host == session.host.lowercased() else { return false }
                    } else if scheme != "notivelo" {
                        return false
                    }
                    guard let link = DeepLink.parse(url) else { return false }
                    session.pendingLink = link
                    return true
                }
                PageLinkActions.address = { [weak shell, weak session] id in
                    guard let shell, let session else { return nil }
                    return shell.pageLink(id, session)
                }
            }
            // A link into the app (notivelo://…, or the web address of a page): to its workspace, then the page or list.
            .onChange(of: session.pendingLink, initial: true) { _, link in
                guard let link, session.phase == .signedIn else { return }
                if shell.follow(link, session) { session.pendingLink = nil; ShotArgs.afterLink(shell, session) }
            }
            .onChange(of: session.tree?.pages.count) {
                guard let link = session.pendingLink, session.phase == .signedIn else { return }
                if shell.follow(link, session) { session.pendingLink = nil; ShotArgs.afterLink(shell, session) }
            }
            // An invite link opened in the app (NotiveloApp.onOpenURL), kept through sign-up and the email check: its workspace
            // opens when joined already (at sign-up, on confirming), else the Join dialog (`SessionModel.followInvite`).
            .onChange(of: inviteWatch, initial: true) { session.followInvite(shell) }
    }

    /// Back / Forward (`NavBack.swift`): what is shown goes into the window's history.
    private func history<V: View>(_ content: V) -> some View {
        content
            .onChange(of: shell.route, initial: true) { shell.recordPlace(session) }
            .onChange(of: shell.notebookId) { shell.recordPlace(session) }
            .onChange(of: shell.phoneNotebook) { shell.recordPlace(session) }
            .onChange(of: session.user?.id) { old, _ in
                guard old != nil else { return }
                shell.forgetPlaces()
                shell.recordPlace(session)
            }
    }

    /// The open workspace, saved views, where things reopen, the launch route and task views.
    private func routes<V: View>(_ content: V) -> some View {
        content
            // The open workspace (where members, tags, templates, trash come from) follows what is open: no switcher, every
            // workspace's notebooks and tasks show together. Saved views belong to the person, above workspaces: they are read
            // again when the server says they changed (`SavedViewsHub`), and start over for another person.
            .onChange(of: session.viewsVersion) {
                if shell.views.loaded { shell.views.load(session, force: true) }
            }
            .onChange(of: session.user?.id) {
                shell.views.reset()
                if case .tasks = shell.route { shell.views.load(session) }
            }
            .onChange(of: shell.notebookId, initial: true) { _, nb in
                session.focusNotebook(nb)
            }
            .onChange(of: shell.route) { _, route in
                switch route {
                case let .page(id): if let ws = session.workspaceOf(page: id) { session.focusWorkspace(ws) }
                case let .section(id): if let ws = session.workspaceOf(section: id) { session.focusWorkspace(ws) }
                default: break
                }
            }
            // Where things reopen next time (`NavMemory.swift`): the area, the Notes place, each notebook's last page.
            .onChange(of: shell.route, initial: true) { _, route in
                NavMemory.record(route, notebook: shell.notebookId, phoneNotebook: shell.phoneNotebook, session: session)
                WorkspaceMemory.record(route, notebook: shell.phoneNotebook ?? shell.notebookId, session: session)
            }
            .onChange(of: shell.phoneNotebook) {
                if shell.route == .notes {
                    NavMemory.record(.notes, notebook: shell.notebookId, phoneNotebook: shell.phoneNotebook, session: session)
                    WorkspaceMemory.record(.notes, notebook: shell.phoneNotebook ?? shell.notebookId, session: session)
                }
            }
            .onChange(of: shell.notebookId) {
                if shell.route == .notes {
                    NavMemory.record(.notes, notebook: shell.notebookId, phoneNotebook: shell.phoneNotebook, session: session)
                    WorkspaceMemory.record(.notes, notebook: shell.phoneNotebook ?? shell.notebookId, session: session)
                }
            }
            // Launched into last time's page or section: still there once the tree is known?
            .onChange(of: treeMissing, initial: true) { shell.checkLaunchRoute(session) }
            // Each task view opens clean (its own defaults); a saved view opens as stored. Leaving a view drops its filters.
            .onChange(of: shell.route) { old, new in
                shell.bulk.end()
                if case let .tasks(list) = new, old != new {
                    if shell.views.opening {
                        shell.views.opening = false
                    } else {
                        shell.openTaskView(list, session)
                    }
                    shell.views.load(session)
                }
            }
    }
}
