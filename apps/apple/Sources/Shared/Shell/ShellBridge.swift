import Foundation
import NotiveloCore
import Observation

/// How the Mac's main menu reaches the open window's shell (menu items are built outside the view tree). The shell
/// attaches itself when it appears. iPad/iPhone don't use it.
@Observable
final class ShellBridge {
    static let shared = ShellBridge()
    @ObservationIgnored private(set) weak var shell: Shell?
    @ObservationIgnored private(set) weak var session: SessionModel?
    private(set) var attached = false
    /// Quick capture was asked for while no window was open: the window that comes opens it.
    @ObservationIgnored private var pendingQuickCapture = false
    /// Every window's shell that is still open (the menus fall back to another one when the front window closes).
    @ObservationIgnored private var open: [WeakShell] = []

    private struct WeakShell { weak var shell: Shell? }

    /// A window appeared or became the key window: the menus go to its shell from now on.
    func attach(_ shell: Shell, _ session: SessionModel) {
        self.shell = shell
        self.session = session
        attached = true
        open.removeAll { $0.shell == nil || $0.shell === shell }
        open.append(WeakShell(shell: shell))
        if pendingQuickCapture {
            pendingQuickCapture = false
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.quickAdd(onPage: false) }
        }
    }

    /// A window closed: the menus go to the window that was in front before it, if one is left.
    func detach(_ shell: Shell) {
        open.removeAll { $0.shell == nil || $0.shell === shell }
        guard self.shell === shell else { return }
        self.shell = open.last?.shell
        attached = self.shell != nil
    }

    // MARK: Create

    /// The section a new page goes in: the open page's or section, else the notebook's first.
    private var targetSection: String? {
        guard let shell, let session else { return nil }
        let tree = session.shownTree
        if case let .section(id) = shell.route { return id }
        if case let .page(id) = shell.route, let s = tree?.pages.first(where: { $0.id == id })?.sectionId { return s }
        guard let nb = currentNotebook(tree, shell), let tree else { return nil }
        return TreeIndex(tree).sections(in: nb).first?.id
    }

    func newPage() {
        guard let shell, let session else { return }
        guard let section = targetSection else { shell.say("Create a section first."); return }
        shell.newPage(in: section, session)
    }

    func newSection() {
        guard let shell, let session, let nb = currentNotebook(session.shownTree, shell) else { return }
        shell.newSection(in: nb.id, parent: nil, session)
    }

    func newNotebook() {
        guard let shell, let session else { return }
        shell.newNotebook(session)
    }

    // MARK: The open page and the workspace (File menu)

    func sharePage() {
        guard let shell, let session else { return }
        guard case let .page(id) = shell.route else { shell.say("Open a page first."); return }
        shell.openSheet(.sharePage(id), session, "Sharing")
    }

    func versionHistory() {
        guard let shell, let session else { return }
        guard case let .page(id) = shell.route else { shell.say("Open a page first."); return }
        shell.openSheet(.history(id), session, "Version history")
    }

    func showTrash() {
        guard let shell, let session else { return }
        shell.openSheet(.trash, session, "Trash")
    }

    func lockPagesNow() {
        guard let session else { return }
        session.lockNow()
        shell?.say("Locked pages are locked.")
    }

    // MARK: Go

    func showNotes() {
        guard let shell, let session else { return }
        switch shell.route {
        case .page, .section, .notes, .trashedPage: shell.route = .notes
        default: shell.showNotes(session)
        }
    }
    func goHistory(back: Bool) { if let shell, let session { shell.goHistory(back: back, session) } }
    func showTasks(_ list: Shell.TaskList) { shell?.route = .tasks(list) }
    /// ⇧⌘C (View ▸ Show as Calendar / List): the Tasks view shown the other way (Calendar is part of Tasks).
    func togglePresentation() { if let shell, let session { shell.togglePresentation(session) } }
    func search() { shell?.openSearch() }
    func toggleSidebar() { shell?.toggleSidebar() }
    func cycleRegion(back: Bool) { shell?.cycleRegion(back: back) }
    func toggleRibbon() { shell?.ribbonCollapsed.toggle() }
    func signOut() { session?.signOut() }

    // MARK: Zoom (the page canvas)

    func zoom(by factor: Double) {
        guard let shell else { return }
        shell.zoom = min(3, max(0.5, (shell.zoom * factor * 100).rounded() / 100))
    }

    func zoomActual() { shell?.zoom = 1 }
}

extension Shell {
    /// The live page open in this window (nil on other screens and for the sample pages of the screenshots).
    var livePageId: String? {
        guard case let .page(id) = route, !id.hasPrefix("corpus:") else { return nil }
        return id
    }
}

extension ShellBridge {
    /// The menu bar icon and the global shortcut: quick add now, or once the window is there.
    func quickCapture() {
        if shell != nil { quickAdd(onPage: false) } else { pendingQuickCapture = true }
    }
}

extension ShellBridge {
    /// File > New Task (and the palette's and Q's "New task"): on an open page the task goes on that page, as the web's
    /// `tasks.new` (`ui.openQuickAdd(pageId ? { pageId } : {})`).
    func newTask() { quickAdd(onPage: true) }

    /// Quick Add; `onPage`: with the open page (Quick Capture, from outside the app, makes a task of its own).
    func quickAdd(onPage: Bool) {
        guard let shell, let session else { return }
        shell.openQuickAdd(session, pageId: onPage ? shell.livePageId : nil)
    }

    func openSettings(_ section: String? = nil) { shell?.openSettings(section) }

    /// Help > Send Feedback.
    func sendFeedback() {
        guard let shell, let session else { return }
        shell.openFeedback(session)
    }

    /// File > Print and Export as PDF: the open page, or the task list on screen.
    func printPage() {
        guard let shell, let session else { return }
        if case .tasks = shell.route { shell.printTasks(session); return }
        guard case .page = shell.route else { return }
        shell.printPage(session)
    }

    func exportPDF() {
        guard let shell, let session else { return }
        guard case .page = shell.route else { shell.say("Open a page first."); return }
        shell.exportPDF(session)
    }
}
