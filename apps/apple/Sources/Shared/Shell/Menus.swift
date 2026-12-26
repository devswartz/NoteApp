import NotiveloCore
import SwiftUI
import UniformTypeIdentifiers

private struct MenuPaddingKey: EnvironmentKey {
    static let defaultValue: CGFloat = 6
}

private struct TickNegatedKey: EnvironmentKey {
    static let defaultValue = false
}

extension EnvironmentValues {
    /// The ticks in this menu are red crosses: the filter is "Is not" (the web's `fp-box.is-not`).
    var tickNegated: Bool {
        get { self[TickNegatedKey.self] }
        set { self[TickNegatedKey.self] = newValue }
    }

    /// The enclosing menu card's padding (separators run out to its edges).
    var menuPadding: CGFloat {
        get { self[MenuPaddingKey.self] }
        set { self[MenuPaddingKey.self] = newValue }
    }
}

private struct MenuContentHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// A popover in the web's menu style (LOOK.md 4.9): `--bg-elevated`, 1 pt border, radius 12,
/// `--shadow-lg`, padding 6.
struct MenuCard<Content: View>: View {
    let palette: Palette
    var width: CGFloat
    var radius: CGFloat = 12
    var padding: CGFloat = 6
    /// Taller than this, the content is cut off (a phone's popover can't scroll here).
    var maxHeight: CGFloat? = nil
    /// With a `maxHeight`: the content scrolls inside it instead of being cut off (the phone's long page menu, whose last item is Delete page).
    var scrolls = false
    @ViewBuilder let content: () -> Content

    /// The content's own height, measured, so a scrolling card is as tall as its items up to `maxHeight`.
    @State private var contentHeight: CGFloat = 0

    var body: some View {
        Group {
            if scrolls, let maxHeight {
                // The ScrollView must not be `fixedSize`d (that gives it its whole content height, which the frame then only
                // clips: nothing scrolls, Devon 2026-12-21). It gets an explicit height: the content's, capped at `maxHeight`.
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 0) { content() }
                        .background(GeometryReader { g in Color.clear.preference(key: MenuContentHeightKey.self, value: g.size.height) })
                }
                .onPreferenceChange(MenuContentHeightKey.self) { contentHeight = $0 }
                .frame(height: contentHeight > 0 ? min(contentHeight, maxHeight) : maxHeight, alignment: .top)
            } else {
                VStack(alignment: .leading, spacing: 0) { content() }
                    .fixedSize(horizontal: false, vertical: true)
                    // Any other card is as tall as its items, cut at `maxHeight` (the saved views menu had empty space under
                    // Delete view, Mac audit 90).
                    .frame(maxHeight: maxHeight, alignment: .top)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
            .clipped()
            .padding(padding)
            .frame(width: width, alignment: .leading)
            .background(palette.bgElevated.color, in: RoundedRectangle(cornerRadius: radius, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: radius, style: .continuous).stroke(palette.border.color, lineWidth: 1))
            .shadowLg(palette)
            .environment(\.menuPadding, padding)
    }
}

/// A menu item: 32 high, icon column 18 (icon 15 muted), text 14, hint 12 muted, check for the current choice.
struct MenuItem: View {
    let palette: Palette
    let title: String
    var icon: String?
    var hint: String?
    /// Muted small text after the title ("Ann · Design, Ops": a person's teams in a search).
    var sub: String?
    var tile: String?
    /// A colour (#rrggbb) drawn as a dot in the icon column (the web's `LabelDot`: a tag or a team).
    var dot: String?
    var note: String?
    var danger = false
    var disabled = false
    var checked = false
    var trailingChevron = false
    /// Extra leading space for a nested row (a person under a team) and a half-ticked mark (some of a team's people).
    var indent: CGFloat = 0
    var partial = false
    let action: () -> Void
    @Environment(\.tickNegated) private var negated
    @Environment(\.phoneLayout) private var phone

    var body: some View {
        let p = palette
        let fg = danger ? p.danger : p.text
        Button(action: action) {
            HStack(alignment: note == nil ? .center : .top, spacing: 10) {
                if let tile {
                    LetterTile(letter: tile,
                               fill: AnyShapeStyle(LinearGradient(colors: [PlatformColor(hex: 0x6366F1).color, PlatformColor(hex: 0x8B5CF6).color],
                                                                  startPoint: .topLeading, endPoint: .bottomTrailing)),
                               size: 20, radius: 6, fontSize: 11)
                } else {
                    Group {
                        if let dot { Circle().fill(PlatformColor(css: dot).color).frame(width: 10, height: 10) }
                        else if let icon { Icon(icon, 15, (danger ? p.danger : p.textMuted).color) } else { Color.clear }
                    }
                    .frame(width: 18, height: 18)
                }
                VStack(alignment: .leading, spacing: 2) {
                    if let sub, !sub.isEmpty {
                        (Text(title).font(.web(phone ? 15 : 14)).foregroundColor(fg.color)
                            + Text(" \u{00B7} " + sub).font(.web(phone ? 12 : 11.5)).foregroundColor(p.textMuted.color)).lineLimit(1)
                    } else {
                        Text(title).font(.web(phone ? 15 : 14)).foregroundStyle(fg.color).lineLimit(1)
                    }
                    if let note {
                        Text(note).font(.web(phone ? 12 : 11.5)).foregroundStyle(p.textMuted.color).fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: phone ? 262 : 240, alignment: .leading)
                    }
                }
                Spacer(minLength: 0)
                if let hint { Text(hint).font(.web(12)).foregroundStyle(p.textMuted.color).padding(.leading, 16) }
                if checked { negated ? Icon("x", 14, p.danger.color) : Icon("check", 14, p.accent.color) } else if partial { Icon("minus", 14, p.accent.color) }
                if trailingChevron { Icon("chevron-right", 14, p.textMuted.color) }
            }
            .padding(.leading, 10 + indent).padding(.trailing, 10)
            .padding(.vertical, note == nil ? 0 : (phone ? 11 : 7))
            .frame(minHeight: phone ? 44 : 32)
        }
        .buttonStyle(PressStyle(radius: 6, pressed: (danger ? p.danger.withAlphaComponent(0.12) : p.bgHover).color))
        .disabled(disabled)
        .opacity(disabled ? 0.6 : 1)
    }
}

/// The menu label row (MY NOTEBOOKS, THEME …): 11.5/600 uppercase muted.
struct MenuLabel: View {
    @Environment(\.phoneLayout) private var phone
    let palette: Palette
    let text: String
    var body: some View {
        Text(text.uppercased()).font(.web(11.5, 600)).tracking(0.35).foregroundStyle(palette.textMuted.color)
            .padding(.horizontal, 10).padding(.top, phone ? 10 : 6).padding(.bottom, phone ? 3 : 4)
    }
}

/// A separator running to the popover's edges, 6 pt above and below.
struct MenuSeparator: View {
    let palette: Palette
    @Environment(\.menuPadding) private var pad
    var body: some View {
        Rectangle().fill(palette.border.color).frame(height: 1).padding(.horizontal, -pad).padding(.vertical, 6)
    }
}

/// The colour row in notebook and section menus: 20×20 circles, gap 6, padding 8.
struct ColorRow: View {
    let palette: Palette
    let selected: String?
    let pick: (String) -> Void
    @Environment(\.phoneLayout) private var phone
    static let colors = ["#6366f1", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#ec4899", "#8b5cf6", "#64748b"]

    var body: some View {
        HStack(spacing: phone ? 12 : 6) {
            ForEach(Self.colors, id: \.self) { c in
                Button { pick(c) } label: {
                    Circle().fill(PlatformColor(css: c).color).frame(width: phone ? 32 : 20, height: phone ? 32 : 20)
                        .overlay { if c.lowercased() == selected?.lowercased() { Icon("check", phone ? 16 : 12, .white) } }
                }
                .buttonStyle(.plain)
            }
        }
        .padding(.horizontal, 8).padding(.vertical, phone ? 12 : 8)
    }
}

/// Every menu of the shell, placed at its anchor; a tap outside closes it.
struct MenuLayer: View {
    let width: CGFloat
    let height: CGFloat
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    @Environment(\.phoneLayout) private var phone
    /// Notebook dropdown drag and drop: the notebook being dragged and the workspace group it is over.
    @State private var draggedNotebook: String?
    @State private var dropWorkspace: String?
    @State private var dropNotebook: NotebookDropMark?
    let theme = Theme.shared
    let focus = EditorFocus.shared
    @AppStorage(PrintPrefs.key) private var printColour = false

    /// Phones open the notebook, section and page-row menus as bottom sheets over a dimmed screen.
    private func isSheet(_ menu: Shell.Menu) -> Bool {
        guard phone else { return false }
        switch menu {
        case .inbox, .notebookOptions, .section, .pageRow, .pageIcon, .tableMenu, .codeLanguage, .savedViews, .taskLine, .taskSplit, .taskRow: return true
        case .taskGroup, .taskSort, .taskKinds, .taskStatus, .taskAssignee, .taskAssignedBy, .taskTags, .taskNoTags, .taskNotebook, .taskSection, .taskTeam, .taskPriority, .taskMore: return true
        case .taskSetDue, .taskSetAssignee, .taskSetPriority, .taskSetTags, .taskSaveMenu, .taskViewsPicker, .taskViewOptions: return true
        default: return false
        }
    }

    var body: some View {
        if let menu = shell.menu {
            ZStack(alignment: .topLeading) {
                (isSheet(menu) ? theme.chrome.bgOverlay.color : Color.black.opacity(0.001))
                    .contentShape(Rectangle())
                    .onTapGesture { shell.menu = nil }
                placed(menu)
            }
            .frame(width: width, height: height)
            .coversCanvas()
        }
    }

    /// A bottom sheet: 8 pt from the sides and the bottom.
    private func sheet<V: View>(_ content: V) -> some View {
        VStack(spacing: 0) {
            Spacer(minLength: 0)
            content.padding(.bottom, 8)
        }
        .frame(width: width, height: height)
    }

    private func anchorFrame(_ id: String) -> CGRect {
        shell.frames[id] ?? CGRect(x: width / 2, y: 60, width: 0, height: 0)
    }

    /// The popover's corner at a point: below start-aligned, below end-aligned, or right of a rail button bottom-aligned.
    private func at<V: View>(_ point: CGPoint, _ alignment: Alignment, _ content: V) -> some View {
        Color.clear.frame(width: 0, height: 0)
            .overlay(alignment: alignment) { content.fixedSize() }
            .position(x: min(max(point.x, 8), width - 8), y: min(max(point.y, 8), height - 8))
    }

    @ViewBuilder
    private func placed(_ menu: Shell.Menu) -> some View {
        let p = theme.chrome
        switch menu {
        case .inbox:
            if phone {
                sheet(InboxCard(palette: p, width: width - 16, listHeight: height * 0.5))
            } else {
                let f = anchorFrame("rail-bell")
                at(CGPoint(x: f.maxX + 8, y: min(f.maxY + 5, height - 8)), .bottomLeading,
                   InboxCard(palette: p, width: min(380, width - 24), listHeight: min(460, height * 0.6)))
            }
        case .account:
            if phone {
                let f = anchorFrame("drawer-account")
                at(CGPoint(x: f.minX, y: f.minY + 2), .bottomLeading, accountMenu(p))
            } else {
                let f = anchorFrame("rail-account")
                at(CGPoint(x: f.maxX + 8, y: min(f.maxY + 5, height - 8)), .bottomLeading, accountMenu(p))
            }
        case .workspace:
            // The workspace switcher is gone (unified workspaces): Settings > Workspaces has what it reached.
            EmptyView()
        case .notebookPicker:
            let f = anchorFrame("notebook-picker")
            at(CGPoint(x: f.minX + (phone ? 6 : 0), y: f.maxY + 6), .topLeading, notebookPicker(p))
        case .notebookOptions:
            if phone {
                sheet(notebookOptions(p))
            } else {
                let f = anchorFrame("notebook-options")
                at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, notebookOptions(p))
            }
        case let .section(id):
            if phone {
                sheet(sectionMenu(p, id))
            } else {
                let f = anchorFrame("section:\(id)")
                at(CGPoint(x: f.minX + 24, y: f.maxY + 6), .topLeading, sectionMenu(p, id))
            }
        case let .pageRow(id):
            if phone {
                sheet(pageRowMenu(p, id))
            } else {
                let f = anchorFrame("page:\(id)")
                at(CGPoint(x: f.minX + 24, y: f.maxY + 6), .topLeading, pageRowMenu(p, id))
            }
        case let .pageIcon(id):
            if phone {
                sheet(iconPicker(p, id))
            } else {
                let f = anchorFrame("page-icon")
                at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, iconPicker(p, id))
            }
        case .presence:
            let f = anchorFrame("page-presence")
            at(CGPoint(x: f.maxX, y: f.maxY + 6), .topTrailing, PresenceMenu(palette: p, people: shell.presenceList(session)))
        case .pageOptions:
            let f = anchorFrame("page-options")
            at(CGPoint(x: f.maxX, y: f.maxY + 6), .topTrailing, pageOptions(p))
        case .blockType:
            let f = anchorFrame("rb-block")
            at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, blockMenu(p))
        case .textColor:
            let f = anchorFrame("rb-text-colour")
            at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, colorMenu(theme.page, highlight: false))
        case .highlight:
            let f = anchorFrame("rb-highlight")
            at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, colorMenu(theme.page, highlight: true))
        case .taskSplit:
            if phone {
                sheet(TaskMenuCard(palette: p, pageId: openPageId))
            } else {
                let f = anchorFrame("rb-task")
                at(CGPoint(x: f.minX - 30, y: f.maxY + 6), .topLeading, TaskMenuCard(palette: p, pageId: openPageId))
            }
        case .pageColor:
            let f = anchorFrame("rb-page-colour")
            at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, pageColorMenu(p))
        case .ruleLines:
            let f = anchorFrame("rb-rule-lines")
            at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, ruleMenu(p))
        case .tableMenu:
            if phone {
                sheet(TableMenuCard(palette: p, state: focus.table, width: width))
            } else {
                let f = anchorFrame("rb-table")
                at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, TableMenuCard(palette: p, state: focus.table, width: width))
            }
        case .codeLanguage:
            if phone {
                sheet(CodeLanguageMenu(palette: p, width: width))
            } else {
                let f = anchorFrame("rb-codeLang")
                at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, CodeLanguageMenu(palette: p, width: width))
            }
        case let .taskLine(id, page):
            // On the page's palette (Hybrid: light), as the web's line menu sits in the note.
            if phone {
                sheet(TaskLineMenu(palette: theme.page, taskId: id, pageId: page))
            } else {
                let f = anchorFrame("task-line-menu")
                at(CGPoint(x: f.maxX, y: f.maxY + 4), .topTrailing, TaskLineMenu(palette: theme.page, taskId: id, pageId: page))
            }
        case let .taskRow(id, pick):
            if phone {
                sheet(TaskRowPickCard(taskId: id, pick: pick, width: width - 16, maxHeight: height * 0.75))
            } else {
                let place = rowPickPlacement(id, pick, phone: false, frame: anchorFrame(Shell.rowAnchor(id, pick)))
                at(place.point, place.alignment, TaskRowPickCard(taskId: id, pick: pick, width: place.width, maxHeight: place.maxHeight))
            }
        case .notesImport:
            let f = anchorFrame("rb-notes-import")
            at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, notesImportMenu(p))
        case .savedViews:
            if phone {
                sheet(SavedViewsMenu(palette: p))
            } else {
                let f = anchorFrame("rb-savedViews")
                at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, SavedViewsMenu(palette: p))
            }
        case .taskGroup, .taskSort, .taskKinds, .taskStatus, .taskAssignee, .taskAssignedBy, .taskTags, .taskNoTags, .taskNotebook, .taskSection, .taskTeam, .taskPriority, .taskMore:
            if phone {
                sheet(TaskFilterMenu(menu: menu, palette: p))
            } else {
                // From a filter chip or "+ Filter" when one opened it; else the ribbon button.
                let f = shell.taskMenuAnchor.flatMap { shell.frames[$0] } ?? anchorFrame(TaskFilterMenu.anchor(menu))
                at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, TaskFilterMenu(menu: menu, palette: p))
            }
        case .taskSetDue, .taskSetAssignee, .taskSetPriority, .taskSetTags, .taskSaveMenu, .taskViewsPicker, .taskViewOptions:
            if phone {
                sheet(TaskActionMenu(menu: menu, palette: p))
            } else {
                let f = anchorFrame("rb-" + String(describing: menu))
                at(CGPoint(x: f.minX, y: f.maxY + 6), .topLeading, TaskActionMenu(menu: menu, palette: p))
            }
        }
    }

    /// The page icon's emoji picker (the web's `IconPicker`).
    private func iconPicker(_ p: Palette, _ id: String) -> some View {
        let has = !(session.shownTree?.pages.first { $0.id == id }?.icon ?? "").isEmpty
        return IconPickerCard(palette: p, hasIcon: has) { emoji in
            shell.menu = nil
            shell.setPageIcon(id, emoji, session)
        }
    }

    // MARK: Rail and sidebar menus

    private func accountMenu(_ p: Palette) -> some View {
        let user = session.shownUser
        return MenuCard(palette: p, width: 262) {
            VStack(alignment: .leading, spacing: 2) {
                Text(user?.name ?? "").font(.web(14, 600)).foregroundStyle(p.text.color)
                Text(user?.email ?? "").font(.web(12.5)).foregroundStyle(p.textMuted.color)
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            MenuSeparator(palette: p)
            MenuLabel(palette: p, text: "Theme")
            HStack(spacing: 2) {
                ForEach(ThemeMode.allCases, id: \.self) { mode in
                    let active = theme.mode == mode
                    Button { theme.mode = mode } label: {
                        VStack(spacing: 3) {
                            Icon(mode.icon, 14, (active ? p.text : p.text2).color)
                            Text(mode.label).font(.web(11.5, 500)).foregroundStyle((active ? p.text : p.text2).color)
                        }
                        .frame(maxWidth: .infinity).frame(height: 42)
                        .background(active ? p.bg.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        .shadowSm(p)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(2)
            .background(p.bgSubtle.color, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).stroke(p.border.color, lineWidth: 1))
            .padding(.horizontal, 4).padding(.bottom, 2)
            MenuSeparator(palette: p)
            MenuItem(palette: p, title: "Settings", icon: "settings") { shell.openSettings() }
            MenuItem(palette: p, title: "Workspaces", icon: "building-complex") { shell.openSettings("workspaces") }
            MenuItem(palette: p, title: "Keyboard shortcuts", icon: "keyboard", hint: "?") { shell.openSettings("shortcuts") }
            if !session.preview {
                MenuItem(palette: p, title: session.lockStatus?.hasPassword == true ? "Change locked pages password…" : "Set a locked pages password…", icon: "lock") {
                    shell.openSheet(.lock(session.lockStatus?.hasPassword == true ? .changePassword : .setPassword), session, "Locked pages")
                }
                if session.locksOpen {
                    MenuItem(palette: p, title: "Lock pages now", icon: "lock") {
                        shell.menu = nil
                        session.lockNow()
                    }
                }
            }
            if session.isStaging {
                MenuItem(palette: p, title: "Server: \(session.host)", icon: "globe", disabled: true) {}
            }
            MenuSeparator(palette: p)
            MenuItem(palette: p, title: "Sign out", icon: "log-out") {
                shell.menu = nil
                session.signOut()
            }
        }
    }

    /// How far a workspace's rows indent under its header in the notebook dropdown (16, as on the web and the other apps).
    static let workspaceRowLead: CGFloat = 16

    /// Every notebook you can see, under a header per workspace (collapsible), "New notebook" at the end of each group: the
    /// web's unified notebook dropdown (docs/design/screens/unified-dropdown.png).
    private func notebookPicker(_ p: Palette) -> some View {
        let tree = session.shownTree
        let current = currentNotebook(tree, shell)
        let groups = session.notebookGroups
        return MenuCard(palette: p, width: phone ? 274 : 260, maxHeight: phone ? height * 0.7 : height - 120, scrolls: true) {
            ForEach(Array(groups.enumerated()), id: \.element.workspace.id) { i, group in
                let ws = group.workspace
                let collapsed = shell.collapsedWorkspaces.contains(ws.id)
                if i > 0 { MenuSeparator(palette: p) }
                let dropOn = dropWorkspace == ws.id
                Button {
                    if collapsed { shell.collapsedWorkspaces.remove(ws.id) } else { shell.collapsedWorkspaces.insert(ws.id) }
                } label: {
                    HStack(spacing: 8) {
                        LetterTile(letter: ws.name,
                                   fill: AnyShapeStyle(LinearGradient(colors: [PlatformColor(hex: 0x6366F1).color, PlatformColor(hex: 0x8B5CF6).color],
                                                                      startPoint: .topLeading, endPoint: .bottomTrailing)),
                                   size: 18, radius: 5, fontSize: 10)
                        Text(ws.name.uppercased()).font(.web(phone ? 13 : 12, 600)).tracking(0.35).foregroundStyle(p.textMuted.color).lineLimit(1)
                        Icon(collapsed ? "chevron-right" : "chevron-down", 12, p.textMuted.color)
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10).frame(height: phone ? 40 : 30)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(ws.name), \(collapsed ? "collapsed" : "expanded")")
                .background(dropOn ? p.accent.color.opacity(0.18) : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(dropOn ? p.accent.color : Color.clear, lineWidth: 1.5))
                .dropDestination(for: String.self) { items, _ in
                    defer { draggedNotebook = nil; dropWorkspace = nil }
                    guard let id = items.compactMap(notebookDragId).first,
                          canDropNotebook(manages: session.role(notebook: id) == .manage, from: session.workspaceOf(notebook: id),
                                          onto: ws.id, session.workspaces) else { return false }
                    // Never moves here: the sheet runs the dry run and asks first.
                    shell.openSheet(.moveNotebookDrop(id, ws.id), session, L10n.moveNotebookMenu)
                    return true
                } isTargeted: { on in
                    if on {
                        // Only light the group up when this notebook could go there.
                        if let id = draggedNotebook,
                           canDropNotebook(manages: session.role(notebook: id) == .manage, from: session.workspaceOf(notebook: id),
                                           onto: ws.id, session.workspaces) { dropWorkspace = ws.id }
                    } else if dropWorkspace == ws.id { dropWorkspace = nil }
                }
                // The header sits at the left edge; its notebooks and "New notebook" indent under it (web: .nb-ws-body).
                if !collapsed {
                    // Drag to reorder (the web's NotebookGroups.tsx `draggable`): the open workspace's notebooks, when you can edit.
                    let reorder = !session.preview && session.canEditTree && ws.id == session.workspaceId
                    ForEach(group.notebooks, id: \.id) { nb in
                        Button {
                            // Open it as the desktop does (its last or first page, else its own screen). Only setting
                            // `notebookId` (the phone did) changed nothing while a page or section was open, as the
                            // drawer's notebook follows the route, and since Notes reopens the last page (place memory) one
                            // nearly always is: the pick didn't take (iPhone, 1.99.6xx).
                            shell.openNotebook(nb.id, session, phone: phone)
                        } label: {
                            HStack(spacing: 10) {
                                LetterTile(letter: nb.name, fill: AnyShapeStyle(PlatformColor(css: nb.color).color), size: 18, radius: 5, fontSize: 10)
                                Text(nb.name).font(.web(phone ? 15 : 14)).foregroundStyle(p.text.color).lineLimit(1)
                                Spacer(minLength: 0)
                                if session.onlyMe(notebook: nb.id) {
                                    Icon("lock", 13, p.textMuted.color).accessibilityLabel("Only you")
                                }
                                if nb.id == current?.id { Icon("check", 14, p.accent.color).padding(.leading, 2) }
                            }
                            .padding(.horizontal, 10).frame(height: phone ? 44 : 32)
                        }
                        .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
                        .padding(.leading, Self.workspaceRowLead)
                        .modifier(NotebookDragSource(id: nb.id, enabled: reorder || (!session.preview && session.role(notebook: nb.id) == .manage && session.workspaces.count > 1),
                                                     dragged: $draggedNotebook))
                        .modifier(NotebookDropRow(id: nb.id, enabled: reorder, active: draggedNotebook != nb.id && group.notebooks.contains { $0.id == draggedNotebook },
                                                  accent: p.accent.color, mark: $dropNotebook) { payload, after in
                            placeNotebook(payload, on: nb.id, after: after, among: group.notebooks.map(\.id), in: ws.id)
                        })
                    }
                    if ws.role != "viewer" {
                        Button { shell.newNotebook(session, in: ws.id) } label: {
                            HStack(spacing: 10) {
                                Icon("book-plus", 15, p.textMuted.color).frame(width: 18)
                                Text("New notebook").font(.web(phone ? 15 : 14)).foregroundStyle(p.textMuted.color)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 10).frame(height: phone ? 44 : 32)
                        }
                        .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
                        .padding(.leading, Self.workspaceRowLead)
                    }
                }
            }
            // Pages shared with me, in the notebook dropdown as on the web (NotesPanel.tsx `SharedWithMe`; Mac audit 81).
            if !session.preview && !session.sharedPages.isEmpty {
                MenuSeparator(palette: p)
                MenuLabel(palette: p, text: L10n.catchUpSharedWithMe)
                ForEach(session.sharedPages, id: \.id) { entry in SharedPageMenuRow(entry: entry, palette: p) }
            }
            // The web's "Manage workspaces…" at the foot of the dropdown: Settings → Workspaces (the list).
            MenuSeparator(palette: p)
            Button { shell.openSettings("workspaces") } label: {
                HStack(spacing: 10) {
                    Icon("building-complex", 15, p.textMuted.color).frame(width: 18)
                    Text("Manage workspaces…").font(.web(phone ? 15 : 14)).foregroundStyle(p.text.color)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 10).frame(height: phone ? 44 : 32)
            }
            .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
        }
        #if os(macOS)
        // A drag that is cancelled or let go elsewhere tells nobody here: the workspace it was over stayed lit, and its
        // rows stayed places to drop. Nothing is being dragged once the mouse button is up (as `TreeDnD`).
        .task(id: draggedNotebook) {
            guard draggedNotebook != nil else { return }
            repeat { try? await _Concurrency.Task.sleep(for: .milliseconds(150)) } while !_Concurrency.Task.isCancelled && NSEvent.pressedMouseButtons != 0
            // A drop made as the button came up is handled first.
            try? await _Concurrency.Task.sleep(for: .milliseconds(150))
            if !_Concurrency.Task.isCancelled { draggedNotebook = nil; dropWorkspace = nil; dropNotebook = nil }
        }
        #endif
    }

    /// A notebook dropped on another one of the open workspace: it goes before or after it (core `queueMoveNotebook`, the
    /// web's `POST /notebooks/:id/move`). No toast, as on the web: the list shows the new order.
    private func placeNotebook(_ payload: String, on target: String, after: Bool, among order: [String], in workspace: String) {
        draggedNotebook = nil
        guard let id = notebookDragId(payload),
              let at = NotebookReorder.index(order: order, dragged: id, target: target, after: after) else { return }
        session.changeTree(workspace: workspace, { core, _ -> Void in try core.queueMoveNotebook(notebookId: id, index: UInt32(at)) }) { result in
            if case let .failure(e) = result, !(e is CancellationError) { shell.say(SessionModel.plainMessage(e)) }
        }
    }

    /// The notebook menu, or its Follow sub-view (Catch up, `CatchUpFollow.swift`).
    @ViewBuilder private func notebookOptions(_ p: Palette) -> some View {
        let nb = currentNotebook(session.shownTree, shell)
        if let nb, shell.catchUp.followOpen == nb.id {
            MenuCard(palette: p, width: phone ? width - 16 : 300, radius: phone ? 16 : 12, padding: phone ? 8 : 6) {
                FollowMenuItems(palette: p, notebook: nb)
            }
        } else {
            notebookMain(p, nb)
        }
    }

    private func notebookMain(_ p: Palette, _ nb: Notebook?) -> some View {
        // Rename, Share and Delete need Manage on the notebook (unified workspaces).
        let manages = session.role(notebook: nb?.id) == .manage
        return MenuCard(palette: p, width: phone ? width - 16 : 230, radius: phone ? 16 : 12, padding: phone ? 8 : 6) {
            MenuItem(palette: p, title: "New section", icon: "folder-plus") { if let nb { shell.newSection(in: nb.id, parent: nil, session) } }
            if manages {
                MenuItem(palette: p, title: "Rename", icon: "pencil") { if let nb { shell.rename(.notebook, nb.id, session) } }
                MenuItem(palette: p, title: "Share…", icon: "user-plus") { if let nb { shell.openSheet(.shareNotebook(nb.id), session, "Sharing") } }
                // Another workspace you can add notebooks to (the web's notesRows.tsx `canMoveWorkspace`).
                if let nb, !moveNotebookTargets(session.workspaces, from: session.workspaceOf(notebook: nb.id)).isEmpty {
                    MenuItem(palette: p, title: L10n.moveNotebookMenu, icon: "folder-input") { shell.openSheet(.moveNotebookWorkspace(nb.id), session, L10n.moveNotebookMenu) }
                }
            }
            if let nb { FollowMenuRow(palette: p, notebookId: nb.id) }
            MenuItem(palette: p, title: "Print…", icon: "printer") { if let nb { shell.askPrint(.notebook, nb.id, session) } }
            if phone { MenuItem(palette: p, title: "Import from OneNote…", icon: "file-up") { shell.importFromOneNote(session) } }
            ColorRow(palette: p, selected: nb?.color) { c in if let nb { if session.preview { shell.notYet("Notebook colours") } else { shell.recolour(.notebook, nb.id, c, session) } } }
            if manages {
                MenuSeparator(palette: p)
                MenuItem(palette: p, title: "Delete notebook", icon: "trash", danger: true) { if let nb { shell.delete(.notebook, nb.id, session) } }
            }
        }
    }

    private func sectionMenu(_ p: Palette, _ id: String) -> some View {
        let section = session.shownTree?.sections.first { $0.id == id }
        return MenuCard(palette: p, width: phone ? width - 16 : 236, radius: phone ? 16 : 12, padding: phone ? 8 : 6) {
            Group {
            MenuItem(palette: p, title: "New page", icon: "file-plus") { shell.newPage(in: id, session) }
            MenuItem(palette: p, title: "New page from template", icon: "layout-template", trailingChevron: true) { shell.openSheet(.newFromTemplate(id), session, "Templates") }
            MenuItem(palette: p, title: L10n.pageMenuImportPdf, icon: "file-up") { PrintoutImport.shared.importAsPage(sectionId: id, session, shell) }
            MenuItem(palette: p, title: "Default template…", icon: "file-cog") { shell.openSheet(.defaultTemplate(id), session, "Templates") }
            // not on a third-level section: nothing nests under it (the web's canNest)
            if let tree = session.shownTree, SectionRules.canAddSubsection(id, tree) {
                MenuItem(palette: p, title: "New subsection", icon: "folder-plus") { shell.newSection(in: section?.notebookId ?? "", parent: section, session) }
            }
            MenuItem(palette: p, title: "Rename", icon: "pencil") { shell.rename(.section, id, session) }
            MenuItem(palette: p, title: "Duplicate", icon: "copy") { shell.duplicate(.section, id, session) }
            MenuItem(palette: p, title: "Move to…", icon: "folder-input") { shell.move(.section, id, session) }
            }
            MenuItem(palette: p, title: "Print…", icon: "printer") { shell.askPrint(.section, id, session) }
            ColorRow(palette: p, selected: section?.color) { c in if session.preview { shell.notYet("Section colours") } else { shell.recolour(.section, id, c, session) } }
            MenuSeparator(palette: p)
            MenuItem(palette: p, title: "Delete section", icon: "trash", danger: true) { shell.delete(.section, id, session) }
        }
    }

    private func pageRowMenu(_ p: Palette, _ id: String) -> some View {
        MenuCard(palette: p, width: phone ? width - 16 : 236, radius: phone ? 16 : 12, padding: phone ? 8 : 6) {
            MenuItem(palette: p, title: shell.isFavourite(id, session) ? "Remove from favourites" : "Add to favourites", icon: shell.isFavourite(id, session) ? "star-off" : "star") { shell.toggleFavourite(id, session) }
            MenuItem(palette: p, title: L10n.taskBulkCopyLink, icon: "link-2") { shell.copyPageLink(id, session) }
            MenuItem(palette: p, title: "Rename", icon: "pencil") { shell.rename(.page, id, session) }
            lockItem(p, id, canEdit: session.preview || session.canEdit(page: id))
            if !isLockedPage(id) {
                MenuItem(palette: p, title: "Duplicate", icon: "copy") { shell.duplicate(.page, id, session) }
            }
            MenuItem(palette: p, title: "Move to…", icon: "folder-input") { shell.move(.page, id, session, selection: shell.selectedPages) }
            if session.preview || session.canEditTree {
                MenuItem(palette: p, title: shell.selectingPages ? "Stop selecting pages" : "Select pages", icon: "list-checks") {
                    shell.togglePageSelectMode(starting: id)
                }
            }
            MenuSeparator(palette: p)
            MenuItem(palette: p, title: "Delete page", icon: "trash", danger: true) { shell.delete(.page, id, session) }
        }
    }

    /// The page's ⋯ menu, item for item the web's `PageMenuItems` (src/pages/PageView.tsx). Move to… and Copy to… open the Move
    /// dialog (a filter and every section) rather than listing the whole tree inside the menu (Devon, 2026-12-11).
    private func pageOptions(_ p: Palette) -> some View {
        let id = openPageId
        let locked = id.map(isLockedPage) ?? false
        let canEdit = session.preview || (id.map { session.canEdit(page: $0) } ?? false)
        let canManage = session.preview || session.canEditTree
        let sectionId = id.flatMap { pid in session.shownTree?.pages.first { $0.id == pid }?.sectionId }
        // Phones: never taller than the room under the ⋯ button (landscape, small screens), then it scrolls inside.
        let room = height - anchorFrame("page-options").maxY - 6 - 16
        return MenuCard(palette: p, width: 300, maxHeight: phone ? max(160, min(492, room)) : nil, scrolls: true) {
            // Phones: the Task menu's items come first, under "Tasks" (docs/design/notes-task-dropdown.md; no shortcuts).
            if phone, id != nil {
                TaskMenuList(palette: p, pageId: id, heading: true)
                MenuSeparator(palette: p)
            }
            Group {
            MenuItem(palette: p, title: "Share…", icon: "user-plus") { if let id { shell.openSheet(.sharePage(id), session, "Sharing") } }
            MenuSeparator(palette: p)
            if let id { lockItem(p, id, canEdit: canEdit) }
            if canManage && !locked {
                MenuItem(palette: p, title: "Duplicate", icon: "copy") { if let id { shell.duplicate(.page, id, session) } }
                MenuItem(palette: p, title: "Save as template…", icon: "layout-template") { if let id { shell.openSheet(.saveTemplate(id), session, "Templates") } }
            }
            MenuItem(palette: p, title: "Version history", icon: "rotate-ccw-clock") { if let id { shell.openSheet(.history(id), session, "Version history") } }
            MenuSeparator(palette: p)
            }
            Group {
            MenuItem(palette: p, title: "Export as Markdown", icon: "file-down") { shell.exportMarkdown(session) }
            MenuItem(palette: p, title: "Export as PDF…", icon: "file-down") { shell.exportPDF(session) }
            MenuItem(palette: p, title: "Print", icon: "printer", hint: "⌘P") { shell.printPage(session) }
            MenuItem(palette: p, title: "Print page colour", checked: printColour) { printColour.toggle() }
            if canEdit {
                MenuItem(palette: p, title: "Import Markdown…", icon: "file-up") { shell.importMarkdown(session) }
                MenuItem(palette: p, title: L10n.pageMenuImportPdf, icon: "file-up") { PrintoutImport.shared.importAsPage(sectionId: sectionId, session, shell) }
            }
            #if os(iOS)
            // iPad and iPhone: find in this page's boxes (the Mac has Edit > Find in Page…, the web the browser's find; Android's
            // page menu has the same item in the same place).
            MenuItem(palette: p, title: L10n.menuFindInPage, icon: "search", hint: phone ? nil : "⌘F") {
                shell.menu = nil
                PageFind.shared.show()
            }
            #endif
            if phone { MenuItem(palette: p, title: "Import from OneNote…", icon: "file-up") { shell.importFromOneNote(session) } }
            #if canImport(UIKit)
            // Native only: the web picks lines with Ctrl-click, which a tablet without a keyboard can't do (iPad, not the look states).
            if !phone && !session.preview {
                MenuItem(palette: p, title: PickMode.on ? "Stop selecting lines" : "Select lines", icon: "list-checks") {
                    shell.menu = nil
                    PickMode.set(!PickMode.on)
                }
            }
            #endif
            if !phone { MenuItem(palette: p, title: FullWidth.shared.on ? "Full width: on" : "Full width: off", icon: "maximize-2") { shell.menu = nil; FullWidth.shared.on.toggle() } }
            }
            if canManage {
                MenuSeparator(palette: p)
                MenuItem(palette: p, title: L10n.pageMenuMoveTo, icon: "folder-input") { if let id { shell.move(.page, id, session) } }
                MenuItem(palette: p, title: L10n.pageMenuCopyTo, icon: "copy") { if let id { shell.copyTo(id, session) } }
                MenuSeparator(palette: p)
                MenuItem(palette: p, title: "Delete page", icon: "trash", danger: true) { if let id { shell.delete(.page, id, session) } }
            }
        }
    }

    /// Locked pages offer neither Duplicate nor Save as template (as on the web).
    private func isLockedPage(_ id: String) -> Bool { session.shownTree?.pages.first { $0.id == id }?.locked == true }

    /// "Lock page" (a private notebook's page, once there is a locked pages password or one is chosen here); on a locked page
    /// "Lock now" and "Remove lock…" (the web's page menu).
    @ViewBuilder private func lockItem(_ p: Palette, _ id: String, canEdit: Bool) -> some View {
        let tree = session.shownTree
        let meta = tree?.pages.first { $0.id == id }
        let section = tree?.sections.first { $0.id == meta?.sectionId }
        let notebook = tree?.notebooks.first { $0.id == section?.notebookId }
        if meta?.locked == true {
            MenuItem(palette: p, title: L10n.pageMenuLockNow, icon: "lock") { shell.menu = nil; session.lockNow() }
            MenuItem(palette: p, title: L10n.pageMenuRemoveLock, icon: "lock-open") { shell.openSheet(.lock(.removeLock(id)), session, "Locked pages") }
        } else if !canEdit {
            EmptyView()
        } else if !session.preview, meta != nil, notebook?.visibility == "private" {
            MenuItem(palette: p, title: "Lock page", icon: "lock") { shell.openSheet(.lock(.lockPage(id)), session, "Locked pages") }
        } else {
            MenuItem(palette: p, title: "Lock page", icon: "lock",
                     note: "Only pages only you can see can be locked. Move it to a private notebook first.", disabled: true) {}
        }
    }

    /// The page open in the main area (the page options menu belongs to it).
    private var openPageId: String? {
        if case let .page(id) = shell.route { return id }
        return nil
    }

    // MARK: Ribbon menus

    private func blockMenu(_ p: Palette) -> some View {
        MenuCard(palette: p, width: 220, radius: 10, padding: 4) {
            blockItem(p, "Normal", .web(14), "⌘⌥0") { focus.run("setParagraph") }
            blockItem(p, "Heading 1", .web(18, 700), "⌘⌥1") { focus.run("setHeading", ["level": 1]) }
            blockItem(p, "Heading 2", .web(16, 650), "⌘⌥2") { focus.run("setHeading", ["level": 2]) }
            blockItem(p, "Heading 3", .web(14.5, 600), "⌘⌥3") { focus.run("setHeading", ["level": 3]) }
            blockItem(p, "Quote", Font(WebType.italic(14) as CTFont), nil, quote: true) { focus.run("toggleQuote") }
            blockItem(p, "Code", Font(WebType.mono(13) as CTFont), "⌘⌥C") { focus.run("toggleCodeBlock") }
        }
    }

    private func blockItem(_ p: Palette, _ title: String, _ font: Font, _ key: String?, quote: Bool = false, _ action: @escaping () -> Void) -> some View {
        Button {
            shell.menu = nil
            action()
        } label: {
            HStack(spacing: 8) {
                Text(title).font(font).foregroundStyle(p.text.color)
                Spacer(minLength: 16)
                if let key { Text(key).font(.web(11.5, 500)).foregroundStyle(p.textMuted.color) }
            }
            .padding(.vertical, 6).padding(.horizontal, 10)
            .overlay(alignment: .leading) {
                if quote { Rectangle().fill(p.borderStrong.color).frame(width: 3) }
            }
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
    }

    private func colorMenu(_ p: Palette, highlight: Bool) -> some View {
        MenuCard(palette: p, width: 120, radius: 10, padding: 4) {
            Text(highlight ? "Highlight" : "Text colour").font(.web(12, 500)).foregroundStyle(p.textMuted.color)
                .padding(.top, 2).padding(.horizontal, 4).padding(.bottom, 6)
            let names: [String?] = [nil] + Palette.colorNames.map { Optional($0) }
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(32), spacing: 4), count: 3), spacing: 4) {
                ForEach(0..<names.count, id: \.self) { i in
                    let name = names[i]
                    Button {
                        shell.menu = nil
                        if highlight {
                            if let name { focus.run("setHighlight", ["color": name]) } else { focus.run("unsetHighlight") }
                        } else {
                            if let name { focus.run("setColor", ["color": name]) } else { focus.run("unsetColor") }
                        }
                    } label: {
                        ZStack {
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .fill(highlight && name != nil ? p.highlight(name).color : p.bgElevated.color)
                            RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(p.border.color, lineWidth: 1)
                            if highlight && name == nil {
                                Rectangle().fill(p.textMuted.color).frame(width: 18, height: 2).rotationEffect(.degrees(-45))
                            } else if !highlight {
                                Text("A").font(.web(15, 600)).foregroundStyle((name.flatMap { p.textColor($0) } ?? p.text).color)
                            }
                        }
                        .frame(width: 32, height: 32)
                    }
                    .buttonStyle(.plain)
                }
            }
            .frame(width: 104)
        }
    }

    /// The Notes ribbon's Import menu (the web's NotesRibbon: From OneNote… opens the workspace settings, where the
    /// OneNote importer lives; native: in the browser, as the Microsoft sign-in ends there).
    private func notesImportMenu(_ p: Palette) -> some View {
        MenuCard(palette: p, width: 200) {
            MenuItem(palette: p, title: "From OneNote…") { shell.importFromOneNote(session) }
            MenuItem(palette: p, title: "Markdown files…") {
                shell.importMarkdownToNewPage(in: notesRibbonSection(session.shownTree, shell), session)
            }
        }
    }

    private func pageColorMenu(_ p: Palette) -> some View {
        let names = ["none", "yellow", "green", "blue", "purple", "pink", "grey"]
        let page = theme.page
        let current = shell.pageSettings?.color
        return MenuCard(palette: p, width: 156, radius: 10, padding: 4) {
            Text("Page colour").font(.web(12, 500)).foregroundStyle(p.textMuted.color)
                .padding(.top, 2).padding(.horizontal, 4).padding(.bottom, 6)
            LazyVGrid(columns: Array(repeating: GridItem(.fixed(32), spacing: 4), count: 4), spacing: 4) {
                ForEach(names, id: \.self) { name in
                    Button { shell.setPageSettings(color: name, what: "Changing the page colour", session) } label: {
                        ZStack {
                            RoundedRectangle(cornerRadius: 7, style: .continuous).fill(page.tinted(name).bg.color)
                            if name == "none" {
                                Rectangle().fill(p.textMuted.color).frame(width: 2, height: 40).rotationEffect(.degrees(45))
                            }
                            RoundedRectangle(cornerRadius: 7, style: .continuous)
                                .stroke(name == current ? Color.clear : p.borderStrong.color, lineWidth: 1)
                        }
                        .frame(width: 32, height: 32)
                        .clipShape(RoundedRectangle(cornerRadius: 7, style: .continuous))
                        .overlay {
                            // The chosen colour: a 2 pt accent ring (the web's aria-pressed swatch).
                            if name == current { RoundedRectangle(cornerRadius: 7, style: .continuous).stroke(p.accent.color, lineWidth: 2).padding(-1) }
                        }
                    }
                    .buttonStyle(.plain)
                }
            }
            .frame(width: 140)
        }
    }

    private func ruleMenu(_ p: Palette) -> some View {
        MenuCard(palette: p, width: 160, radius: 10, padding: 4) {
            let items: [(String, String?)] = [("None", nil), ("Lines", "rows-3"), ("Grid", "grid-3x3")]
            let current = shell.pageSettings?.rules
            let ink = { (i: Int) -> Color in current == items[i].0.lowercased() ? p.accent.color : p.text.color }
            ForEach(0..<items.count, id: \.self) { i in
                Button { shell.setPageSettings(rules: items[i].0.lowercased(), what: "Changing rule lines", session) } label: {
                    HStack(spacing: 8) {
                        if let icon = items[i].1 { Icon(icon, 16, ink(i)) } else { Color.clear.frame(width: 16, height: 16) }
                        Text(items[i].0).font(.web(14)).foregroundStyle(ink(i))
                        Spacer(minLength: 0)
                    }
                    .padding(.vertical, 6).padding(.horizontal, 10)
                    .background(current == items[i].0.lowercased() ? p.accentSoft.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                }
                .buttonStyle(PressStyle(radius: 6, pressed: p.bgHover.color))
            }
        }
    }
}

/// Makes a notebook row in the dropdown draggable onto another workspace group (only where you Manage it).
private struct NotebookDragSource: ViewModifier {
    let id: String
    let enabled: Bool
    @Binding var dragged: String?
    func body(content: Content) -> some View {
        if enabled {
            content.onDrag {
                dragged = id
                return NSItemProvider(object: notebookDragPayload(id) as NSString)
            }
        } else {
            content
        }
    }
}

/// The notebook row a dragged notebook is over, and which half of it.
private struct NotebookDropMark: Equatable {
    let id: String
    let after: Bool
}

/// Makes a notebook row in the dropdown a place to drop another notebook of its workspace: a line above or below it shows
/// where the notebook would go (top half: before, bottom half: after).
private struct NotebookDropRow: ViewModifier {
    let id: String
    let enabled: Bool
    /// A notebook of this row's workspace (not this one) is being dragged: only then is the row a place to drop.
    let active: Bool
    let accent: Color
    @Binding var mark: NotebookDropMark?
    let perform: (String, Bool) -> Void
    @State private var height: CGFloat = 0

    func body(content: Content) -> some View {
        if enabled {
            content
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 }
                .onDrop(of: [.utf8PlainText, .plainText], delegate: NotebookDropDelegate(id: id, active: active, height: height, mark: $mark, perform: perform))
                .overlay(alignment: mark?.after == true ? .bottom : .top) {
                    if mark?.id == id { Rectangle().fill(accent).frame(height: 2).allowsHitTesting(false) }
                }
            #if os(macOS)
                // SwiftUI can leave the line set (a cancelled drag without `dropExited`); nothing is being dragged once the
                // mouse button is up (as `TreeDnD`).
                .task(id: mark?.id == id) {
                    guard mark?.id == id else { return }
                    repeat { try? await _Concurrency.Task.sleep(for: .milliseconds(150)) } while !_Concurrency.Task.isCancelled && NSEvent.pressedMouseButtons != 0
                    if !_Concurrency.Task.isCancelled, mark?.id == id { mark = nil }
                }
            #endif
        } else {
            content
        }
    }
}

private struct NotebookDropDelegate: DropDelegate {
    let id: String
    let active: Bool
    let height: CGFloat
    @Binding var mark: NotebookDropMark?
    let perform: (String, Bool) -> Void

    private func place(_ info: DropInfo) -> NotebookDropMark {
        NotebookDropMark(id: id, after: NotebookReorder.after(Double(info.location.y), height: Double(height)))
    }

    func validateDrop(info: DropInfo) -> Bool { active && info.hasItemsConforming(to: [.utf8PlainText, .plainText]) }
    func dropEntered(info: DropInfo) { mark = place(info) }
    func dropUpdated(info: DropInfo) -> DropProposal? {
        mark = place(info)
        return DropProposal(operation: .move)
    }
    func dropExited(info: DropInfo) { if mark?.id == id { mark = nil } }

    func performDrop(info: DropInfo) -> Bool {
        let after = place(info).after
        mark = nil
        guard let provider = info.itemProviders(for: [.utf8PlainText, .plainText]).first else { return false }
        _ = provider.loadObject(ofClass: NSString.self) { obj, _ in
            guard let s = (obj as? NSString).map({ String($0) }) else { return }
            DispatchQueue.main.async { perform(s, after) }
        }
        return true
    }
}
