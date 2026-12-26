import NotiveloCore
import SwiftUI
import UniformTypeIdentifiers
#if os(iOS)
import UIKit
#endif

/// Drag in the sidebar tree (the Mac): a page onto the top or bottom half of another page goes before or after it (also in
/// another section), a page onto a section goes to its end, a section onto a section's top or bottom quarter goes before or
/// after it and onto its middle nests inside it, a section onto the notebook name moves it to that notebook's top level, and a
/// page onto FAVOURITES (or a favourite) pins it there. Core: `queueMovePage`, `queueMoveSection` (M7: work offline, sent when they can be). The payload is "page:<id>" or "section:<id>". The iPad and iPhone also keep the
/// "Move to…" dialog (a touch drag would take the long press that opens a row's menu).
enum DropTarget: Equatable {
    case page(String)
    case section(String)
    case notebook(String)
    /// The FAVOURITES heading: a page dropped there is pinned (kept on this device).
    case favourites
    /// A favourite row: pins the page and puts it before / after this one.
    case favourite(String)
}

extension Shell {
    func dropped(_ items: [String], on target: DropTarget, place: DropPlace = .inside, _ session: SessionModel) -> Bool {
        guard let item = items.first else { return false }
        let parts = item.split(separator: ":", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { return false }
        let kind = parts[0], id = parts[1]
        if kind == "pages" {
            let ids = id.split(separator: ",").map(String.init)
            switch target {
            case .favourites, .favourite:
                for page in ids where !isFavourite(page, session) { toggleFavourite(page, session) }
                return true
            default:
                return droppedPages(ids, on: target, place: place, session)
            }
        }
        // A row dragged out of FAVOURITES only reorders Favourites: on the tree it moves nothing (treeDnd.ts).
        if !FavouriteDrag.movesInTree(kind: kind) {
            guard case let .favourite(over) = target, over != id else { return false }
            moveFavourite(id, next: over, after: place == .after, session)
            return true
        }
        // Favourites live on this device: viewers may pin and reorder them too.
        if kind == "page" {
            switch target {
            case .favourites:
                if !isFavourite(id, session) { toggleFavourite(id, session) }
                return true
            case let .favourite(over):
                if !isFavourite(id, session) { toggleFavourite(id, session) }
                if over != id { moveFavourite(id, next: over, after: place == .after, session) }
                return true
            default:
                break
            }
        }
        // BDD mode has no server tree: page moves go to its sample tree (`droppedPages`), other moves are not in it.
        if Bdd.on { return kind == "page" && droppedPages([id], on: target, place: place, session) }
        guard session.canEditTree, !session.preview, let tree = session.tree else { return false }
        if kind == "page" { pinIfOpenMoved([id], to: target, tree) }
        switch (kind, target) {
        case let ("page", .page(over)):
            guard id != over, let dest = tree.pages.first(where: { $0.id == over }) else { return false }
            let siblings = tree.pages.filter { $0.sectionId == dest.sectionId && $0.id != id }.sorted { $0.position < $1.position }
            let i = siblings.firstIndex { $0.id == over } ?? siblings.count
            let at = UInt32(place == .after ? min(i + 1, siblings.count) : i)
            treeMove(session, "Page moved", expand: dest.sectionId) { try $0.queueMovePage(pageId: id, sectionId: dest.sectionId, index: at) }
        case let ("page", .section(section)):
            guard tree.pages.first(where: { $0.id == id })?.sectionId != section else { return false }
            treeMove(session, "Page moved", expand: section) { try $0.queueMovePage(pageId: id, sectionId: section, index: nil) }
        case let ("section", .section(over)) where place != .inside:
            // Before or after a section: a sibling of it, in its parent (treeDnd.ts).
            guard id != over, let dest = tree.sections.first(where: { $0.id == over }) else { return false }
            if let parent = dest.parentId, !SectionRules.canNest(id, under: parent, tree) {
                say("A section can’t go there.")
                return false
            }
            let siblings = tree.sections.filter { $0.notebookId == dest.notebookId && $0.parentId == dest.parentId && $0.id != id }
                .sorted { ($0.position, $0.name) < ($1.position, $1.name) }
            let i = siblings.firstIndex { $0.id == over } ?? siblings.count
            let at = UInt32(place == .after ? min(i + 1, siblings.count) : i)
            treeMove(session, "Section moved", expand: nil) {
                try $0.queueMoveSection(sectionId: id, notebookId: dest.notebookId, parentId: dest.parentId, index: at)
            }
        case let ("section", .section(parent)):
            guard id != parent, SectionRules.canNest(id, under: parent, tree),
                  let dest = tree.sections.first(where: { $0.id == parent }) else {
                say("A section can’t go there.")
                return false
            }
            treeMove(session, "Section moved", expand: parent) {
                try $0.queueMoveSection(sectionId: id, notebookId: dest.notebookId, parentId: parent, index: nil)
            }
        case let ("section", .notebook(notebook)):
            treeMove(session, "Section moved", expand: nil) { try $0.queueMoveSection(sectionId: id, notebookId: notebook, parentId: nil, index: nil) }
        default:
            return false
        }
        return true
    }

    /// Where the drop mark goes while `payload` is dragged over `target`: `raw` (the band under the pointer), before or after
    /// the row instead for a section that cannot nest under it, or nil when `dropped` would refuse the drop (`DropAccept`).
    func dropPlace(_ payload: String, on target: DropTarget, raw: DropPlace, upperHalf: Bool, _ session: SessionModel) -> DropPlace? {
        let parts = payload.split(separator: ":", maxSplits: 1).map(String.init)
        guard parts.count == 2 else { return nil }
        let drag: DropAccept.Drag
        switch parts[0] {
        case "page", "pages": drag = .page
        case "section": drag = .section
        default: return nil
        }
        let ids = parts[0] == "pages" ? parts[1].split(separator: ",").map(String.init) : [parts[1]]
        guard let first = ids.first else { return nil }
        // BDD mode shows its sample tree (`BddStore`), where pages can be moved.
        let tree: Tree? = Bdd.on ? BddStore.shared.tree : session.tree
        let over: DropAccept.Over
        var same = false, alreadyThere = false, nestsInside = true, nestsBeside = true
        switch target {
        case .favourites, .favourite:
            over = .favourite
        case let .page(id):
            over = .page
            same = drag == .page && ids.contains(id)
        case let .section(id):
            over = .section
            if drag == .page {
                let moving = Set(ids)
                alreadyThere = tree?.pages.filter { moving.contains($0.id) }.allSatisfy { $0.sectionId == id } ?? false
            } else if let tree {
                same = first == id
                nestsInside = SectionRules.canNest(first, under: id, tree)
                nestsBeside = SectionRules.canNest(first, under: tree.sections.first { $0.id == id }?.parentId, tree)
            }
        case .notebook:
            over = .notebook
        }
        let canEdit = session.canEditTree && (!session.preview || (Bdd.on && drag == .page)) && tree != nil
        switch DropAccept.verdict(drag: drag, over: over, inside: raw == .inside, same: same, canEditTree: canEdit,
                                  alreadyThere: alreadyThere, nestsInside: nestsInside, nestsBeside: nestsBeside) {
        case .here: return raw
        case .beside: return upperHalf ? .before : .after
        case .refused: return nil
        }
    }

    #if os(macOS)
    /// Called as a row's drag starts: remembers what is dragged until the mouse button is up (SwiftUI's drop delegate cannot
    /// read the payload while the drag is only over a row), so the rows can refuse it before it is let go.
    func watchDrag(_ payload: String) {
        liveDragWatch?.cancel()
        liveDrag = payload
        liveDragWatch = _Concurrency.Task { @MainActor [weak self] in
            while !_Concurrency.Task.isCancelled && NSEvent.pressedMouseButtons != 0 {
                try? await _Concurrency.Task.sleep(for: .milliseconds(50))
            }
            // The drop is performed a moment after the button is up: it still asks with the payload.
            try? await _Concurrency.Task.sleep(for: .milliseconds(250))
            if !_Concurrency.Task.isCancelled { self?.liveDrag = nil }
        }
    }

    /// Called as a page row's drag starts. SwiftUI says nothing about how a drag ends, so this watches the mouse button: the
    /// drag shows once the pointer has moved (not while it is still starting: the Favourites group appearing pushes the rows
    /// down) and is over when the button is up.
    func watchPageDrag() {
        pageDragWatch?.cancel()
        let from = NSEvent.mouseLocation
        pageDragWatch = _Concurrency.Task { @MainActor [weak self] in
            while !_Concurrency.Task.isCancelled && NSEvent.pressedMouseButtons != 0 {
                let at = NSEvent.mouseLocation
                if self?.pageDragActive == false && hypot(at.x - from.x, at.y - from.y) > 3 { self?.pageDragActive = true }
                try? await _Concurrency.Task.sleep(for: .milliseconds(50))
            }
            // The drop reads its payload a moment after the button is up: the target stays until then.
            try? await _Concurrency.Task.sleep(for: .milliseconds(250))
            if !_Concurrency.Task.isCancelled { self?.pageDragActive = false }
        }
    }
    #endif

    /// The open page moved to another section (a drag, "Move to…"): keep the panes on the section it came from (the web's `pinIfOpenMoved`).
    func pinIfOpenMoved(_ ids: [String], to target: DropTarget, _ tree: Tree) {
        guard case let .page(open) = route else { return }
        let from = tree.pages.first(where: { $0.id == open })?.sectionId
        let to: String?
        switch target {
        case let .section(s): to = s
        case let .page(p): to = tree.pages.first(where: { $0.id == p })?.sectionId
        default: to = nil
        }
        if let kept = MoveSelection.keptSection(open: open, moved: ids, from: from, to: to) { panePin = (open, kept) }
    }

    private func treeMove(_ session: SessionModel, _ done: String, expand: String?, _ work: @escaping (Core) throws -> Void) {
        session.changeTree({ core, _ -> Void in try work(core) }) { result in
            switch result {
            case .success:
                if let expand { self.expanded.insert(expand) }
                self.say(done)
            case let .failure(e):
                if !(e is CancellationError) { self.say(SessionModel.plainMessage(e)) }
            }
        }
    }
}

/// Makes a sidebar row draggable (Mac) and a place to drop (`drag` nil: a drop target only).
struct TreeDnD: ViewModifier {
    let drag: String?
    let target: DropTarget?
    var zones: DropZones = .whole
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var place: DropPlace?
    @State private var height: CGFloat = 0

    #if os(macOS)
    private func pageDragProvider(_ payload: String) -> NSItemProvider {
        shell.watchPageDrag()
        shell.watchDrag(payload)
        return NSItemProvider(object: payload as NSString)
    }

    /// A section row's drag (`onDrag`, not `draggable`: its closure runs as the drag starts, which says what is dragged).
    private func sectionDragProvider(_ payload: String) -> NSItemProvider {
        shell.watchDrag(payload)
        return NSItemProvider(object: payload as NSString)
    }

    /// The place a drop on this row would take, nil when the row refuses what is dragged. A drag that did not start on a
    /// sidebar row (nothing known about it) keeps the band under the pointer; `dropped` sorts it out.
    private func accept(_ raw: DropPlace, upperHalf: Bool) -> DropPlace? {
        guard let target else { return nil }
        guard let live = shell.liveDrag else { return raw }
        return shell.dropPlace(live, on: target, raw: raw, upperHalf: upperHalf, session)
    }
    #endif

    func body(content: Content) -> some View {
        #if os(macOS)
        Group {
            if let drag {
                // Page rows use `onDrag`: its closure runs as the drag starts, which `draggable` doesn't say.
                if drag.hasPrefix("pages:") {
                    content.onDrag { pageDragProvider(drag) } preview: { PageDragBadge(count: shell.draggedCount(drag)) }
                } else if drag.hasPrefix("page:") {
                    content.onDrag { pageDragProvider(drag) }
                } else {
                    content.onDrag { sectionDragProvider(drag) }
                }
            } else {
                content
            }
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
        .onDrop(of: [.utf8PlainText, .plainText], delegate: TreeDropDelegate(target: target, zones: zones, height: height, place: $place, accept: accept) { item, at in
            guard let target else { return }
            _ = shell.dropped([item], on: target, place: at, session)
        })
        // SwiftUI can leave `place` set (a cancelled drag without `dropExited`, a late `dropUpdated` after the drop moved the
        // row), and the row then stays outlined. Nothing is being dragged once the mouse button is up (the web's safety net).
        .task(id: place != nil) {
            guard place != nil else { return }
            repeat { try? await _Concurrency.Task.sleep(for: .milliseconds(150)) } while !_Concurrency.Task.isCancelled && NSEvent.pressedMouseButtons != 0
            if !_Concurrency.Task.isCancelled { place = nil }
        }
        // Where a drop would land (the iPad's `dropRing` follows its own touch drag): a ring for "inside", a line for before/after.
        .overlay(alignment: place == .after ? .bottom : .top) {
            let accent = Theme.shared.chrome.accent.color
            switch place {
            case .inside?:
                RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(accent, lineWidth: 2)
                    .allowsHitTesting(false)
            case .before?, .after?:
                Rectangle().fill(accent).frame(height: 2).allowsHitTesting(false)
            case nil:
                EmptyView()
            }
        }
        #else
        content
        #endif
    }
}

#if os(macOS)
private struct TreeDropDelegate: DropDelegate {
    let target: DropTarget?
    let zones: DropZones
    let height: CGFloat
    @Binding var place: DropPlace?
    /// The place a drop in this band takes (second argument: the pointer is over the row's upper half), nil when refused.
    let accept: (DropPlace, Bool) -> DropPlace?
    let perform: (String, DropPlace) -> Void

    private func accepted(_ info: DropInfo) -> DropPlace? {
        accept(zones.place(info.location.y, height: height), info.location.y < height / 2)
    }

    func validateDrop(info: DropInfo) -> Bool { target != nil && info.hasItemsConforming(to: [.utf8PlainText, .plainText]) }
    func dropEntered(info: DropInfo) { place = accepted(info) }
    /// A row that would refuse the drop shows no mark and the "not allowed" pointer (treeDnd.ts: `dropEffect = 'none'`).
    func dropUpdated(info: DropInfo) -> DropProposal? {
        let at = accepted(info)
        place = at
        return DropProposal(operation: at == nil ? .forbidden : .move)
    }
    func dropExited(info: DropInfo) { place = nil }

    func performDrop(info: DropInfo) -> Bool {
        let at = accepted(info)
        place = nil
        guard let at, let provider = info.itemProviders(for: [.utf8PlainText, .plainText]).first else { return false }
        _ = provider.loadObject(ofClass: NSString.self) { obj, _ in
            guard let s = (obj as? NSString).map({ String($0) }) else { return }
            DispatchQueue.main.async { perform(s, at) }
        }
        return true
    }
}
#endif

extension View {
    func treeDnD(drag: String?, target: DropTarget?, zones: DropZones = .whole) -> some View {
        modifier(TreeDnD(drag: drag, target: target, zones: zones))
    }

    /// A tree row that takes keyboard focus on the Mac (Up/Down, Return … in `NotesPanel`); nil: not part of the keyboard tree.
    @ViewBuilder func treeRowFocus(_ focus: FocusState<String?>.Binding?, _ key: String, label: String) -> some View {
        #if os(macOS)
        if let focus {
            self.focusable()
                .focusEffectDisabled()
                .focused(focus, equals: key)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
        } else {
            self
        }
        #else
        self
        #endif
    }
}

/// The tree drag on the iPad (the Mac has `draggable`): press and hold, then move to drag a row; press, hold and let go opens
/// the row's menu (as the long press did before). Targets come from the rows' frames (`Shell.frames`), the drops are the
/// Mac's (`Shell.dropped`), and so is where on the row a drop lands (`DropZones`: before, inside or after). The iPhone drags
/// the same way, and keeps "Move to…".
struct TreeDragState: Equatable {
    var payload: String
    var label: String
    var point: CGPoint
    var over: DropTarget?
    /// Where on the `over` row the finger is (a page row: before / after; a section row under a section: before / inside / after).
    var place: DropPlace = .inside
}

/// Long press on a tree row: the row's menu, and on the iPad and iPhone also the drag (`drag`: "page:<id>" or "section:<id>").
struct TreeRowPress: ViewModifier {
    let drag: String?
    let label: String
    let menu: () -> Void

    func body(content: Content) -> some View {
        #if os(iOS)
        if drag == nil {
            content.onLongPressGesture(minimumDuration: 0.5) { menu() }
        } else if let drag {
            content.modifier(TouchTreeDrag(drag: drag, label: label, menu: menu))
        }
        #else
        // The Mac: the row's menu is a right-click (`onSecondaryClick`); a long press here held the mouse while `draggable`
        // waited for it, so a drag was hard to start.
        content
        #endif
    }
}

#if os(iOS)
struct TouchTreeDrag: ViewModifier {
    let drag: String
    let label: String
    let menu: () -> Void
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var start: CGPoint?
    @State private var moved = false
    /// True while the press or drag runs; SwiftUI resets it when the gesture ends *or is cancelled*.
    @GestureState private var held = false

    func body(content: Content) -> some View {
        content
        // The dragged row can leave the tree mid-drag (a refresh, a move): the ring must not outlive it.
        .onDisappear { if shell.treeDrag?.payload == drag { shell.treeDrag = nil } }
        // A gesture that is cancelled (a system gesture, an alert, a rotation) never calls `onEnded`. After a normal end this
        // finds nothing left to clear; it runs a turn later so `onEnded` still reads the drop target.
        .onChange(of: held) { _, on in
            guard !on else { return }
            DispatchQueue.main.async {
                guard !held, start != nil else { return }
                start = nil
                moved = false
                if shell.treeDrag?.payload == drag { shell.treeDrag = nil }
            }
        }
        .simultaneousGesture(
            LongPressGesture(minimumDuration: 0.5)
                .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named("shell")))
                .updating($held) { _, state, _ in state = true }
                .onChanged { value in
                    guard case let .second(true, d?) = value else { return }
                    if start == nil { start = d.location }
                    if !moved, let s = start, hypot(d.location.x - s.x, d.location.y - s.y) > 8 {
                        moved = true
                        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
                    }
                    if moved {
                        let hit = target(at: d.location)
                        shell.treeDrag = TreeDragState(payload: drag, label: label, point: d.location, over: hit?.target, place: hit?.place ?? .inside)
                    }
                }
                .onEnded { _ in
                    let wasDrag = moved
                    let over = shell.treeDrag?.over
                    let place = shell.treeDrag?.place ?? .inside
                    start = nil
                    moved = false
                    shell.treeDrag = nil
                    if !wasDrag { menu() } else if let over { _ = shell.dropped([drag], on: over, place: place, session) }
                }
        )
    }

    /// The row under the finger that takes this drag, and where on it the finger is (the Mac's zones, `DropZones`).
    private func target(at p: CGPoint) -> (target: DropTarget, place: DropPlace)? {
        // A favourite row moves nothing in the tree.
        if FavouriteDrag.isFavourite(drag) { return nil }
        let isPage = drag.hasPrefix("page:") || drag.hasPrefix("pages:")
        let dragged = Set(drag.split(separator: ":", maxSplits: 1).last.map { $0.split(separator: ",").map(String.init) } ?? [])
        // The whole FAVOURITES group pins: its rows share their frame keys with the tree's, so it is asked first.
        if isPage, shell.frames["favourites"]?.contains(p) == true { return (.favourites, .inside) }
        for (id, f) in shell.frames where f.contains(p) {
            if id.hasPrefix("section:") {
                return (.section(String(id.dropFirst("section:".count))), DropZones.touch(draggingPage: isPage, overPageRow: false).place(at: p, in: f))
            }
            if id.hasPrefix("page:"), isPage {
                let over = String(id.dropFirst("page:".count))
                if !dragged.contains(over) { return (.page(over), DropZones.touch(draggingPage: true, overPageRow: true).place(at: p, in: f)) }
            }
            if id == "notebook-picker", !isPage, let nb = currentNotebook(session.shownTree, shell) { return (.notebook(nb.id), .inside) }
        }
        return nil
    }
}
#endif

/// The row being dragged, under the finger (iPad and iPhone).
struct TreeDragPreview: View {
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    var body: some View {
        if let d = shell.treeDrag {
            let p = theme.chrome
            if d.payload.hasPrefix("pages:") {
                PageDragBadge(count: shell.draggedCount(d.payload))
                    .shadow(color: .black.opacity(0.18), radius: 8, y: 3)
                    .position(x: d.point.x + 70, y: d.point.y - 24)
                    .allowsHitTesting(false)
            } else {
            HStack(spacing: 6) {
                Icon(d.payload.hasPrefix("page:") || FavouriteDrag.isFavourite(d.payload) ? "file-text" : "folder", 14, p.text2.color)
                Text(d.label).font(.web(14, 500)).foregroundStyle(p.text.color).lineLimit(1)
            }
            .padding(.horizontal, 10).frame(height: 32).frame(maxWidth: 220)
            .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.accent.color, lineWidth: 1))
            .shadow(color: .black.opacity(0.18), radius: 8, y: 3)
            .position(x: d.point.x + 70, y: d.point.y - 24)
            .allowsHitTesting(false)
            }
        }
    }
}

extension View {
    /// The row's long press: menu, and the touch drag on the iPad.
    func treeRowPress(drag: String?, label: String, menu: @escaping () -> Void) -> some View {
        modifier(TreeRowPress(drag: drag, label: label, menu: menu))
    }

    /// Where a touch drag would drop on this row: a ring for "inside", a line at the top or bottom for before / after (as the Mac's).
    func dropRing(_ target: DropTarget, _ shell: Shell) -> some View {
        let place = shell.treeDrag?.over == target ? shell.treeDrag?.place : nil
        return overlay(alignment: place == .after ? .bottom : .top) {
            let accent = Theme.shared.chrome.accent.color
            switch place {
            case .inside?:
                RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(accent, lineWidth: 2).allowsHitTesting(false)
            case .before?, .after?:
                Rectangle().fill(accent).frame(height: 2).allowsHitTesting(false)
            case nil:
                EmptyView()
            }
        }
    }
}
