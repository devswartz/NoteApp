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

    func set(_ box: EditorTarget?) {
        self.box = box
        active = box != nil
        refreshTable()
    }

    /// Read the caret's table again (after each caret or content change in the focused box).
    func refreshTable() {
        let now = box?.tableState()
        if now != table { table = now }
        let lang = box?.codeLanguage()
        if lang != codeLanguage { codeLanguage = lang }
    }

    /// An engine command for the focused box (`EditorSession.command`, EDITOR.md 4).
    func run(_ name: String, _ args: [String: Any] = [:]) {
        guard let box else { return }
        let json = (try? JSONSerialization.data(withJSONObject: args)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        box.command(name, json)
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

/// Ribbon sizes by window width (src/styles/toolbar.css): ≤ 1023 the smallest buttons; ≤ 1279
/// compact (no group names, no words). Wider windows get the compact ribbon too for now.
struct RibbonMetrics {
    let small: Bool
    /// A contextual group (Table, code language) shows: the web tightens every button by window width (toolbar.css
    /// `.has-context`: <= 1439 buttons 32 wide, <= 1279 28, <= 1023 21) and drops the words, so the ribbon stays one row.
    let tight: Bool
    /// Button width and padding while a contextual group shows (the web's tiers), nil when none applies.
    private let tier: (min: CGFloat, pad: CGFloat)?
    /// Words next to icons survive a contextual group only on wide windows (toolbar.css: > 1599).
    let words: Bool
    /// The Mac window's traffic lights take `WindowInsets.leading` of the ribbon's width (0 on iPad/iPhone).
    init(width: CGFloat, context: Bool = false) {
        let eff = width - WindowInsets.shared.leading
        small = eff <= 1023
        if context {
            if eff <= 1023 { tier = (min: 21, pad: 1) } else if eff <= 1279 { tier = (min: 28, pad: 3) } else if eff <= 1439 { tier = (min: 32, pad: 5) } else { tier = nil }
        } else {
            tier = nil
        }
        tight = tier != nil
        words = !context || eff > 1599
    }
    var height: CGFloat { small ? 30 : 36 }
    var minWidth: CGFloat { tier?.min ?? (small ? 25 : 36) }
    var pad: CGFloat { tier?.pad ?? (small ? 3 : 8) }
    var icon: CGFloat { small ? 16 : 18 }
    var block: CGFloat { small && tight ? 64 : small ? 84 : 124 }
    var gap: CGFloat { small ? 0 : 2 }
    var sepMargin: CGFloat { small ? 2 : 4 }
    var padLeft: CGFloat { small ? 6 : 12 }
    var padRight: CGFloat { small ? 4 : 10 }
}

/// One ribbon button (`.bm-btn.rb-btn`): icon, optional caret, optional colour bar; pressed =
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
    let action: () -> Void
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let color = pressed ? p.accent.color : p.text2.color
        let button = Button(action: action) {
            HStack(spacing: 4) {
                ZStack(alignment: .bottom) {
                    Icon(icon, m.icon, color)
                    if let bar {
                        RoundedRectangle(cornerRadius: 2).fill(bar).frame(width: m.icon - 2, height: 3).offset(y: 3)
                    }
                }
                if caret { Icon("chevron-down", 12, color).opacity(0.7).padding(.leading, -2) }
            }
            .padding(.horizontal, m.pad)
            .frame(minWidth: m.minWidth)
            .frame(height: m.height)
            .background(pressed ? p.accentSoft.color : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        }
        .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.4)
        .help(help ?? "")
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

struct RibbonSeparator: View {
    let m: RibbonMetrics
    let theme = Theme.shared

    var body: some View {
        Rectangle().fill(theme.chrome.border.color).frame(width: 1, height: 22).padding(.horizontal, m.sepMargin)
    }
}

/// The ribbon for the current route (LOOK.md 4.1): the note ribbon on pages, the Tasks ribbon on
/// task views, the Notes ribbon on the overview.
struct Ribbon: View {
    let width: CGFloat
    @Environment(Shell.self) private var shell
    let theme = Theme.shared

    /// A table is under the caret on a page: the ribbon shows the Table group and tightens.
    private var hasTableContext: Bool {
        guard case .page = shell.route, !InkTool.shared.barOpen else { return false }
        return EditorFocus.shared.active && (EditorFocus.shared.table != nil || EditorFocus.shared.codeLanguage != nil)
    }

    var body: some View {
        let p = theme.chrome
        let m = RibbonMetrics(width: width, context: hasTableContext)
        VStack(spacing: 0) {
            HStack(spacing: m.gap) {
                // The groups scroll only as a last resort, and start at the leading edge (the block style picker comes first).
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: m.gap) {
                        switch shell.route {
                        // Drawing mode: the pen tools replace the text tools in this row.
                        case .page: if InkTool.shared.barOpen { InkBar(m: m) } else { NoteRibbon(m: m) }
                        case let .tasks(list): TasksRibbon(m: m, list: list)
                        case .notes, .section, .trashedPage: NotesRibbon(m: m)
                        case .calendar: CalendarRibbon(m: m)
                        case .settings: SettingsRibbon(m: m)
                        }
                    }
                }
                .defaultScrollAnchor(.leading)
                .scrollBounceBehavior(.basedOnSize)
                if case .page = shell.route {
                    if InkTool.shared.barOpen { DrawDoneButton(m: m) } else { DrawToggle(m: m) }
                }
                if case .page = shell.route { HistoryGroup(m: m) }
                Button { shell.ribbonCollapsed = true } label: {
                    Icon("chevron-up", 16, p.text2.color).padding(.horizontal, 5).frame(minWidth: 28).frame(height: 28)
                }
                .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
                .help(L10n.ribbonCollapse + ribbonKey(mac: "⌥⌘R"))
                .padding(.leading, 4)
            }
            .padding(.leading, m.padLeft + WindowInsets.shared.leading)
            .padding(.trailing, m.padRight)
            .padding(.vertical, 5)
        }
        .frame(maxWidth: .infinity)
        .windowDragBackground()
        .background(p.bgSidebar.color)
        .overlay(alignment: .bottom) { Rectangle().fill(p.border.color).frame(height: 1) }
        .padding(.bottom, 1)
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
            case .tasks: return "New · Show · Organise · Filter · Views · Print"
            case .calendar: return "New · Navigate · View · Filter"
            case .settings: return ""
            default: return "New · Import"
            }
        }()
        HStack {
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
            .help(L10n.ribbonShow + ribbonKey(mac: "⌥⌘R"))
        }
        .padding(.leading, 16 + WindowInsets.shared.leading).padding(.trailing, 10)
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
/// box is being edited; the ones the engine has commands for run them, the rest say "not yet".
struct NoteRibbon: View {
    let m: RibbonMetrics
    @Environment(Shell.self) private var shell
    @Environment(SessionModel.self) private var session
    let focus = EditorFocus.shared
    let theme = Theme.shared

    var body: some View {
        let p = theme.chrome
        let on = focus.active
        Group {
        Button { shell.menu = .blockType } label: {
            HStack(spacing: 4) {
                Text("Normal").font(.web(13, 500)).foregroundStyle(p.text.color).lineLimit(1)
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
        .anchor("rb-block", shell)
        RibbonButton(icon: "letter-b", m: m, help: "Bold (⌘B)", enabled: on) { focus.run("toggleMark", ["mark": "bold"]) }
        RibbonButton(icon: "italic", m: m, help: "Italic (⌘I)", enabled: on) { focus.run("toggleMark", ["mark": "italic"]) }
        RibbonButton(icon: "underline", m: m, help: "Underline (⌘U)", enabled: on) { focus.run("toggleMark", ["mark": "underline"]) }
        RibbonButton(icon: "strikethrough", m: m, help: "Strikethrough" + ribbonKey(mac: "⇧⌘X", pad: "⇧⌘S"), enabled: on) { focus.run("toggleMark", ["mark": "strike"]) }
        RibbonButton(icon: "baseline", m: m, help: "Text colour", enabled: on, anchor: "rb-text-colour") { shell.menu = .textColor }
        RibbonButton(icon: "highlighter", m: m, help: "Highlight", enabled: on, anchor: "rb-highlight") { shell.menu = .highlight }
        RibbonButton(icon: "remove-formatting", m: m, help: "Clear formatting", enabled: on) { focus.run("clearFormatting") }
        RibbonSeparator(m: m)
        }
        Group {
        RibbonButton(icon: "list", m: m, help: "Bulleted list (⌘.)", enabled: on) { focus.run("toggleBulletList") }
        RibbonButton(icon: "list-ordered", m: m, help: "Numbered list (⇧⌘7)", enabled: on) { focus.run("toggleOrderedList") }
        RibbonButton(icon: "list-indent-decrease", m: m, help: "Decrease indent" + ribbonKey(mac: "⇧Tab or ⌘[", pad: "⇧Tab"), enabled: on) { focus.run("outdent") }
        RibbonButton(icon: "list-indent-increase", m: m, help: "Increase indent" + ribbonKey(mac: "Tab or ⌘]", pad: "Tab"), enabled: on) { focus.run("indent") }
        HStack(spacing: 0) {
            Button { focus.run("convertToTask") } label: {
                Icon("circle-check", m.icon, p.text2.color).padding(.leading, m.pad).padding(.trailing, 4).frame(height: m.height)
            }
            .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
            .disabled(!on).opacity(on ? 1 : 0.4)
            .help(L10n.ribbonTaskHelp + " (⌘↩)")
            // The Task menu (TaskMenu.swift): some of its items work without a box being edited (Select tasks, Show
            // completed tasks, Open in Tasks), so the arrow stays on.
            Button { shell.menu = .taskSplit } label: {
                Icon("chevron-down", 14, p.text2.color).padding(.horizontal, 2).frame(minWidth: 18).frame(height: m.height)
            }
            .buttonStyle(PressStyle(radius: 6, pressed: p.bgPressed.color))
            .accessibilityLabel("Task menu")
            .help("Task menu")
            .anchor("rb-task", shell)
        }
        RibbonSeparator(m: m)
        }
        Group {
        if focus.table == nil {
            RibbonButton(icon: "table", m: m, help: "Table", enabled: on) { focus.run("insertTable", ["rows": 3, "cols": 3, "header": true]) }
        }
        RibbonButton(icon: "image-plus", m: m, help: "Image", enabled: on) { MediaHub.shared.pick(.image, into: focus.box) }
        RibbonButton(icon: "paperclip", m: m, help: "File attachment", enabled: on) { MediaHub.shared.pick(.file, into: focus.box) }
        RibbonButton(icon: "link-2", m: m, help: "Link (⌘K)", enabled: on) { focus.openLinkEditor() }
        RibbonButton(icon: "file-symlink", m: m, help: "Link to page", enabled: on) { focus.box?.startPageLink() }
        RibbonButton(icon: "minus", m: m, help: "Divider", enabled: on) { focus.box?.insertDivider() }
        }
        if on, let table = focus.table { TableRibbonGroup(m: m, state: table) }
        if on, let lang = focus.codeLanguage { CodeLanguageButton(m: m, language: lang) }
        RibbonSeparator(m: m)
        Group {
        RibbonButton(icon: "paint-bucket", m: m, help: "Page colour", bar: Color.clear, anchor: "rb-page-colour") { shell.menu = .pageColor }
        RibbonButton(icon: "rows-3", m: m, help: "Rule lines", anchor: "rb-rule-lines") { shell.menu = .ruleLines }
        RibbonButton(icon: "printer", m: m, help: "Print" + ribbonKey(mac: "⌘P")) { shell.printPage(session) }
        RibbonSeparator(m: m)
        RibbonButton(icon: "list-tree", m: m, help: "Outline", pressed: !shell.outlineHidden) { shell.outlineHidden.toggle() }
        RibbonButton(icon: "maximize-2", m: m, help: "Full width", pressed: FullWidth.shared.on) { FullWidth.shared.on.toggle() }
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
        Group {
            RibbonButton(icon: "plus", m: m, help: "New task" + ribbonKey(mac: "⇧⌘T")) { shell.openQuickAdd(session) }
            // "Select tasks" (toggles to "Done selecting"): a select box on every row and the bulk bar, until Done or Esc.
            if canEdit {
                RibbonButton(icon: "square-check-big", m: m, help: shell.bulk.sticky ? "Done selecting" : "Select tasks", pressed: shell.bulk.sticky) { shell.bulk.toggleSelectMode() }
                    .help(shell.bulk.sticky ? "Done selecting" : "Select tasks")
                    .accessibilityLabel(shell.bulk.sticky ? "Done selecting" : "Select tasks")
            }
            RibbonSeparator(m: m)
            if model { clipboard(canEdit) }
        }
        if canEdit {
            taskGroup()
            if model { placeGroup() }
        }
        viewGroup()
        filterGroup()
        viewsGroup()
    }

    @ViewBuilder
    private func clipboard(_ canEdit: Bool) -> some View {
        let ids = targets.map(\.id)
        let none = ids.isEmpty
        if canEdit {
            RibbonButton(icon: "clipboard-paste", m: m, help: "Paste tasks") { TaskActions.paste(shell, session) }
            RibbonButton(icon: "scissors", m: m, help: "Cut tasks", enabled: !none) { TaskActions.clip(.cut, ids, shell, session) }
        }
        RibbonButton(icon: "copy", m: m, help: "Copy tasks", enabled: !none) { TaskActions.clip(.copy, ids, shell, session) }
        RibbonButton(icon: "link-2", m: m, help: "Copy link", enabled: !none) { TaskActions.clip(.link, ids, shell, session) }
        RibbonSeparator(m: m)
    }

    @ViewBuilder
    private func taskGroup() -> some View {
        let list = targets
        let none = list.isEmpty
        let allDone = !none && list.allSatisfy { session.isDone($0) }
        RibbonButton(icon: allDone ? "rotate-ccw" : "circle-check", m: m, help: allDone ? "Mark not done" : "Mark done", enabled: !none) { TaskActions.complete(list, shell, session) }
        RibbonButton(icon: "calendar-days", m: m, help: "Due date", enabled: !none, caret: true, anchor: "rb-taskSetDue") { open(.taskSetDue) }
        RibbonButton(icon: "user-round", m: m, help: "Assignee", enabled: !none, caret: true, anchor: "rb-taskSetAssignee") { open(.taskSetAssignee) }
        RibbonButton(icon: "flag", m: m, help: "Priority", enabled: !none, caret: true, anchor: "rb-taskSetPriority") { open(.taskSetPriority) }
        RibbonButton(icon: "tag", m: m, help: "Tags", enabled: !none, caret: true, anchor: "rb-taskSetTags") { open(.taskSetTags) }
        RibbonButton(icon: "trash", m: m, help: "Delete", enabled: !none) { TaskActions.delete(list.map(\.id), shell, session) }
        RibbonSeparator(m: m)
    }

    @ViewBuilder
    private func placeGroup() -> some View {
        let list = targets
        let ids = list.map(\.id)
        let none = list.isEmpty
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
        RibbonSeparator(m: m)
    }

    @ViewBuilder
    private func viewGroup() -> some View {
        let tv = shell.tv
        RibbonButton(icon: "layers", m: m, help: "Group by", caret: true, anchor: "rb-taskGroup") { open(.taskGroup) }
        RibbonButton(icon: "arrow-up-down", m: m, help: "Sort", caret: true, anchor: "rb-taskSort") { open(.taskSort) }
        RibbonButton(icon: "eye", m: m, help: "Show completed tasks", pressed: tv.showCompleted) { tv.showCompleted.toggle() }
        RibbonButton(icon: "list-tree", m: m, help: "Show subtasks", pressed: tv.expandSubs) { tv.expandSubs.toggle() }
        RibbonButton(icon: "rows-3", m: m, help: "Compact rows", pressed: tv.compact) { tv.compact.toggle() }
        RibbonSeparator(m: m)
    }

    @ViewBuilder
    private func filterGroup() -> some View {
        let tv = shell.tv
        let count = tv.activeKinds.filter { !(tv.lockedMe && $0 == .assignee) }.count
        RibbonButton(icon: "sliders-horizontal", m: m, help: "More filters", pressed: count > 0, caret: true, anchor: "rb-taskKinds") { open(.taskKinds) }
        RibbonButton(icon: "user", m: m, help: "My tasks", enabled: !tv.lockedMe, pressed: tv.lockedMe || tv.meOn) { tv.toggleMe() }
        RibbonButton(icon: "funnel-x", m: m, help: "Clear filters", enabled: tv.dirty) { tv.resetView() }
        RibbonSeparator(m: m)
    }

    @ViewBuilder
    private func viewsGroup() -> some View {
        RibbonButton(icon: "bookmark", m: m, help: "Saved views", pressed: shell.views.openedId != nil, caret: true, anchor: "rb-savedViews") { open(.savedViews) }
        RibbonButton(icon: "bookmark-plus", m: m, help: "Save these filters as a view", caret: true, anchor: "rb-taskSaveMenu") { open(.taskSaveMenu) }
        RibbonButton(icon: "printer", m: m, help: "Print this view") { shell.printTasks(session) }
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
        RibbonButton(icon: "file-plus", m: m, help: "New page" + ribbonKey(mac: "⌘N"), enabled: canAdd) { shell.newPage(in: sectionId ?? "", session) }
        RibbonButton(icon: "layout-template", m: m, help: "New page from template", enabled: canAdd, caret: true) { if let sectionId { shell.openSheet(.newFromTemplate(sectionId), session, "Templates") } }
        RibbonButton(icon: "folder-plus", m: m, help: "New section" + ribbonKey(mac: "⇧⌘N"), enabled: canAdd) { if let notebook { shell.newSection(in: notebook.id, parent: nil, session) } }
        RibbonButton(icon: "book-plus", m: m, help: "New notebook" + ribbonKey(mac: "⌥⌘N")) { shell.newNotebook(session) }
        RibbonSeparator(m: m)
        RibbonButton(icon: "upload", m: m, help: "Import", enabled: session.canEditTree || session.preview, caret: true, anchor: "rb-notes-import") { shell.menu = .notesImport }
    }
}

/// The section a Notes ribbon action adds to: the open section, the open page's, else the current notebook's first.
func notesRibbonSection(_ tree: Tree?, _ shell: Shell) -> String? {
    if case let .section(id) = shell.route { return id }
    if case let .page(id) = shell.route { return tree?.pages.first { $0.id == id }?.sectionId }
    return currentNotebook(tree, shell).flatMap { nb in TreeIndex(tree ?? Tree(notebooks: [], sections: [], pages: [])).sections(in: nb).first?.id }
}
