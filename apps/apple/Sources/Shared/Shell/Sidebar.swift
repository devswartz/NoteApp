import NotiveloCore
import SwiftUI

/// The sidebar panel (LOOK.md 4.3): the notes tree (notebook picker, RECENT, SECTIONS with pages
/// folded in) or, on Tasks, the task views.
struct Sidebar: View {
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    var body: some View {
        Group {
            if case .tasks = shell.route {
                TasksPanel()
            } else {
                NotesPanel()
            }
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(theme.chrome.bgSidebar.color)
    }
}

/// Which notebook the sidebar shows: the open page's, else the one picked, else the first.
func currentNotebook(_ tree: Tree?, _ shell: Shell) -> Notebook? {
    guard let tree else { return nil }
    let index = TreeIndex(tree)
    var sectionId: String?
    switch shell.route {
    case let .page(id): sectionId = shell.paneSectionId(ofPage: id, in: tree)
    case let .section(id): sectionId = id
    default: break
    }
    if let sid = sectionId, let s = tree.sections.first(where: { $0.id == sid }),
       let nb = index.notebooks.first(where: { $0.id == s.notebookId }) {
        return nb
    }
    return index.notebooks.first { $0.id == shell.notebookId } ?? index.notebooks.first
}

struct NotesPanel: View {
    @Environment(\.phoneLayout) private var phone
    @Environment(\.sidebarFolded) private var folded
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    /// The tree row with keyboard focus ("fav:", "recent:", "section:" or "page:" and the id): Up/Down, Home/End, Left/Right
    /// and Return move through the tree as the web's `treeKeys` does.
    @FocusState private var focusedRow: String?
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let tree = session.shownTree
        let notebook = currentNotebook(tree, shell)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 4) {
                if let notebook, shell.renaming == "notebook:\(notebook.id)" {
                    HStack(spacing: 8) {
                        LetterTile(letter: notebook.name, fill: AnyShapeStyle(PlatformColor(css: notebook.color).color), size: 22, radius: 6, fontSize: 12)
                        RenameField(initial: notebook.name) { shell.commitRename(.notebook, notebook.id, to: $0, session) }
                    }
                    .padding(.horizontal, 8).frame(height: 36)
                } else {
                Button { shell.menu = .notebookPicker } label: {
                    HStack(spacing: 8) {
                        if let notebook {
                            LetterTile(letter: notebook.name, fill: AnyShapeStyle(PlatformColor(css: notebook.color).color), size: 22, radius: 6, fontSize: 12)
                            Text(notebook.name).font(.web(phone ? 15 : 14, 650)).foregroundStyle(p.text.color).lineLimit(1).truncationMode(.tail)
                            if notebook.visibility == "private" { Icon("lock", 12, p.textMuted.color) }
                        } else {
                            Icon("book-plus", phone ? 17 : 15, p.text2.color)
                            Text("Notebooks").font(.web(phone ? 15 : 14, 650)).foregroundStyle(p.text.color)
                        }
                        Spacer(minLength: 0)
                        Icon("chevron-down", 14, p.textMuted.color)
                    }
                    .padding(.horizontal, 8)
                    .frame(height: 36)
                }
                .buttonStyle(PressStyle(radius: 8, pressed: p.bgPressed.color))
                .background(shell.menu == .notebookPicker ? p.bgPressed.color : Color.clear, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .help(L10n.sidebarSwitchNotebook)
                .accessibilityIdentifier("notebook-picker")
                .anchor("notebook-picker", shell)
                .treeDnD(drag: nil, target: notebook.map { DropTarget.notebook($0.id) })
                }
                if notebook != nil {
                    Button { shell.menu = .notebookOptions } label: {
                        Icon("ellipsis", 15, p.textMuted.color).frame(width: phone ? 36 : 24, height: phone ? 36 : 24)
                    }
                    .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                    .help(L10n.sidebarNotebookOptions).accessibilityLabel(L10n.sidebarNotebookOptions)
                    .anchor("notebook-options", shell)
                }
            }
            .padding(.top, 10)
            .padding(.horizontal, 8)
            .padding(.bottom, 6)
            .frame(minHeight: 52)

            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let tree, let notebook {
                        let index = TreeIndex(tree)
                        let favourites = shell.favouriteIds(session).compactMap { id in tree.pages.first { $0.id == id } }
                        // With nothing pinned the group is there only while a page is dragged, as a place to drop it (the web's NotesPanel).
                        if !favourites.isEmpty || shell.pageDragActive {
                            VStack(alignment: .leading, spacing: 0) {
                                let heading = GroupHeading(title: L10n.sidebarFavourites, icon: nil, open: shell.favouritesOpen, plus: nil) {
                                    shell.favouritesOpen.toggle()
                                }
                                // Something pinned: the heading takes the drop. Nothing yet: the heading and the hint together (below).
                                if favourites.isEmpty { heading } else { heading.treeDnD(drag: nil, target: .favourites) }
                                if shell.favouritesOpen {
                                    ForEach(favourites, id: \.id) { page in PageRowView(page: page, depth: -1, rowKey: "fav:", focus: $focusedRow) }
                                    if favourites.isEmpty {
                                        Text(L10n.sidebarDropToPin).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                            .padding(.horizontal, 6).padding(.vertical, 4)
                                            .accessibilityIdentifier("sidebar-favourites-hint")
                                    }
                                }
                            }
                            .contentShape(Rectangle())
                            .treeDnD(drag: nil, target: favourites.isEmpty ? .favourites : nil)
                            // The iPad's and iPhone's touch drag finds its targets by frame; the frame must not outlive the group.
                            .dropRing(.favourites, shell)
                            .anchor("favourites", shell)
                            .onDisappear { shell.frames["favourites"] = nil }
                        }
                        let recents = recentPages(tree, favourites: Set(favourites.map(\.id)))
                        if !recents.isEmpty {
                            VStack(alignment: .leading, spacing: 0) {
                                GroupHeading(title: "Recent", icon: "clock", open: shell.recentOpen, plus: nil) {
                                    shell.recentOpen.toggle()
                                }
                                if shell.recentOpen {
                                    ForEach(recents, id: \.id) { page in PageRowView(page: page, depth: -1, rowKey: "recent:", focus: $focusedRow) }
                                }
                            }
                        }
                        VStack(alignment: .leading, spacing: 0) {
                            let canEdit = session.canEditTree || session.preview
                            GroupHeading(title: L10n.sidebarSections, icon: nil, open: shell.sectionsOpen,
                                         plus: canEdit ? { shell.newSection(in: notebook.id, parent: nil, session) } : nil,
                                         plusLabel: "New section") { shell.sectionsOpen.toggle() }
                            if shell.sectionsOpen {
                                let sections = index.sections(in: notebook)
                                if sections.isEmpty {
                                    HStack(spacing: 4) {
                                        Text(L10n.sidebarNoSectionsYet).foregroundStyle(p.textMuted.color)
                                        if canEdit {
                                            Button { shell.newSection(in: notebook.id, parent: nil, session) } label: { Text(L10n.sidebarAddOne).foregroundStyle(p.accent.color).fontWeight(.medium) }
                                                .buttonStyle(.plain)
                                        }
                                    }
                                    .font(.web(12.5)).padding(.horizontal, 6).padding(.vertical, 4)
                                }
                                ForEach(sections, id: \.id) { section in
                                    SectionNode(section: section, index: index, depth: 0, focus: $focusedRow)
                                }
                            }
                        }
                    } else if tree != nil {
                        HStack(spacing: 4) {
                            Text("No notebooks yet.").foregroundStyle(p.textMuted.color)
                            if session.preview || session.workspace?.role != "viewer" {
                                Button { shell.newNotebook(session) } label: { Text(L10n.sidebarCreateOne).foregroundStyle(p.accent.color).fontWeight(.medium) }
                                    .buttonStyle(.plain)
                            }
                        }
                        .font(.web(phone ? 13 : 12.5))
                        .padding(.horizontal, 6).padding(.top, phone ? 5 : 0)
                    } else if session.loadError == nil {
                        TreeSkeleton()
                    }
                    if let error = session.loadError {
                        Text(error).font(.web(12.5)).foregroundStyle(p.danger.color).padding(.horizontal, 6)
                    }
                }
                .padding(.top, 4)
                .padding(.horizontal, 8)
                .padding(.bottom, 16)
                .onKeyPress(keys: [.upArrow, .downArrow, .home, .end, .leftArrow, .rightArrow, .return]) { press in
                    treeKey(press.key) ? .handled : .ignored
                }
            }
            .refreshable { await session.refresh() }
            .noEdgeEffect()
        }
    }

    /// RECENT: the last five pages opened, without the open page and without favourites (NotesPanel.tsx).
    private func recentPages(_ tree: Tree, favourites: Set<String>) -> [PageMeta] {
        let open: String? = { if case let .page(id) = shell.route { return id } else { return nil } }()
        return Array(shell.recents.filter { $0 != open && !favourites.contains($0) }
            .compactMap { id in tree.pages.first { $0.id == id } }
            .prefix(5))
    }

    /// The rows on screen, top to bottom, as focus keys (the web's `treeKeys` walks the visible rows).
    private func visibleRows() -> [String] {
        guard let tree = session.shownTree, let notebook = currentNotebook(tree, shell) else { return [] }
        let index = TreeIndex(tree)
        var rows: [String] = []
        let favourites = shell.favouriteIds(session).compactMap { id in tree.pages.first { $0.id == id } }
        if shell.favouritesOpen { rows += favourites.map { "fav:" + $0.id } }
        if shell.recentOpen { rows += recentPages(tree, favourites: Set(favourites.map(\.id))).map { "recent:" + $0.id } }
        guard shell.sectionsOpen else { return rows }
        func walk(_ list: [CoreSection]) {
            for s in list {
                rows.append("section:" + s.id)
                guard shell.expanded.contains(s.id) else { continue }
                walk(index.sections(in: s))
                if folded { rows += index.pages(in: s).map { "page:" + $0.id } }
            }
        }
        walk(index.sections(in: notebook))
        return rows
    }

    private func treeKey(_ key: KeyEquivalent) -> Bool {
        guard let current = focusedRow else { return false }
        let rows = visibleRows()
        let i = rows.firstIndex(of: current) ?? 0
        switch key {
        case .upArrow, .downArrow:
            guard !rows.isEmpty else { return false }
            focusedRow = rows[max(0, min(rows.count - 1, i + (key == .downArrow ? 1 : -1)))]
        case .home:
            focusedRow = rows.first
        case .end:
            focusedRow = rows.last
        case .return:
            let parts = current.split(separator: ":", maxSplits: 1).map(String.init)
            guard parts.count == 2 else { return false }
            if parts[0] == "section" { shell.openSection(parts[1], session, phone: phone) } else { shell.open(page: parts[1]) }
        case .rightArrow, .leftArrow:
            guard current.hasPrefix("section:") else { return false }
            let id = String(current.dropFirst("section:".count))
            if key == .rightArrow {
                shell.expanded.insert(id)
            } else if shell.expanded.contains(id) {
                shell.expanded.remove(id)
            } else if let parent = session.shownTree?.sections.first(where: { $0.id == id })?.parentId {
                focusedRow = "section:" + parent
            }
        default:
            return false
        }
        return true
    }
}

/// Whether the notes tree lists each section's pages under it (true) or the separate pages panel shows them (false).
private struct SidebarFoldedKey: EnvironmentKey { static let defaultValue = true }

extension EnvironmentValues {
    var sidebarFolded: Bool {
        get { self[SidebarFoldedKey.self] }
        set { self[SidebarFoldedKey.self] = newValue }
    }
}

extension Shell {
    /// A section row's click (navState.ts `sectionTarget`): the page last open in it, else its first page, else the
    /// section's own screen.
    /// On a phone it is always the section's own screen: only tapping a page opens a page.
    func openSection(_ id: String, _ session: SessionModel, phone: Bool) {
        guard let tree = session.shownTree, let section = tree.sections.first(where: { $0.id == id }) else { return }
        if phone {
            route = .section(id)
            drawerOpen = false
            return
        }
        let pages = TreeIndex(tree).pages(in: section)
        if let last = recents.first(where: { r in pages.contains { $0.id == r } }) ?? pages.first?.id {
            // The open page was moved here and the panes were kept on the section it came from (`panePin`): opening it again
            // changes nothing, so the click itself lets go of the pin and the panes show this section (BDD run 51939204082:
            // after a drag into "Projects", a click on "Projects" still listed the pages of "Work").
            if route == .page(last), let pin = panePin, pin.pageId == last, pin.sectionId != id { panePin = nil }
            open(page: last)
        } else {
            route = .section(id)
            drawerOpen = false
        }
    }
}

/// A group heading: SECTIONS, RECENT … (11.5/600 uppercase muted, 26 high, optional "+").
struct GroupHeading: View {
    let title: String
    let icon: String?
    let open: Bool
    let plus: (() -> Void)?
    var plusLabel = "Add"
    var toggle: () -> Void
    let theme = Theme.shared
    @Environment(\.phoneLayout) private var phone

    init(title: String, icon: String?, open: Bool, plus: (() -> Void)?, plusLabel: String = "Add", toggle: @escaping () -> Void) {
        self.title = title
        self.icon = icon
        self.open = open
        self.plus = plus
        self.plusLabel = plusLabel
        self.toggle = toggle
    }

    var body: some View {
        let p = theme.chrome
        HStack(spacing: 0) {
            Button(action: toggle) {
                HStack(spacing: 4) {
                    if let icon { Icon(icon, 12, p.textMuted.color) }
                    Text(title.uppercased()).font(.web(11.5, 600)).tracking(0.46).foregroundStyle(p.textMuted.color)
                    if !open { Icon("chevron-right", 12, p.textMuted.color) }
                }
                .padding(.horizontal, 6)
                .frame(height: 22)
            }
            .buttonStyle(PressStyle(radius: 4, pressed: p.bgPressed.color))
            Spacer(minLength: 0)
            if let plus {
                Button(action: plus) { Icon("plus", 15, p.text2.color).frame(width: phone ? 36 : 24, height: phone ? 36 : 24) }
                    .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                    .help(plusLabel).accessibilityLabel(plusLabel)
            }
        }
        .frame(minHeight: phone ? (plus == nil ? 30 : 36) : 26)
    }
}

/// A section row with its subsections, and its pages folded in when there is no separate pages panel (< 1200 pt, phones, or
/// the Appearance setting off). A click opens the section (its last page; on a phone its page list); the chevron
/// folds it (notesRows.tsx).
struct SectionNode: View {
    let section: CoreSection
    let index: TreeIndex
    let depth: Int
    var focus: FocusState<String?>.Binding?
    @Environment(\.phoneLayout) private var phone
    @Environment(\.sidebarFolded) private var folded
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var hovering = false
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let subs = index.sections(in: section)
        let pages = index.pages(in: section)
        let canEdit = session.canEditTree || session.preview
        // Something to fold: subsections, or (folded) its pages or the New page row.
        let hasChildren = !subs.isEmpty || (folded && (!pages.isEmpty || canEdit))
        let open = hasChildren && shell.expanded.contains(section.id)
        let selected = isSelected
        let rowKey = "section:" + section.id
        let focused = focus?.wrappedValue == rowKey
        let showActions = !phone && canEdit && (hovering || shell.menu == .section(section.id))
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Icon("chevron-down", 13, p.textMuted.color)
                    .rotationEffect(.degrees(open ? 0 : -90))
                    .opacity(hasChildren ? 1 : 0)
                    .frame(width: 14, height: phone ? 44 : 30)
                    .contentShape(Rectangle())
                    .onTapGesture { toggle(open) }
                    .accessibilityLabel(open ? "Collapse" : "Expand")
                RoundedRectangle(cornerRadius: 2).fill(PlatformColor(css: section.color).color).frame(width: 4, height: 14)
                if shell.renaming == "section:\(section.id)" {
                    RenameField(initial: section.name) { shell.commitRename(.section, section.id, to: $0, session) }
                } else {
                    Text(section.name)
                        .font(.web(phone ? 15 : 14, selected ? 600 : 400))
                        .foregroundStyle(selected ? p.accent.color : (hovering ? p.text.color : p.text2.color))
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if phone {
                    Button { shell.newPage(in: section.id, session) } label: { Icon("plus", 15, p.text2.color).frame(width: 36, height: 36) }
                        .buttonStyle(.plain)
                    Button { shell.menu = .section(section.id) } label: { Icon("ellipsis", 15, p.text2.color).frame(width: 36, height: 36) }
                        .buttonStyle(.plain)
                } else if showActions {
                    Button { shell.newPage(in: section.id, session) } label: { Icon("plus", 14, p.text2.color).frame(width: 22, height: 22) }
                        .buttonStyle(PressStyle(radius: 5, pressed: p.bgPressed.color))
                        .help(L10n.sidebarNewPage).accessibilityLabel(L10n.sidebarNewPage)
                    Button { shell.menu = .section(section.id) } label: { Icon("ellipsis", 14, p.text2.color).frame(width: 22, height: 22) }
                        .buttonStyle(PressStyle(radius: 5, pressed: p.bgPressed.color))
                        .help(L10n.sidebarSectionOptions).accessibilityLabel(L10n.sidebarSectionOptions)
                } else if !folded && !pages.isEmpty {
                    Text("\(pages.count)").font(.web(11)).foregroundStyle(p.textMuted.color).opacity(0.8)
                        .accessibilityLabel("\(pages.count) pages")
                }
            }
            .padding(.leading, 6 + 14 * CGFloat(depth))
            .padding(.trailing, phone ? 2 : 6)
            .frame(height: phone ? 44 : 30)
            .background(selected ? p.bgActive.color : (hovering || focused ? p.bgHover.color : Color.clear),
                        in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .contentShape(Rectangle())
            .onTapGesture {
                // On a phone the name shows the section's pages; the chevron still folds them into the drawer.
                if !phone, let focus { focus.wrappedValue = rowKey }
                shell.openSection(section.id, session, phone: phone)
            }
            .onHover { hovering = $0 }
            .treeRowFocus(focus, rowKey, label: section.name)
            .treeRowPress(drag: "section:" + section.id, label: section.name) { shell.menu = .section(section.id) }
            .onSecondaryClick { shell.menu = .section(section.id) }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("section-row-\(section.id)")
            .anchor("section:\(section.id)", shell)
            .dropRing(.section(section.id), shell)
            .treeDnD(drag: canEdit ? "section:\(section.id)" : nil, target: .section(section.id), zones: .sectionRow)

            if open {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(subs, id: \.id) { child in
                        SectionNode(section: child, index: index, depth: depth + 1, focus: focus)
                    }
                    if folded {
                        ForEach(pages, id: \.id) { page in
                            PageRowView(page: page, depth: depth, rowKey: "page:", focus: focus)
                        }
                    }
                    if folded && canEdit && pages.isEmpty && subs.isEmpty {
                        HStack(spacing: 6) {
                            Icon("plus", 14, p.textMuted.color)
                            Text("New page").font(.web(phone ? 15 : 14)).foregroundStyle(p.text2.color)
                            Spacer(minLength: 0)
                        }
                        .padding(.leading, phone ? 6 + 14 * CGFloat(depth + 1) + 14 : 6 + 14 * CGFloat(depth + 1) + 20)
                        .frame(height: phone ? 40 : 28)
                        .contentShape(Rectangle())
                        .onTapGesture { shell.newPage(in: section.id, session) }
                    }
                }
                .padding(.leading, 4)
                .overlay(alignment: .leading) { Rectangle().fill(p.border.color).frame(width: 1) }
                .padding(.leading, 18)
            }
        }
    }

    private func toggle(_ open: Bool) {
        if open { shell.expanded.remove(section.id) } else { shell.expanded.insert(section.id) }
    }

    /// The open page is in this section (or it is the open section).
    private var isSelected: Bool {
        switch shell.route {
        case let .page(id):
            if let pin = shell.panePin, pin.pageId == id { return pin.sectionId == section.id }
            return index.pages(in: section).contains { $0.id == id }
        case let .section(id): return id == section.id
        default: return false
        }
    }
}

/// A page row: 28 high, FileText 14 (or the page's emoji), title, open task count.
struct PageRowView: View {
    let page: PageMeta
    /// The section's depth; -1 in RECENT and FAVOURITES (no indent).
    let depth: Int
    /// The focus key's prefix ("page:", "fav:", "recent:", "panel:"): the same page can be listed twice.
    var rowKey = "page:"
    var focus: FocusState<String?>.Binding?
    /// In the pages panel: no tree indent, and draggable only in manual order.
    var inPanel = false
    var draggable = true
    @Environment(\.phoneLayout) private var phone
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @State private var hovering = false
    let theme = Theme.shared

    var body: some View {
        #if os(iOS)
        // iPhone (the drawer) and iPad (the sidebar): swipe left on a page for a red Delete button (a long swipe deletes at once); it
        // moves the page to the Trash with an Undo in the toast, as the menu's "Delete page" does. In the look preview the shell
        // says it isn't there (no server), so the swipe itself can be tested.
        SwipeRow(
            right: nil,
            left: .init(label: "Delete", icon: "trash", destructive: true) { shell.delete(.page, page.id, session) },
            disabled: page.locked || (!session.preview && !session.canEditTree) || shell.bulk.active || shell.renaming == "page:\(page.id)"
        ) {
            // Inside the SwipeRow, so it doesn't replace the Delete button's own identifier (UI tests: SwipeDeleteTests).
            rowBody.accessibilityIdentifier("sidebar-page:\(page.id)")
        }
        #else
        rowBody
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("page-row-\(page.id)")
            .accessibilityAddTraits(shell.selectedPages.contains(page.id) ? .isSelected : [])
        #endif
    }

    @ViewBuilder private var rowBody: some View {
        let p = theme.chrome
        let active = shell.route == .page(page.id)
        let count = page.locked ? 0 : session.openTaskCount(page: page.id)
        let key = rowKey + page.id
        let focused = focus?.wrappedValue == key
        let tree = depth >= 0 && !inPanel
        let canDrag = (session.canEditTree || session.preview) && draggable && (tree || inPanel)
        let picked = shell.selectedPages.contains(page.id)
        let payload = rowKey == "fav:" ? FavouriteDrag.payload(page.id) : shell.dragPayload(for: page.id)
        HStack(spacing: 6) {
            if page.locked {
                // A locked page shows the lock, not its emoji (notesRows.tsx).
                Icon("lock", 14, p.textMuted.color).accessibilityLabel("Locked")
            } else if let icon = page.icon, !icon.isEmpty {
                Text(icon).font(.system(size: 13)).frame(width: 14)
            } else {
                Icon("file-text", 14, p.textMuted.color)
            }
            if shell.renaming == "page:\(page.id)" {
                RenameField(initial: page.title) { shell.commitRename(.page, page.id, to: $0, session) }
            } else {
                Text(page.title.isEmpty ? "Untitled" : page.title)
                    .font(.web(phone ? 15 : 14, active ? 500 : 400))
                    .foregroundStyle(active ? p.accent.color : p.text2.color)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
            if phone {
                Button { shell.menu = .pageRow(page.id) } label: { Icon("ellipsis", 15, p.text2.color).frame(width: 36, height: 36) }
                    .buttonStyle(.plain)
            } else if hovering || shell.menu == .pageRow(page.id) {
                Button { shell.menu = .pageRow(page.id) } label: { Icon("ellipsis", 14, p.text2.color).frame(width: 22, height: 22) }
                    .buttonStyle(PressStyle(radius: 5, pressed: p.bgPressed.color))
                    .help(L10n.sidebarPageOptions).accessibilityLabel(L10n.sidebarPageOptions)
            } else if count > 0 {
                HStack(spacing: 3) {
                    Icon("circle-check", 11, p.textMuted.color)
                    Text("\(count)").font(.web(11))
                }
                .foregroundStyle(p.textMuted.color)
                .opacity(0.8)
                .help("\(count) open task\(count == 1 ? "" : "s")")
            }
        }
        .padding(.leading, inPanel ? 10 + 12 * CGFloat(max(depth, 0)) : (depth < 0 ? 26 : 6 + 14 * CGFloat(depth + 1) + 20))
        .padding(.trailing, phone ? 2 : 6)
        .frame(height: phone ? 40 : 28)
        .background(active || picked ? p.bgActive.color : (hovering || focused ? p.bgHover.color : Color.clear),
                    in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        .overlay {
            if picked { RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(p.accent.color.opacity(0.6), lineWidth: 1) }
        }
        .contentShape(Rectangle())
        .accessibilityAddTraits(picked ? .isSelected : [])
        .onTapGesture {
            if let focus { focus.wrappedValue = key }
            if !shell.clickPage(page.id, session, panelSorted: inPanel) { shell.open(page: page.id) }
        }
        .onHover { hovering = $0 }
        .treeRowFocus(focus, key, label: page.title.isEmpty ? "Untitled" : page.title)
        .treeRowPress(drag: canDrag ? payload : nil, label: shell.dragLabel(payload, fallback: page.title.isEmpty ? "Untitled" : page.title)) { shell.menu = .pageRow(page.id) }
        .dropRing(.page(page.id), shell)
        .onSecondaryClick { shell.menu = .pageRow(page.id) }
        .anchor("page:\(page.id)", shell)
        .treeDnD(drag: canDrag || rowKey == "fav:" ? payload : nil,
                 target: rowKey == "fav:" ? .favourite(page.id) : (canDrag ? .page(page.id) : nil), zones: .pageRow)
    }
}

/// The Tasks panel: title, "Add task", the views with counts, VIEWS.
struct TasksPanel: View {
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        // Counts over the selected workspaces, as the list (§4; the app icon's badge counts every workspace).
        let counts = TaskBuckets(tasks: session.scopedTasks(shell.tv.workspaces), session: session)
        let mine = shell.views.mine
        let shared = shell.views.sharedGroups(shell.tv, session)
        VStack(alignment: .leading, spacing: 0) {
            Text("Tasks").font(.web(15, 650)).foregroundStyle(p.text.color)
                .padding(.horizontal, 16).frame(height: 52, alignment: .center).padding(.bottom, 4)
            VStack(alignment: .leading, spacing: 2) {
                Button { shell.openQuickAdd(session) } label: {
                    HStack(spacing: 10) {
                        Icon("plus", 16, p.accent.color)
                        Text("Add task").font(.web(14, 500)).foregroundStyle(p.accent.color)
                        Spacer(minLength: 0)
                        Text("Q").font(.web(11, 500)).foregroundStyle(p.textMuted.color)
                            .frame(minWidth: 18, minHeight: 18).padding(.horizontal, 4)
                            .background(p.bg.color, in: RoundedRectangle(cornerRadius: 4))
                            .overlay(RoundedRectangle(cornerRadius: 4).stroke(p.border.color, lineWidth: 1))
                    }
                    .padding(.horizontal, 10).frame(height: 32)
                }
                .buttonStyle(PressStyle(radius: 7, pressed: p.bgPressed.color))
                .padding(.bottom, 12)
                ForEach(Shell.TaskList.allCases, id: \.self) { list in
                    let active = shell.route == .tasks(list) && shell.views.openedId == nil
                    let n = counts.count(list)
                    Button {
                        if shell.route == .tasks(list) { shell.openTaskView(list, session) } else { shell.route = .tasks(list) }
                        shell.drawerOpen = false
                    } label: {
                        HStack(spacing: 10) {
                            Icon(list.icon, 16, active ? p.accent.color : p.text2.color)
                            Text(list.title).font(.web(14, 500)).foregroundStyle(active ? p.accent.color : p.text2.color)
                            Spacer(minLength: 0)
                            if n > 0 {
                                let alarm = list == .today && counts.overdue > 0
                                Text("\(n)").font(.web(10.5, 600)).monospacedDigit()
                                    .foregroundStyle(alarm ? p.danger.color : p.text2.color)
                                    .padding(.horizontal, 6).frame(minWidth: 18, minHeight: 18)
                                    .background(alarm ? p.dangerSoft.color : p.bgHover.color, in: Capsule())
                            }
                        }
                        .padding(.horizontal, 10).frame(height: 32)
                        .background(active ? p.bgActive.color : Color.clear, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
                    }
                    .buttonStyle(PressStyle(radius: 7, pressed: p.bgPressed.color))
                }
                // While the view shows as a calendar, the small month to jump to a day (the web's Calendar panel, moved here).
                if shell.tv.presentation == .calendar {
                    CalendarMiniMonth().padding(.top, 12).padding(.horizontal, 4)
                }
                // "My views" (always), then "Shared in <Workspace>" for each workspace the filter includes.
                GroupHeading(title: L10n.tasksViewsMine, icon: nil, open: true, plus: nil, toggle: {})
                    .padding(.top, 16)
                ForEach(mine, id: \.id) { v in viewRow(v, p) }
                ForEach(shared, id: \.workspace.id) { g in
                    GroupHeading(title: L10n.tasksViewsSharedIn(workspace: g.workspace.name), icon: nil, open: true, plus: nil, toggle: {})
                        .padding(.top, 10)
                    ForEach(g.views, id: \.id) { v in viewRow(v, p) }
                }
                Button { shell.views.startNew(shell) } label: {
                    HStack(spacing: 10) {
                        Icon("plus", 16, p.text2.color)
                        Text("New view").font(.web(14, 500)).foregroundStyle(p.text2.color)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10).frame(height: 32)
                }
                .buttonStyle(PressStyle(radius: 7, pressed: p.bgPressed.color))
            }
            .padding(.horizontal, 8)
        }
    }

    private func viewRow(_ v: SavedViewInfo, _ p: Palette) -> some View {
        let active = shell.views.openedId == v.id
        let icon = v.sharedWorkspaceId != nil ? "users" : (v.presentation == .calendar ? "calendar-days" : "bookmark")
        return Button { shell.views.open(v, shell, session) } label: {
            HStack(spacing: 10) {
                Icon(icon, 15, active ? p.accent.color : p.text2.color)
                Text(v.name).font(.web(14, 500)).foregroundStyle(active ? p.accent.color : p.text2.color).lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10).frame(height: 32)
            .background(active ? p.bgActive.color : Color.clear, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
        }
        .buttonStyle(PressStyle(radius: 7, pressed: p.bgPressed.color))
    }
}

/// The web's `RenameInput` (`.input.input-sm.sb-rename`, 24 high): Enter or leaving the field saves, Escape cancels.
struct RenameField: View {
    let initial: String
    let done: (String?) -> Void
    @State private var text = ""
    @State private var finished = false
    @FocusState private var focused: Bool
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        TextField("", text: $text)
            .font(.web(13))
            .foregroundStyle(p.text.color)
            .tint(p.accent.color)
            .focused($focused)
            .submitLabel(.done)
            .sentenceAutocapitalization()
            .padding(.horizontal, 8)
            .frame(height: 24)
            .background(p.bg.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(focused ? p.accent.color : p.border.color, lineWidth: 1))
            .onSubmit { finish() }
            .onKeyPress(.escape) { finished = true; done(nil); return .handled }
            .onChange(of: focused) { _, now in if !now { finish() } }
            .onAppear {
                text = initial
                DispatchQueue.main.asyncAfter(deadline: .now() + (LookData.state == nil ? 0.1 : 0)) { focused = true }
            }
    }

    private func finish() {
        guard !finished else { return }
        finished = true
        let value = text.trimmingCharacters(in: .whitespaces)
        done(value.isEmpty || value == initial ? nil : value)
    }
}
