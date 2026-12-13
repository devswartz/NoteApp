import NotiveloCore
import SwiftUI

/// The Notes view's second panel (NotesPanel.tsx `PagesPanel`): the selected section's pages, with a sort menu and New page,
/// then each subsection that has pages under a header of its own. Shown next to the sidebar from 1200 pt (Sidebar.tsx
/// `FOLD_QUERY`) while Settings ▸ Appearance ▸ "Show pages in a separate panel" is on (the default); otherwise, and on phones,
/// the pages fold under their sections in the tree.
struct PagesPanel: View {
    /// UserDefaults key of the Appearance setting (web `sidebarState.pagesPanel`, default on).
    static let settingKey = "pagesPanel"
    /// UserDefaults key of the sort ("manual", "title" or "updated"; web `pageSort`).
    static let sortKey = "pageSort"
    /// The web's `PAGES_DEFAULT` width.
    static let width: CGFloat = 200
    /// Windows narrower than this fold the pages into the tree (web `(max-width: 1199px)`).
    static let minWindow: CGFloat = 1200

    /// Whether the panel shows for this route and width.
    static func shows(_ shell: Shell, width: CGFloat, setting: Bool) -> Bool {
        guard setting, width >= minWindow else { return false }
        switch shell.route {
        case .tasks, .calendar, .settings: return false
        default: return true
        }
    }

    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @AppStorage(PagesPanel.sortKey) private var sort = "manual"
    let theme = Theme.shared

    static let sorts: [(String, String)] = [("manual", "Manual order"), ("title", "Title"), ("updated", "Last edited")]

    static func sorted(_ pages: [PageMeta], _ sort: String) -> [PageMeta] {
        switch sort {
        case "title":
            return pages.sorted {
                ($0.title.isEmpty ? "Untitled" : $0.title).localizedStandardCompare($1.title.isEmpty ? "Untitled" : $1.title) == .orderedAscending
            }
        case "updated": return pages.sorted { $0.updatedAt > $1.updatedAt }
        default: return pages
        }
    }

    var body: some View {
        let p = theme.chrome
        let tree = session.shownTree
        let section = tree.flatMap { selectedSection($0) }
        let canEdit = session.canEditTree || session.preview
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                if let section {
                    RoundedRectangle(cornerRadius: 2).fill(PlatformColor(css: section.color).color).frame(width: 4, height: 14)
                }
                Text(section?.name ?? "Pages").font(.web(14, 650)).foregroundStyle(p.text.color).lineLimit(1).truncationMode(.tail)
                Spacer(minLength: 0)
                if let section {
                    Menu {
                        ForEach(Self.sorts, id: \.0) { s in
                            Button { sort = s.0 } label: {
                                if sort == s.0 { Label(s.1, systemImage: "checkmark") } else { Text(s.1) }
                            }
                        }
                    } label: {
                        Icon("arrow-down-up", 15, p.text2.color).frame(width: 24, height: 24).contentShape(Rectangle())
                    }
                    .plainMenu().fixedSize()
                    .help(L10n.sidebarSortPages).accessibilityLabel(L10n.sidebarSortPages)
                    if canEdit {
                        Button { shell.newPage(in: section.id, session) } label: { Icon("file-plus", 15, p.text2.color).frame(width: 24, height: 24) }
                            .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                            .help(L10n.sidebarNewPage).accessibilityLabel(L10n.sidebarNewPage)
                            .accessibilityIdentifier("page-add")
                    }
                }
            }
            .padding(.top, 10).padding(.horizontal, 12).padding(.bottom, 6)
            .frame(minHeight: 52)

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let tree, let section {
                        let index = TreeIndex(tree)
                        let pages = Self.sorted(index.pages(in: section), sort)
                        let subs = index.sections(in: section).filter { index.subtreeHasPages($0) }
                        ForEach(pages, id: \.id) { page in
                            PageRowView(page: page, depth: 0, rowKey: "panel:", inPanel: true, draggable: sort == "manual")
                        }
                        ForEach(subs, id: \.id) { sub in
                            SubsectionPages(rootId: section.id, section: sub, index: index, depth: 0, sort: sort)
                        }
                        if pages.isEmpty && subs.isEmpty {
                            VStack(alignment: .leading, spacing: 10) {
                                Text(L10n.sidebarNoPagesYet).font(.web(12.5)).foregroundStyle(p.textMuted.color)
                                if canEdit {
                                    Button { shell.newPage(in: section.id, session) } label: {
                                        HStack(spacing: 6) {
                                            Icon("plus", 14, p.text.color)
                                            Text(L10n.sidebarNewPage).font(.web(13, 500)).foregroundStyle(p.text.color)
                                        }
                                        .padding(.horizontal, 10).frame(height: 28)
                                        .overlay(RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(p.border.color, lineWidth: 1))
                                    }
                                    .buttonStyle(PressStyle(radius: 7, pressed: p.bgPressed.color))
                                }
                            }
                            .padding(.horizontal, 6).padding(.top, 8)
                        }
                    }
                }
                .padding(.horizontal, 8).padding(.bottom, 16)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .noEdgeEffect()
            // Dropping a page on the list's empty space moves it to the end of this section.
            .treeDnD(drag: nil, target: section.map { DropTarget.section($0.id) })
        }
        .frame(maxHeight: .infinity, alignment: .top)
        .background(theme.chrome.bgSidebar.color)
    }

    /// The open page's section, the open section, else the first section of the notebook the sidebar shows.
    private func selectedSection(_ tree: Tree) -> CoreSection? {
        switch shell.route {
        case let .page(id):
            if let sid = tree.pages.first(where: { $0.id == id })?.sectionId { return tree.sections.first { $0.id == sid } }
        case let .section(id):
            return tree.sections.first { $0.id == id }
        default:
            break
        }
        guard let nb = currentNotebook(tree, shell) else { return nil }
        return TreeIndex(tree).sections(in: nb).first
    }
}

/// A subsection's pages in the pages panel, under a foldable header that opens the subsection (NotesPanel.tsx `SubsectionPages`).
private struct SubsectionPages: View {
    let rootId: String
    let section: CoreSection
    let index: TreeIndex
    let depth: Int
    let sort: String
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let key = "subpages:\(rootId):\(section.id)"
        // Folded state shares the tree's set: listed in it means folded here (open by default, as on the web).
        let closed = shell.expanded.contains(key)
        let pages = PagesPanel.sorted(index.pages(in: section), sort)
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 6) {
                Button {
                    if closed { shell.expanded.remove(key) } else { shell.expanded.insert(key) }
                } label: {
                    Icon(closed ? "chevron-right" : "chevron-down", 13, p.textMuted.color).frame(width: 16, height: 24).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(closed ? "Show \(section.name)" : "Hide \(section.name)")
                RoundedRectangle(cornerRadius: 2).fill(PlatformColor(css: section.color).color).frame(width: 4, height: 12)
                Button { shell.openSection(section.id, session) } label: {
                    Text(section.name).font(.web(12.5, 600)).foregroundStyle(p.text2.color).lineLimit(1)
                }
                .buttonStyle(.plain)
                .help("Open \(section.name)")
                Spacer(minLength: 0)
                if closed, !pages.isEmpty { Text("\(pages.count)").font(.web(11)).foregroundStyle(p.textMuted.color) }
            }
            .padding(.leading, 4 + 12 * CGFloat(depth)).padding(.top, 8)
            if !closed {
                ForEach(pages, id: \.id) { page in
                    PageRowView(page: page, depth: depth, rowKey: "panel:", inPanel: true, draggable: sort == "manual")
                }
                ForEach(index.sections(in: section).filter { index.subtreeHasPages($0) }, id: \.id) { sub in
                    SubsectionPages(rootId: rootId, section: sub, index: index, depth: depth + 1, sort: sort)
                }
            }
        }
    }
}
