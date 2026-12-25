import NotiveloCore
import SwiftUI

// Back and Forward through what this window has shown, as in a browser. The history itself (what is pushed, what is
// skipped) is the core's `NavHistory`, shared with Windows; this file says which place the shell is showing, which places
// are gone, and how to show one again. One per window, in memory only.

extension Shell {
    /// The place on screen; nil for what is not returned to (a page in the Trash).
    var navPlace: NavPlace? {
        switch route {
        case let .page(id): return NavPlace(kind: .page, id: id, notebook: notebookId)
        case let .section(id): return NavPlace(kind: .section, id: id, notebook: notebookId)
        // The phone's Notes drills into `phoneNotebook`; the sidebar layouts show `notebookId`'s overview.
        case .notes:
            let id = NotesPlace.notebook(phoneLayout: phoneLayout, phoneNotebook: phoneNotebook, notebookId: notebookId)
            return NavPlace(kind: .notebook, id: id, notebook: notebookId)
        case let .tasks(list): return NavPlace(kind: .tasks, id: list.rawValue, notebook: nil)
        case .settings: return NavPlace(kind: .settings, id: "", notebook: nil)
        case .trashedPage: return nil
        }
    }

    /// Call when the route or the shown notebook changed (the same place again adds nothing).
    func recordPlace(_ session: SessionModel) {
        guard var place = navPlace else { historyVersion += 1; return }
        // A page or section names its own notebook, which can be another than the one the sidebar showed a moment ago.
        switch route {
        case let .page(id):
            if let section = session.shownTree?.pages.first(where: { $0.id == id })?.sectionId,
               let nb = session.shownTree?.sections.first(where: { $0.id == section })?.notebookId { place.notebook = nb }
        case let .section(id):
            if let nb = session.shownTree?.sections.first(where: { $0.id == id })?.notebookId { place.notebook = nb }
        default: break
        }
        history.visit(place: place)
        historyVersion += 1
    }

    /// The recorded places that were deleted or are no longer shared with this person (none while the tree is loading).
    private func gonePlaces(_ session: SessionModel) -> [NavPlace] {
        guard let tree = session.shownTree else { return [] }
        let pages = Set(tree.pages.map(\.id)).union(session.sharedPages.map(\.id))
        let sections = Set(tree.sections.map(\.id))
        let notebooks = Set(tree.notebooks.map(\.id))
        return history.places().filter { place in
            switch place.kind {
            case .page: return !pages.contains(place.id)
            case .section: return !sections.contains(place.id)
            case .notebook: return !place.id.isEmpty && !notebooks.contains(place.id)
            case .tasks, .calendar, .settings: return false
            }
        }
    }

    /// Whether the Back (or Forward) button has somewhere to go.
    func canGoHistory(back: Bool, _ session: SessionModel) -> Bool {
        _ = historyVersion
        return history.canGo(back: back, current: navPlace, gone: gonePlaces(session))
    }

    func goHistory(back: Bool, _ session: SessionModel) {
        guard let place = history.go(back: back, current: navPlace, gone: gonePlaces(session)) else { return }
        menu = nil
        searchOpen = false
        taskDetailId = nil
        drawerOpen = false
        bulk.end()
        let notebook = place.notebook.flatMap { id in session.shownTree?.notebooks.contains { $0.id == id } == true ? id : nil }
        switch place.kind {
        case .page:
            if let notebook { notebookId = notebook }
            open(page: place.id)
        case .section:
            if let notebook {
                notebookId = notebook
                if phoneLayout { phoneNotebook = notebook }
            }
            route = .section(place.id)
        case .notebook:
            if phoneLayout {
                phoneNotebook = place.id.isEmpty ? nil : place.id
                // As a tap on the notebook does (`openNotebook`): the workspace in focus follows the notebook shown.
                if !place.id.isEmpty { notebookId = place.id }
            } else {
                phoneNotebook = nil
                if !place.id.isEmpty { notebookId = place.id }
            }
            route = .notes
        case .tasks:
            if let list = TaskList(rawValue: place.id) { route = .tasks(list) }
        case .calendar:
            route = .tasks(.my)
            tv.presentation = .calendar
        case .settings:
            if route != .settings { routeBeforeSettings = route }
            route = .settings
        }
        historyVersion += 1
    }

    /// Another account: its places are not this person's.
    func forgetPlaces() {
        history.clear()
        historyVersion += 1
    }
}

/// The Back and Forward buttons, small, at the left of the ribbon (and of its collapsed strip).
struct HistoryButtons: View {
    var height: CGFloat = 28
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    let theme = Theme.shared

    var body: some View {
        HStack(spacing: 0) {
            button(back: true, "arrow-left", L10n.historyBack, "nav-back")
            button(back: false, "arrow-right", L10n.historyForward, "nav-forward")
        }
    }

    private func button(back: Bool, _ icon: String, _ label: String, _ id: String) -> some View {
        let p = theme.chrome
        let enabled = shell.canGoHistory(back: back, session)
        return Button { shell.goHistory(back: back, session) } label: {
            Icon(icon, 16, p.text2.color).frame(width: 28, height: height)
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.4)
        .help(label + ribbonKey(mac: back ? "⌘[" : "⌘]", pad: back ? "⌘[" : "⌘]"))
        .accessibilityLabel(label)
        .accessibilityIdentifier(id)
    }
}

#if os(iOS)
/// A swipe in from the left edge goes back, from the right edge forward (as Safari does).
struct HistorySwipe: ViewModifier {
    let width: CGFloat
    let shell: Shell
    let session: SessionModel

    func body(content: Content) -> some View {
        content
            // From the start: an iPad window that opens narrow (Split View, Slide Over) is the phone layout on a wide screen.
            .onChange(of: width <= 760, initial: true) { _, phone in shell.phoneLayout = phone }
            .simultaneousGesture(swipe)
    }

    private var swipe: some Gesture {
        DragGesture(minimumDistance: 30, coordinateSpace: .global)
            .onEnded { drag in
                let dx = drag.translation.width
                guard abs(dx) > 80, abs(dx) > abs(drag.translation.height) * 2,
                      !shell.drawerOpen, !shell.searchOpen, shell.menu == nil, !InkTool.shared.barOpen else { return }
                // Task rows swipe sideways themselves (complete, move); a section's page rows swipe left (delete).
                if case .tasks = shell.route { return }
                if drag.startLocation.x < 24, dx > 0 {
                    shell.goHistory(back: true, session)
                } else if drag.startLocation.x > width - 24, dx < 0 {
                    if case .section = shell.route { return }
                    shell.goHistory(back: false, session)
                }
            }
    }
}
#endif
