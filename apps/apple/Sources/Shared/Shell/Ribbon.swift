import NotiveloCore
import Observation
import SwiftUI

/// The box being edited, for the ribbon (the web's "active editor").
@Observable
final class EditorFocus {
    static let shared = EditorFocus()
    @ObservationIgnored private(set) weak var box: EditorTarget?
    private(set) var active = false
    /// The ribbon's Undo and Redo, Cmd-Z, shake, the three-finger swipes: the page's one undo (`PageHistory`, core's
    /// `LivePage.undo()`), whatever the newest change was and whichever box has the keyboard.
    /// Except while a task title is edited: titles live in the task store, not in the page, so their typing is the title
    /// field's own history (`TitleUndo`), taken first while it has something (then the page's, as before).
    var canUndo: Bool {
        _ = titleUndoRevision
        return titleUndo?.canUndoTitle == true || PageHistory.shared.canUndo
    }
    var canRedo: Bool {
        _ = titleUndoRevision
        return titleUndo?.canRedoTitle == true || PageHistory.shared.canRedo
    }
    /// The task title field being edited (each platform's box view sets and clears it).
    @ObservationIgnored weak var titleUndo: TitleUndo? {
        didSet { titleUndoRevision &+= 1 }
    }
    /// Moves when the title's history changes, so the ribbon's Undo and Redo buttons redraw.
    private(set) var titleUndoRevision = 0
    func titleUndoChanged() { titleUndoRevision &+= 1 }
    /// The link editor of the canvas showing the focused box.
    @ObservationIgnored var onLink: (() -> Void)?

    /// The table the caret is in (the ribbon's Table group, the table menu); nil outside a table.
    private(set) var table: TableState?
    /// The phone's and the floating toolbar's Table button: the shell opens the table menu.
    @ObservationIgnored var onTableMenu: (() -> Void)?
    /// The language of the code block the caret is in ("" = auto-detect); nil outside code blocks (the ribbon's and the toolbar's language button).
    private(set) var codeLanguage: String?
    /// The phone's and the floating toolbar's language button: the shell opens the language menu.
    @ObservationIgnored var onCodeMenu: (() -> Void)?
    /// The phone's floating toolbar's Task menu button: the shell opens the Task menu (TaskMenu.swift).
    @ObservationIgnored var onTaskMenu: (() -> Void)?
    /// The choices of the language menu (read from the focused box when the menu opens).
    var codeLanguages: [CodeLanguage] { box?.codeLanguages() ?? [] }

    /// The open page can take a new box (the person may edit it): the ribbon's Image and File attachment and the Mac's Insert
    /// menu work with no box being edited, putting what was picked in a new box under the others (the canvas sets both).
    private(set) var canAddBox = false
    /// Make a new box on the open page, opened in the editor, and give it to `then` (the canvas sets it).
    @ObservationIgnored private(set) var addBox: ((@escaping (EditorTarget) -> Void) -> Void)?
    @ObservationIgnored private weak var addBoxOwner: AnyObject?

    /// The page canvas showing (`owner`) says whether it can take a new box now, and how.
    func offerAddBox(_ owner: AnyObject, can: Bool, _ add: @escaping (@escaping (EditorTarget) -> Void) -> Void) {
        addBoxOwner = owner
        addBox = add
        if canAddBox != can { canAddBox = can }
    }

    /// The canvas went away: nothing to add a box to (unless another canvas has offered since).
    func withdrawAddBox(_ owner: AnyObject) {
        guard addBoxOwner === owner || addBoxOwner == nil else { return }
        addBox = nil
        canAddBox = false
    }

    func set(_ box: EditorTarget?) {
        self.box = box
        active = box != nil
        refreshTable()
    }

    /// The marks, block type and list at the focused box's selection (the ribbon's pressed buttons, block type and colour
    /// bars, as the web's `ribbonState`); nil with no box.
    private(set) var formatting: ViewActive?

    /// Read the caret's table, code language and formatting again (after each caret or content change in the focused box).
    func refreshTable() {
        let now = box?.tableState()
        if now != table { table = now }
        let lang = box?.codeLanguage()
        if lang != codeLanguage { codeLanguage = lang }
        let f = box?.activeState()
        if f != formatting { formatting = f }
    }

    /// An engine command for the focused box (`EditorSession.command`, EDITOR.md 4).
    func run(_ name: String, _ args: [String: Any] = [:]) {
        guard let box else { return }
        let json = (try? JSONSerialization.data(withJSONObject: args)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        box.command(name, json)
        // A stored mark (Bold with nothing selected) changes no text and moves no caret: read the state here too.
        refreshTable()
    }

    /// The marks of one kind at the selection.
    func has(_ kind: ViewMarkKind) -> Bool { formatting?.marks.contains { $0.kind == kind } ?? false }
    /// The value (colour name) of the first mark of a kind at the selection.
    func value(_ kind: ViewMarkKind) -> String? { formatting?.marks.first { $0.kind == kind }?.value }

    /// The block type picker's word (the web's BLOCKS: Normal, Heading 1–3, Quote, Code).
    var blockLabel: String {
        guard let f = formatting else { return "Normal" }
        if f.inCode { return "Code" }
        if f.block == "heading", (1...3).contains(f.headingLevel) { return "Heading \(f.headingLevel)" }
        if f.inQuote { return "Quote" }
        return "Normal"
    }

    func openLinkEditor() { onLink?() }

    func undo() {
        if let t = titleUndo, t.canUndoTitle {
            t.undo()
            return
        }
        PageHistory.shared.undo()
    }

    func redo() {
        if let t = titleUndo, t.canRedoTitle {
            t.redo()
            return
        }
        PageHistory.shared.redo()
    }
}

/// A task title field's own undo history (the Mac's `TitleTextField`, iOS's `TaskTitleField`). The page's undo can't bring
/// back text deleted from a title (titles are in the task store), so the field keeps its typing here; `EditorFocus` takes it
/// first while the title is edited. `onChange` sends the restored title to the task store, as typing does.
final class TitleUndo: UndoManager {
    /// The title field has the keyboard (only then does Undo go to its history).
    var isEditing: () -> Bool = { false }
    var onChange: (() -> Void)?
    private var observers: [NSObjectProtocol] = []

    var canUndoTitle: Bool { isEditing() && canUndo }
    var canRedoTitle: Bool { isEditing() && canRedo }

    override init() {
        super.init()
        let names: [Notification.Name] = [.NSUndoManagerDidCloseUndoGroup, .NSUndoManagerDidUndoChange, .NSUndoManagerDidRedoChange]
        observers = names.map { name in
            NotificationCenter.default.addObserver(forName: name, object: self, queue: .main) { _ in
                EditorFocus.shared.titleUndoChanged()
            }
        }
    }

    deinit { for o in observers { NotificationCenter.default.removeObserver(o) } }

    override func undo() {
        super.undo()
        onChange?()
    }

    override func redo() {
        super.redo()
        onChange?()
    }
}

/// Room for the Mac window's traffic lights at the ribbon's left (the window has no title bar of its own). It is
/// measured from the window's real buttons (`WindowChrome`) and is 0 in full screen, where the lights are gone.
@Observable
final class WindowInsets {
    static let shared = WindowInsets()
    #if os(macOS)
    /// Until the window reports its buttons: past the zoom button on macOS 15 and on the larger lights of macOS 26.
    var leading: CGFloat = 92
    #else
    var leading: CGFloat = 0
    #endif
}

/// Ribbon sizes (src/styles/toolbar.css). From 1280 wide the ribbon has its group names under the groups and words on its
/// key buttons; narrower, those go; a contextual group (Table, code language) tightens every button by window width
/// (`.has-context`: ≤ 1439 buttons 32 wide, ≤ 1279 28, ≤ 1023 21); ≤ 1023 the smallest buttons. The window's own tier comes
/// first; when the groups still don't fit (the Mac's ribbon has Draw and Full width too, and the traffic lights take
/// room), `Ribbon` steps down `ladder` until they do, so nothing is cut off.
struct RibbonMetrics {
    /// Button size, loosest first: 36 wide (8 padding), 32 (5), 28 (3), the small window's 25 (3, 30 high, 16 pt icons),
    /// and 21 (1).
    let size: Int
    /// Group names under the groups (the web's `.rb-label`), and the taller ribbon that holds them.
    let labels: Bool
    /// Words on the key buttons of the ordinary groups (the web's `.rb-btn-label`): with the names, and no contextual
    /// group showing.
    let text: Bool
    /// Words on the contextual group's buttons and on the filter menus (Due, Assign, …): very wide windows only (> 1599).
    let wideText: Bool
    /// A contextual group is showing.
    let context: Bool

    /// The web's tier for a window `width` wide.
    init(width: CGFloat, context: Bool = false) {
        let labels = width >= 1280
        let size: Int
        if context {
            size = width <= 1023 ? 4 : width <= 1279 ? 2 : width <= 1439 ? 1 : 0
        } else {
            size = width <= 1023 ? 3 : 0
        }
        self.init(size: size, labels: labels, text: labels && !context, wideText: labels && width > 1599, context: context)
    }

    private init(size: Int, labels: Bool, text: Bool, wideText: Bool, context: Bool) {
        self.size = size
        self.labels = labels
        self.text = text
        self.wideText = wideText
        self.context = context
    }

    /// The window's tier, then tighter ones (words, then names, then button sizes), always `ladderCount` long.
    static func ladder(width: CGFloat, context: Bool) -> [RibbonMetrics] {
        var m = RibbonMetrics(width: width, context: context)
        var out = [m]
        while true {
            if m.wideText {
                m = RibbonMetrics(size: m.size, labels: m.labels, text: m.text, wideText: false, context: context)
            } else if m.text {
                m = RibbonMetrics(size: m.size, labels: m.labels, text: false, wideText: false, context: context)
            } else if m.labels && m.size < 2 {
                // The names stay while the buttons tighten (the Mac's page ribbon has Draw and Full width too, and the
                // traffic lights take room: at 1280 the 36 pt buttons don't fit with the names, 32 pt ones do).
                m = RibbonMetrics(size: m.size + 1, labels: true, text: false, wideText: false, context: context)
            } else if m.labels {
                m = RibbonMetrics(size: m.size, labels: false, text: false, wideText: false, context: context)
            } else if m.size < 4 {
                m = RibbonMetrics(size: m.size + 1, labels: false, text: false, wideText: false, context: context)
            } else {
                break
            }
            out.append(m)
        }
        while out.count < ladderCount { out.append(out[out.count - 1]) }
        return Array(out.prefix(ladderCount))
    }

    /// Enough for the widest start (names and both kinds of words at size 0): 2 word steps, 2 named sizes, the names, 2 sizes.
    static let ladderCount = 8

    var small: Bool { size >= 3 }
    /// Tighter than the window's normal buttons (a contextual group, or a ribbon that didn't fit).
    var tight: Bool { size == 1 || size == 2 || size == 4 }
    /// The code language's name next to its icon (the contextual group's words).
    var words: Bool { wideText }
    var height: CGFloat { small ? 30 : 36 }
    var minWidth: CGFloat { [36, 32, 28, 25, 21][size] }
    var pad: CGFloat { [8, 5, 3, 3, 1][size] }
    var icon: CGFloat { small ? 16 : 18 }
    var block: CGFloat { size == 4 ? 64 : small ? 84 : 124 }
    var gap: CGFloat { small ? 0 : 2 }
    var sepMargin: CGFloat { labels ? 6 : small ? 2 : 4 }
    var padLeft: CGFloat { small ? 6 : 12 }
    var padRight: CGFloat { small ? 4 : 10 }
    /// The buttons' row inside a named group (the web's `.rb-items`, 70 px ribbon less padding, name and border).
    var itemsHeight: CGFloat { 44 }
}

/// One ribbon button (`.bm-btn.rb-btn`): icon, optional caret, optional colour bar, optional words; pressed =
/// accent on accent-soft; disabled = 0.4.
struct RibbonButton: View {
    let icon: String
    let m: RibbonMetrics
    /// The hover help (the web's `title`: the command's name, and its shortcut where it has one): a tooltip on the Mac and on
    /// the iPad's pointer.
    var help: String?
    var enabled = true
    var pressed = false
    var caret = false
    var bar: Color?
    var anchor: String?
    /// The words next to the icon on a wide ribbon (the web's `text`), e.g. "Task", "Print".
    var text: String?
    /// The words show only on very wide windows (the contextual group, the filter menus: `.rb-compact`).
    var wide = false
    /// The accessibility identifier (UI tests, docs/testing/bdd.md section 7); never shown.
    var id: String?
    let action: () -> Void
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        // As the web: a disabled button never shows as pressed.
        let on = pressed && enabled
        let color = on ? p.accent.color : p.text2.color
        let words = text.flatMap { (wide ? m.wideText : m.text) ? $0 : nil }
        let button = Button(action: action) {
            HStack(spacing: words == nil ? 4 : 6) {
                ZStack(alignment: .bottom) {
                    Icon(icon, m.icon, color)
                    if let bar {
                        RoundedRectangle(cornerRadius: 2).fill(bar).frame(width: m.icon - 2, height: 3).offset(y: 3)
                    }
                }
                if let words {
                    Text(words).font(.web(13, 500)).foregroundStyle(color).lineLimit(1).fixedSize()
                }
                if caret { Icon("chevron-down", 12, color).opacity(0.7).padding(.leading, words == nil ? -2 : -4) }
            }
            .padding(.horizontal, m.pad)
            .frame(minWidth: m.minWidth)
            .frame(height: m.height)
            .background(on ? p.accentSoft.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.4)
        .help(help ?? "")
        .accessibilityAddTraits(on ? .isSelected : [])
        .optionalIdentifier(id)
        if let anchor {
            button.anchor(anchor, shell)
        } else {
            button
        }
    }
}

/// A shortcut for a ribbon button's hover help, " (key)", where this platform has one: the Mac's main menu and the iPad's
/// hardware-keyboard commands differ for a few commands; nil means none here.
func ribbonKey(mac: String? = nil, pad: String? = nil) -> String {
    #if os(macOS)
    let key = mac
    #else
    let key = pad
    #endif
    return key.map { " (\($0))" } ?? ""
}

/// "New task" with its keys (the web's "New task (Q)"; ⇧⌘T too on the Mac).
var newTaskHelp: String {
    #if os(macOS)
    return "New task (Q or ⇧⌘T)"
    #else
    return "New task (Q)"
    #endif
}

struct RibbonSeparator: View {
    let m: RibbonMetrics
    let theme = Theme.shared

    var body: some View {
        // Named groups: a separator the groups' full height (`.rb-sep`, align-self: stretch, 2 / 4 px off top and bottom).
        Rectangle().fill(theme.chrome.border.color).frame(width: 1, height: m.labels ? 54 : 22).padding(.horizontal, m.sepMargin)
    }
}

/// A ribbon group (the web's `Group`): its buttons, and on a wide ribbon its name underneath, small and muted (accent for a
/// contextual group). On narrower ribbons the buttons only.
struct RibbonGroup<Content: View>: View {
    let label: String
    let m: RibbonMetrics
    var context = false
    @ViewBuilder let content: () -> Content
    let theme = Theme.shared

    var body: some View {
        if m.labels {
            let p = theme.chrome
            VStack(spacing: 2) {
                HStack(spacing: m.gap) { content() }
                    .frame(height: m.itemsHeight)
                Text(label)
                    .font(.web(10.5, context ? 600 : 400))
                    .foregroundStyle((context ? p.accent : p.textMuted).color)
                    .lineLimit(1).fixedSize()
                    .frame(height: 14)
                    .accessibilityHidden(true)
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(label)
        } else {
            HStack(spacing: m.gap) { content() }
                .accessibilityElement(children: .contain)
                .accessibilityLabel(label)
        }
    }
}

/// The ribbon for the current route (LOOK.md 4.1): the note ribbon on pages, the Tasks ribbon on
/// task views, the Notes ribbon on the overview. It never runs off its row: the widest tier that fits is drawn
/// (`RibbonMetrics.ladder`), and only when even the tightest doesn't fit do the groups scroll.
struct Ribbon: View {
    let width: CGFloat
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    /// A table or code block is under the caret on a page: the ribbon shows the contextual group and tightens.
    private var hasTableContext: Bool {
        guard case .page = shell.route, !InkTool.shared.barOpen else { return false }
        return EditorFocus.shared.active && (EditorFocus.shared.table != nil || EditorFocus.shared.codeLanguage != nil)
    }

    var body: some View {
        let p = theme.chrome
        let l = RibbonMetrics.ladder(width: width, context: hasTableContext)
        // The first that fits its width is drawn (the others are only measured).
        ViewThatFits(in: .horizontal) {
            row(l[0])
            row(l[1])
            row(l[2])
            row(l[3])
            row(l[4])
            row(l[5])
            row(l[6])
            row(l[7])
            row(l[7], scrolls: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .windowDragBackground()
        .background(p.bgSidebar.color)
        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
        .padding(.bottom, 1)
    }

    private func row(_ m: RibbonMetrics, scrolls: Bool = false) -> some View {
        HStack(spacing: m.gap) {
            HistoryButtons()
            if scrolls {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: m.gap) { groups(m) }
                }
                .defaultScrollAnchor(.leading)
                .scrollBounceBehavior(.basedOnSize)
            } else {
                HStack(spacing: m.gap) { groups(m) }
                Spacer(minLength: 0)
            }
            trailing(m)
        }
        .padding(.leading, m.padLeft + WindowInsets.shared.leading)
        .padding(.trailing, m.padRight)
        .padding(.top, m.labels ? 6 : 5)
        .padding(.bottom, m.labels ? 3 : 5)
    }

    @ViewBuilder
    private func groups(_ m: RibbonMetrics) -> some View {
        switch shell.route {
        // Drawing mode: the pen tools replace the text tools in this row.
        case .page: if InkTool.shared.barOpen { InkBar(m: m) } else { NoteRibbon(m: m) }
        case let .tasks(list): TasksRibbon(m: m, list: list)
        case .notes, .section, .trashedPage: NotesRibbon(m: m)
        case .settings: SettingsRibbon(m: m)
        }
    }

    /// Draw (or Done), History and the collapse chevron, at the right (the web's spacer, History, `.rb-collapse`).
    @ViewBuilder
    private func trailing(_ m: RibbonMetrics) -> some View {
        let p = theme.chrome
        if case .page = shell.route {
            RibbonGroup(label: InkTool.shared.barOpen ? "" : "Draw", m: m) {
                if InkTool.shared.barOpen { DrawDoneButton(m: m) } else { DrawToggle(m: m) }
            }
            RibbonGroup(label: "History", m: m) { HistoryGroup(m: m) }
        }
        Button { shell.ribbonCollapsed = true } label: {
            Icon("chevron-up", 16, p.text2.color).padding(.horizontal, 5).frame(minWidth: 28).frame(height: 28)
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
        .help(L10n.ribbonCollapse + ribbonKey(mac: "⌥⌘R or ⌃F1"))
        .padding(.leading, 4)
        // On a named ribbon it sits at the bottom, level with the group names (`align-self: flex-end`).
        .frame(height: m.labels ? m.itemsHeight + 16 : nil, alignment: .bottom)
    }
}

/// The collapsed ribbon: a 30 pt strip with the group names and "Show ribbon".
struct CollapsedRibbon: View {
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let names: String = {
            switch shell.route {
            case .page: return InkTool.shared.barOpen ? "Draw · Colour · Width · History" : "Text · Lists · Insert · Page · View · History"
            case .tasks: return shell.tv.presentation == .calendar ? "New · Show · Navigate · Filter · Views" : "New · Show · Organise · Filter · Views · Print"
            case .settings: return ""
            default: return "New · Import"
            }
        }()
        HStack {
            HistoryButtons(height: 26)
            Text(names).font(.web(11.5)).foregroundStyle(p.textMuted.color).lineLimit(1)
            Spacer(minLength: 8)
            Button { shell.ribbonCollapsed = false } label: {
                HStack(spacing: 4) {
                    Text("Show ribbon").font(.web(12.5, 500))
                    Icon("chevron-down", 14, p.text2.color)
                }
                .foregroundStyle(p.text2.color)
                .padding(.horizontal, 8).frame(height: 26)
            }
            .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
            .help(L10n.ribbonShow + ribbonKey(mac: "⌥⌘R or ⌃F1"))
        }
        .padding(.leading, 8 + WindowInsets.shared.leading).padding(.trailing, 10)
        .frame(height: 30)
        .frame(maxWidth: .infinity)
        .windowDragBackground { shell.ribbonCollapsed = false }
        .background(p.bgSidebar.color)
        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
        .padding(.bottom, 1)
        #if os(iOS)
        .contentShape(Rectangle())
        .onTapGesture { shell.ribbonCollapsed = false }
        #endif
    }
}

/// Text · Lists · Insert · Page · View (the note ribbon). Editing controls are enabled while a
/// box is being edited; the ones the engine has commands for run them, the rest say "not yet". They show the
/// formatting at the selection (`EditorFocus.formatting`, the web's `ribbonState`): the block type's name, pressed marks and
/// lists, and the colour bars.
struct NoteRibbon: View {
    let m: RibbonMetrics
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    let focus = EditorFocus.shared
    let theme = Theme.shared

    /// The text colour at the selection, for the bar under the Text colour icon (none: no bar, as the web's `opacity: 0`).
    private var textBar: Color? {
        guard focus.active, let name = focus.value(.textColor) else { return nil }
        return theme.chrome.textColor(name)?.color
    }

    /// The highlight at the selection, for the bar under the Highlight icon.
    private var highlightBar: Color? {
        guard focus.active, focus.has(.highlight) else { return nil }
        return theme.chrome.highlight(focus.value(.highlight)).color
    }

    /// The page's colour, for the bar under the bucket (clear with no colour).
    private var pageBar: Color {
        guard let name = shell.pageSettings?.color, name != "none", !name.isEmpty else { return .clear }
        return theme.page.tinted(name).bg.color
    }

    var body: some View {
        let p = theme.chrome
        let on = focus.active
        let list = on ? focus.formatting?.list : nil
        Group {
        RibbonGroup(label: "Text", m: m) {
            Button { shell.menu = .blockType } label: {
                HStack(spacing: 4) {
                    Text(on ? focus.blockLabel : "Normal").font(.web(13, 500)).foregroundStyle(p.text.color).lineLimit(1)
                    Spacer(minLength: 0)
                    Icon("chevron-down", 14, p.text.color)
                }
                .padding(.leading, m.small ? 6 : 10).padding(.trailing, m.small ? 4 : 6)
                .frame(width: m.block, height: m.height)
                .background(p.bg.color, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).stroke(p.border.color, lineWidth: 1))
            }
            .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
            .disabled(!on).opacity(on ? 1 : 0.4)
            .help(L10n.ribbonBlockType)
            .accessibilityValue(on ? focus.blockLabel : "Normal")
            .anchor("rb-block", shell)
            RibbonButton(icon: "letter-b", m: m, help: "Bold (⌘B)", enabled: on, pressed: focus.has(.bold)) { focus.run("toggleMark", ["mark": "bold"]) }
            RibbonButton(icon: "italic", m: m, help: "Italic (⌘I)", enabled: on, pressed: focus.has(.italic)) { focus.run("toggleMark", ["mark": "italic"]) }
            RibbonButton(icon: "underline", m: m, help: "Underline (⌘U)", enabled: on, pressed: focus.has(.underline)) { focus.run("toggleMark", ["mark": "underline"]) }
            RibbonButton(icon: "strikethrough", m: m, help: "Strikethrough (⇧⌘S)", enabled: on, pressed: focus.has(.strike)) { focus.run("toggleMark", ["mark": "strike"]) }
            RibbonButton(icon: "baseline", m: m, help: "Text colour", enabled: on, bar: textBar, anchor: "rb-text-colour") { shell.menu = .textColor }
            RibbonButton(icon: "highlighter", m: m, help: "Highlight" + ribbonKey(mac: "⇧⌘H", pad: "⇧⌘H"), enabled: on, bar: highlightBar,
                         anchor: "rb-highlight") { shell.menu = .highlight }
            RibbonButton(icon: "remove-formatting", m: m, help: "Clear formatting", enabled: on) { focus.run("clearFormatting") }
        }
        RibbonSeparator(m: m)
        RibbonGroup(label: "Lists", m: m) {
            RibbonButton(icon: "list", m: m, help: "Bulleted list (⌘.)", enabled: on, pressed: list == "bulletList", id: "ribbon-bulleted-list") { focus.run("toggleBulletList") }
            RibbonButton(icon: "list-ordered", m: m, help: "Numbered list (⇧⌘7)", enabled: on, pressed: list == "orderedList", id: "ribbon-numbered-list") { focus.run("toggleOrderedList") }
            RibbonButton(icon: "list-indent-decrease", m: m, help: "Decrease indent" + ribbonKey(mac: "⇧Tab or ⌘[", pad: "⇧Tab"), enabled: on) { focus.run("outdent") }
            RibbonButton(icon: "list-indent-increase", m: m, help: "Increase indent" + ribbonKey(mac: "Tab or ⌘]", pad: "Tab"), enabled: on) { focus.run("indent") }
            HStack(spacing: 0) {
                Button { focus.run("convertToTask") } label: {
                    HStack(spacing: 6) {
                        Icon("circle-check", m.icon, p.text2.color)
                        if m.text { Text("Task").font(.web(13, 500)).foregroundStyle(p.text2.color).lineLimit(1).fixedSize() }
                    }
                    .padding(.leading, m.pad).padding(.trailing, 4).frame(height: m.height)
                }
                .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                .disabled(!on).opacity(on ? 1 : 0.4)
                .help(L10n.ribbonTaskHelp + " (⌘1 or ⌘↩)")
                .accessibilityIdentifier("ribbon-task")
                // The Task menu (TaskMenu.swift): some of its items work without a box being edited (Select tasks, Show
                // completed tasks, Open in Tasks), so the arrow stays on.
                Button { shell.menu = .taskSplit } label: {
                    Icon("chevron-down", 14, p.text2.color).padding(.horizontal, 2).frame(minWidth: 18).frame(height: m.height)
                }
                .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                .accessibilityLabel("Task menu")
                .accessibilityIdentifier("ribbon-task-menu")
                .help("Task menu")
                .anchor("rb-task", shell)
            }
        }
        RibbonSeparator(m: m)
        }
        Group {
        RibbonGroup(label: "Insert", m: m) {
            if focus.table == nil {
                RibbonButton(icon: "table", m: m, help: "Table", enabled: on, text: "Table", id: "ribbon-table") { focus.run("insertTable", ["rows": 3, "cols": 3, "header": true]) }
            }
            // With no box being edited these still work: what was picked goes in a new box (`EditorFocus.addBox`).
            RibbonButton(icon: "image-plus", m: m, help: "Image", enabled: on || focus.canAddBox, id: "ribbon-picture") { MediaHub.shared.pick(.image, into: focus.box) }
            RibbonButton(icon: "paperclip", m: m, help: "File attachment", enabled: on || focus.canAddBox) { MediaHub.shared.pick(.file, into: focus.box) }
            RibbonButton(icon: "link-2", m: m, help: "Link (⌘K)", enabled: on, pressed: focus.has(.link)) { focus.openLinkEditor() }
            RibbonButton(icon: "file-symlink", m: m, help: "Link to page", enabled: on) { focus.box?.startPageLink() }
            RibbonButton(icon: "minus", m: m, help: "Divider", enabled: on) { focus.box?.insertDivider() }
        }
        if on, let table = focus.table { TableRibbonGroup(m: m, state: table) }
        if on, let lang = focus.codeLanguage { CodeLanguageButton(m: m, language: lang) }
        RibbonSeparator(m: m)
        RibbonGroup(label: "Page", m: m) {
            RibbonButton(icon: "paint-bucket", m: m, help: "Page colour", bar: pageBar, anchor: "rb-page-colour", text: "Page colour") { shell.menu = .pageColor }
            RibbonButton(icon: "rows-3", m: m, help: "Rule lines", anchor: "rb-rule-lines", text: "Rule lines") { shell.menu = .ruleLines }
            RibbonButton(icon: "printer", m: m, help: "Print" + ribbonKey(mac: "⌘P", pad: "⌘P"), text: "Print") { shell.printPage(session) }
        }
        RibbonSeparator(m: m)
        RibbonGroup(label: "View", m: m) {
            RibbonButton(icon: "list-tree", m: m, help: "Outline", pressed: !shell.outlineHidden) { shell.outlineHidden.toggle() }
            RibbonButton(icon: "maximize-2", m: m, help: "Full width", pressed: FullWidth.shared.on) { FullWidth.shared.on.toggle() }
        }
        }
    }
}

struct HistoryGroup: View {
    let m: RibbonMetrics
    let focus = EditorFocus.shared

    var body: some View {
        RibbonButton(icon: "undo-2", m: m, help: "Undo (⌘Z)", enabled: focus.canUndo) { focus.undo() }
        RibbonButton(icon: "redo-2", m: m, help: "Redo (⇧⌘Z)", enabled: focus.canRedo) { focus.redo() }
    }
}

/// The Tasks ribbon (SectionRibbons.tsx, tasks-page.md §2): New · Clipboard · Task · Place · View · Filter · Views. The task
/// actions apply to the selection, or to the focused row when nothing is selected; viewers get no edit groups.
struct TasksRibbon: View {
    let m: RibbonMetrics
    let list: Shell.TaskList
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    private var targets: [CoreTask] {
        let ids = Set(shell.taskTargets)
        return session.shownTasks.filter { ids.contains($0.id) }
    }

    private func open(_ menu: Shell.Menu) {
        shell.taskMenuAnchor = nil
        shell.menu = menu
    }

    var body: some View {
        let canEdit = session.preview || session.canEditTree
        let model = NoteTasks.shared.supported
        RibbonGroup(label: "New", m: m) {
            RibbonButton(icon: "plus", m: m, help: newTaskHelp, text: "New task") { shell.openQuickAdd(session) }
            // "Select tasks" (toggles to "Done selecting"): a select box on every row and the bulk bar, until Done or Esc.
            if canEdit {
                RibbonButton(icon: "square-check-big", m: m, help: shell.bulk.sticky ? "Done selecting" : "Select tasks", pressed: shell.bulk.sticky) { shell.bulk.toggleSelectMode() }
                    .help(shell.bulk.sticky ? "Done selecting" : "Select tasks")
                    .accessibilityLabel(shell.bulk.sticky ? "Done selecting" : "Select tasks")
            }
        }
        RibbonSeparator(m: m)
        // List | Calendar (the web's PresentationToggle); a calendar adds Today, Previous, Next and Week | Month.
        RibbonGroup(label: L10n.tasksPresentationToggle, m: m) {
            RibbonButton(icon: "list-checks", m: m, help: L10n.appleTasksPresentationShowList, pressed: shell.tv.presentation == .list,
                         text: L10n.tasksPresentationList) { shell.tv.presentation = .list }
            RibbonButton(icon: "calendar-days", m: m, help: L10n.appleTasksPresentationCalendarHint, pressed: shell.tv.presentation == .calendar,
                         text: L10n.tasksPresentationCalendar) { shell.tv.presentation = .calendar }
        }
        RibbonSeparator(m: m)
        if shell.tv.presentation == .calendar {
            CalendarRibbonGroups(m: m)
            RibbonSeparator(m: m)
            filterGroup()
            RibbonSeparator(m: m)
            viewsGroup()
        } else {
            listGroups(canEdit: canEdit, model: model)
        }
    }

    @ViewBuilder
    private func listGroups(canEdit: Bool, model: Bool) -> some View {
        if model {
            clipboard(canEdit)
            RibbonSeparator(m: m)
        }
        if canEdit {
            taskGroup()
            RibbonSeparator(m: m)
            if model {
                placeGroup()
                RibbonSeparator(m: m)
            }
        }
        viewGroup()
        RibbonSeparator(m: m)
        filterGroup()
        RibbonSeparator(m: m)
        viewsGroup()
    }

    private func clipboard(_ canEdit: Bool) -> some View {
        let ids = targets.map(\.id)
        let none = ids.isEmpty
        return RibbonGroup(label: "Clipboard", m: m) {
            if canEdit {
                RibbonButton(icon: "clipboard-paste", m: m, help: "Paste tasks") { TaskActions.paste(shell, session) }
                RibbonButton(icon: "scissors", m: m, help: "Cut tasks", enabled: !none) { TaskActions.clip(.cut, ids, shell, session) }
            }
            RibbonButton(icon: "copy", m: m, help: "Copy tasks", enabled: !none) { TaskActions.clip(.copy, ids, shell, session) }
            RibbonButton(icon: "link-2", m: m, help: "Copy link", enabled: !none) { TaskActions.clip(.link, ids, shell, session) }
        }
    }

    private func taskGroup() -> some View {
        let list = targets
        let none = list.isEmpty
        let allDone = !none && list.allSatisfy { session.isDone($0) }
        return RibbonGroup(label: "Task", m: m) {
            RibbonButton(icon: allDone ? "rotate-ccw" : "circle-check", m: m, help: allDone ? "Mark not done" : "Mark done", enabled: !none) { TaskActions.complete(list, shell, session) }
            RibbonButton(icon: "calendar-days", m: m, help: "Due date", enabled: !none, caret: true, anchor: "rb-taskSetDue", text: "Due", wide: true) { open(.taskSetDue) }
            RibbonButton(icon: "user-round", m: m, help: "Assignee", enabled: !none, caret: true, anchor: "rb-taskSetAssignee", text: "Assign", wide: true) { open(.taskSetAssignee) }
            RibbonButton(icon: "flag", m: m, help: "Priority", enabled: !none, caret: true, anchor: "rb-taskSetPriority", text: "Priority", wide: true) { open(.taskSetPriority) }
            RibbonButton(icon: "tag", m: m, help: "Tags", enabled: !none, caret: true, anchor: "rb-taskSetTags", text: "Tags", wide: true) { open(.taskSetTags) }
            RibbonButton(icon: "trash", m: m, help: "Delete", enabled: !none) { TaskActions.delete(list.map(\.id), shell, session) }
        }
    }

    private func placeGroup() -> some View {
        let list = targets
        let ids = list.map(\.id)
        let none = list.isEmpty
        return RibbonGroup(label: "Place", m: m) {
            RibbonButton(icon: "folder-input", m: m, help: "Move to…", enabled: !none) { shell.taskPick = .move(ids) }
            RibbonButton(icon: "link-2-off", m: m, help: "Take off the page", enabled: list.contains { $0.pageId != nil }) {
                session.detachTasks(list.filter { $0.pageId != nil }.map(\.id), shell: shell)
                shell.bulk.clear()
            }
            RibbonButton(icon: "list-indent-increase", m: m, help: "Make subtask of…", enabled: !none) { shell.taskPick = .parent(ids) }
            RibbonButton(icon: "list-indent-decrease", m: m, help: "Make a task of its own", enabled: list.contains { $0.parentId != nil }) {
                session.promoteTasks(ids, shell: shell)
                shell.bulk.clear()
            }
        }
    }

    private func viewGroup() -> some View {
        let tv = shell.tv
        return RibbonGroup(label: "View", m: m) {
            RibbonButton(icon: "layers", m: m, help: "Group by", caret: true, anchor: "rb-taskGroup") { open(.taskGroup) }
            RibbonButton(icon: "arrow-up-down", m: m, help: "Sort", caret: true, anchor: "rb-taskSort") { open(.taskSort) }
            RibbonButton(icon: "eye", m: m, help: "Show completed tasks", pressed: tv.showCompleted) { tv.showCompleted.toggle() }
            RibbonButton(icon: "list-tree", m: m, help: "Show subtasks", pressed: tv.expandSubs) { tv.expandSubs.toggle() }
            RibbonButton(icon: "rows-3", m: m, help: "Compact rows", pressed: tv.compact) { tv.compact.toggle() }
        }
    }

    private func filterGroup() -> some View {
        let tv = shell.tv
        let count = tv.activeKinds.filter { !(tv.lockedMe && $0 == .assignee) }.count
        return RibbonGroup(label: "Filter", m: m) {
            RibbonButton(icon: "sliders-horizontal", m: m, help: "More filters", pressed: count > 0, caret: true, anchor: "rb-taskKinds", text: "Filter") { open(.taskKinds) }
            RibbonButton(icon: "user", m: m, help: "My tasks", enabled: !tv.lockedMe, pressed: tv.lockedMe || tv.meOn, text: "Me") { tv.toggleMe() }
            RibbonButton(icon: "funnel-x", m: m, help: "Clear filters", enabled: shell.canResetTasks) { tv.resetView() }
        }
    }

    private func viewsGroup() -> some View {
        RibbonGroup(label: "Views", m: m) {
            RibbonButton(icon: "bookmark", m: m, help: "Saved views", pressed: shell.views.openedId != nil, caret: true, anchor: "rb-savedViews", text: "Views") { open(.savedViews) }
            RibbonButton(icon: "bookmark-plus", m: m, help: "Save these filters as a view", caret: true, anchor: "rb-taskSaveMenu", text: "Save") { open(.taskSaveMenu) }
            RibbonButton(icon: "printer", m: m, help: "Print this view" + ribbonKey(mac: "⌘P", pad: "⌘P")) { shell.printTasks(session) }
        }
    }
}

/// The Notes ribbon (overview, empty section): New | Import.
struct NotesRibbon: View {
    let m: RibbonMetrics
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session

    var body: some View {
        // Without a notebook there is nowhere for a page or section: those buttons are dimmed, as on the web.
        let tree = session.shownTree
        let notebook = currentNotebook(tree, shell)
        let sectionId = notesRibbonSection(tree, shell)
        let canAdd = notebook != nil
        RibbonGroup(label: "New", m: m) {
            RibbonButton(icon: "file-plus", m: m, help: "New page" + ribbonKey(mac: "⌘N"), enabled: canAdd, text: "New page") { shell.newPage(in: sectionId ?? "", session) }
            RibbonButton(icon: "layout-template", m: m, help: "New page from template", enabled: canAdd, caret: true, text: "From template") {
                if let sectionId { shell.openSheet(.newFromTemplate(sectionId), session, "Templates") }
            }
            RibbonButton(icon: "folder-plus", m: m, help: "New section" + ribbonKey(mac: "⇧⌘N"), enabled: canAdd, text: "New section") {
                if let notebook { shell.newSection(in: notebook.id, parent: nil, session) }
            }
            RibbonButton(icon: "book-plus", m: m, help: "New notebook", text: "New notebook") { shell.newNotebook(session) }
        }
        RibbonSeparator(m: m)
        RibbonGroup(label: "Import", m: m) {
            RibbonButton(icon: "upload", m: m, help: "Import", enabled: session.canEditTree || session.preview, caret: true, anchor: "rb-notes-import", text: "Import") { shell.menu = .notesImport }
        }
    }
}

/// The section a Notes ribbon action adds to: the open section, the open page's, else the current notebook's first.
func notesRibbonSection(_ tree: Tree?, _ shell: Shell) -> String? {
    if case let .section(id) = shell.route { return id }
    if case let .page(id) = shell.route { return tree?.pages.first { $0.id == id }?.sectionId }
    return currentNotebook(tree, shell).flatMap { nb in TreeIndex(tree ?? Tree(notebooks: [], sections: [], pages: [])).sections(in: nb).first?.id }
}
