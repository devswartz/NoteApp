import NotiveloCore
import SwiftUI
#if os(macOS)
import AppKit
#endif

/// Several pages picked in the page list (or the tree) to drag into another section together. The Mac: Cmd-click (or Ctrl-click)
/// toggles a page, Shift-click selects the range from the last one clicked; the iPad: "Select pages" in a page's menu (or the
/// panel's Select button) starts select mode, where a tap toggles a page. Dragging any picked page drags all of them as
/// "pages:<id>,<id>…"; `Shell.dropped` moves them one by one through the core's move-page (there is no batch call), in list order.
extension Shell {
    /// The drag payload for a page row: all the picked pages when this one is among them, else just this page.
    func dragPayload(for pageId: String) -> String {
        selectedPages.count > 1 && selectedPages.contains(pageId) ? "pages:" + selectedPages.joined(separator: ",") : "page:" + pageId
    }

    /// How many pages a payload carries (1 for a single page or a section).
    func draggedCount(_ payload: String) -> Int {
        payload.hasPrefix("pages:") ? payload.dropFirst("pages:".count).split(separator: ",").count : 1
    }

    /// The drag label: "3 pages" for a group, else the row's own title.
    func dragLabel(_ payload: String, fallback: String) -> String {
        let n = draggedCount(payload)
        return n > 1 ? "\(n) pages" : fallback
    }

    func togglePageSelectMode(starting page: String? = nil) {
        menu = nil
        if selectingPages {
            endPageSelection()
        } else {
            selectingPages = true
            selectedPages = page.map { [$0] } ?? []
            selectAnchor = page
        }
    }

    func endPageSelection() {
        selectingPages = false
        selectedPages = []
        selectAnchor = nil
    }

    /// A click or tap on a page row. True: it changed the selection and the page must not open.
    func clickPage(_ id: String, _ session: SessionModel, panelSorted: Bool) -> Bool {
        guard session.preview || session.canEditTree else {
            selectedPages = []
            return false
        }
        var toggle = selectingPages
        var range = false
        #if os(macOS)
        let flags = NSEvent.modifierFlags
        toggle = toggle || flags.contains(.command) || flags.contains(.control)
        range = flags.contains(.shift)
        #endif
        if range, let anchor = selectAnchor ?? openPageId, let tree = session.shownTree,
           let list = visiblePages(around: id, tree, sorted: panelSorted),
           let a = list.firstIndex(of: anchor), let b = list.firstIndex(of: id) {
            selectedPages = Array(list[min(a, b) ... max(a, b)])
            selectAnchor = anchor
            return true
        }
        if toggle {
            // The open page counts as picked when the first Cmd-click adds another one (as OneNote and Finder do).
            if selectedPages.isEmpty, !selectingPages, let open = openPageId, open != id { selectedPages = [open] }
            if let i = selectedPages.firstIndex(of: id) { selectedPages.remove(at: i) } else { selectedPages.append(id) }
            selectAnchor = id
            return true
        }
        selectedPages = []
        selectAnchor = id
        return false
    }

    private var openPageId: String? {
        if case let .page(id) = route { return id }
        return nil
    }

    /// The ids of the page's section in the order the list shows them.
    private func visiblePages(around id: String, _ tree: Tree, sorted: Bool) -> [String]? {
        guard let page = tree.pages.first(where: { $0.id == id }), let section = tree.sections.first(where: { $0.id == page.sectionId }) else { return nil }
        let pages = TreeIndex(tree).pages(in: section)
        let sort = sorted ? (UserDefaults.standard.string(forKey: PagesPanel.sortKey) ?? "manual") : "manual"
        return PagesPanel.sorted(pages, sort).map(\.id)
    }

    /// A drop of several pages: onto a section (to its end), or before / after a page. They keep their relative order (the
    /// list's), one `queueMovePage` each inside one tree change. The toast's Undo puts each back where it was.
    func droppedPages(_ ids: [String], on target: DropTarget, place: DropPlace, _ session: SessionModel) -> Bool {
        guard session.canEditTree, Bdd.on || !session.preview, let tree = Bdd.on ? BddStore.shared.tree : session.tree else { return false }
        let wanted = Set(ids)
        let sectionRank = Dictionary(uniqueKeysWithValues: tree.sections.enumerated().map { ($1.id, $0) })
        let moving = tree.pages.filter { wanted.contains($0.id) }
            .sorted { (sectionRank[$0.sectionId] ?? 0, $0.position) < (sectionRank[$1.sectionId] ?? 0, $1.position) }
        guard !moving.isEmpty else { return false }
        let sectionId: String
        var at: Int?
        switch target {
        case let .section(s):
            sectionId = s
            // Everything already there: nothing to move.
            if moving.allSatisfy({ $0.sectionId == s }) { return false }
        case let .page(over):
            guard !wanted.contains(over), let dest = tree.pages.first(where: { $0.id == over }) else { return false }
            sectionId = dest.sectionId
            let siblings = tree.pages.filter { $0.sectionId == sectionId && !wanted.contains($0.id) }.sorted { $0.position < $1.position }
            let i = siblings.firstIndex { $0.id == over } ?? siblings.count
            at = place == .after ? min(i + 1, siblings.count) : i
        default:
            return false
        }
        pinIfOpenMoved(ids, to: .section(sectionId), tree)
        // Where each page is now, to undo with.
        let origins: [(id: String, section: String, index: Int)] = moving.map { page in
            let sibs = tree.pages.filter { $0.sectionId == page.sectionId }.sorted { $0.position < $1.position }
            return (page.id, page.sectionId, sibs.firstIndex { $0.id == page.id } ?? 0)
        }
        let first = at
        if Bdd.on {
            // No server in BDD mode: the move is made in the sample tree, with the same order and the same message.
            BddStore.shared.move(pages: moving.map(\.id), to: sectionId, at: at)
            BddTrace.note("pagesTo:\(sectionId)")
            expanded.insert(sectionId)
            endPageSelection()
            say(moving.count == 1 ? "Page moved" : "\(moving.count) pages moved")
            return true
        }
        session.changeTree({ core, _ -> Void in
            for (k, page) in moving.enumerated() {
                try core.queueMovePage(pageId: page.id, sectionId: sectionId, index: first.map { UInt32($0 + k) })
            }
        }) { result in
            switch result {
            case .success:
                self.expanded.insert(sectionId)
                self.endPageSelection()
                self.say("\(moving.count) pages moved") { [weak self] in
                    guard let self else { return }
                    session.changeTree({ core, _ -> Void in
                        for o in origins.sorted(by: { $0.index < $1.index }) {
                            try core.queueMovePage(pageId: o.id, sectionId: o.section, index: UInt32(o.index))
                        }
                    }) { back in
                        if case let .failure(e) = back, !(e is CancellationError) { self.say(SessionModel.plainMessage(e)) }
                    }
                }
            case let .failure(e):
                if !(e is CancellationError) { self.say(SessionModel.plainMessage(e)) }
            }
        }
        return true
    }
}

/// The picture under the pointer while dragging several pages (the Mac's `draggable` preview, the iPad's `TreeDragPreview`):
/// the page icon, "N pages" and a count badge.
struct PageDragBadge: View {
    let count: Int
    var title: String?
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        HStack(spacing: 6) {
            Icon("file-text", 14, p.text2.color)
            Text(title ?? "\(count) pages").font(.web(14, 500)).foregroundStyle(p.text.color).lineLimit(1)
            if count > 1 {
                Text("\(count)").font(.web(11, 650)).foregroundStyle(Color.white)
                    .padding(.horizontal, 6).frame(minWidth: 18, minHeight: 18)
                    .background(p.accent.color, in: Capsule())
                    .accessibilityIdentifier("drag-count-badge")
            }
        }
        .padding(.horizontal, 10).frame(height: 32).frame(maxWidth: 220)
        .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.accent.color, lineWidth: 1))
    }
}
