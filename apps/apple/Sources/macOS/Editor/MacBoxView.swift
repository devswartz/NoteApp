import AppKit
import NotiveloCore

/// One text box of the Mac canvas: an `NSTextView` on TextKit 2 that shows a box and, once a `BoxEditor` is attached, edits it
/// through the engine (EDITOR.md 10.4). The engine owns the text, the selection and the composition; this view owns the
/// layout, the drawing and the AppKit input protocol.
///
/// How the two meet:
/// - The text view's storage is only ever written from the engine's state (`reload`): the renderer (Shared/Editor/BoxRender)
///   draws the box's tree as one attributed string with the same UTF-16 offsets as `textForView()`.
/// - Everything that would change the storage goes to the engine instead: `insertText`, `setMarkedText`, `unmarkText`,
///   `doCommand(by:)` (Return, Tab, Delete … become `key(chord)`), cut/copy/paste, and `shouldChangeText` (spell-check
///   corrections, services) which is refused after sending the change as `replace_range`.
/// - Moving the caret or selecting (mouse, arrows, word and line moves) is NSTextView's own layout-aware logic; the result
///   is sent to the engine (`setSelectedRanges`), and the engine's selection is shown back after each change.
/// - Markers, block backgrounds and the editing frame are drawn around the text by `draw` (BoxPainter, the iPad's drawing).
///
/// The view is bigger than the box: `gutter*` is room for what sits outside the box (fold arrows left, the move bar above,
/// the width handle right), so layers of the view aren't clipped. `boxFrame` is the box itself.
final class MacBoxView: NSTextView, EditorTarget {
    static let padX: CGFloat = 11
    static let padY: CGFloat = 7
    static let gutterLeft: CGFloat = 20
    static let gutterTop: CGFloat = 10
    static let gutterRight: CGFloat = 4

    let boxId: String
    var tasks: [String: TaskLine] = [:]
    var pageTitles: [String: String] = [:]
    var decor: [String: TaskDecor] = [:]
    /// The page has rule lines or a grid on: the text is set on their 28 pt unit (`BoxTextRenderer.ruled`).
    var ruled = false {
        didSet { if ruled != oldValue { rerender() } }
    }
    /// People the `@` menu offers, and pages the `[[` menu offers (set by the canvas).
    var people: [PageMember] = []
    var pageChoices: [PageChoice] = []
    /// The box's z (higher is in front).
    var zOrder: Double = 0
    /// The box being edited is in front of all.
    var raised = false
    var sortKey: Double { raised ? Double.greatestFiniteMagnitude : zOrder }
    /// The page's palette (Hybrid: the light one).
    var palette: Palette = .light {
        didSet { applyColors() }
    }
    /// The box is selected as a whole (not edited): an accent outline; Delete, copy and cut act on it.
    var selectedBox = false {
        didSet { if selectedBox != oldValue { needsDisplay = true } }
    }
    /// Tab (or Shift+Tab, `back`) the engine didn't use: the canvas moves to the next box in reading order (audit #25).
    var onTabOut: ((MacBoxView, _ back: Bool) -> Void)?
    /// Right-click on the box when it is not being edited: the canvas's box menu.
    var onContextMenu: ((MacBoxView, NSEvent) -> NSMenu?)?
    override func menu(for event: NSEvent) -> NSMenu? {
        if !chrome, let menu = onContextMenu?(self, event) { return menu }
        // Right-click on a picture selects it, and the menu offers its description (alt text), as the web's image bar.
        let point = convert(event.locationInWindow, from: nil)
        if editor != nil, isEditable, let m = mediaItem(at: point), m.kind == .image, selectedMedia?.offset != m.offset { selectMedia(m) }
        // Right-click on a link: the caret goes into it (so the menu's link item is Edit Link…), and Open link leads the menu.
        let linkHere = editor != nil && isEditable ? linkTarget(at: point) : nil
        if linkHere != nil, !hasSelection { placeCaret(at: point) }
        guard let menu = super.menu(for: event) else { return nil }
        stripAttributeItems(menu)
        if editor != nil, isEditable { routeLinkItems(menu) }
        if let linkHere {
            let open = NSMenuItem(title: L10n.linkOpen, action: #selector(_nvOpenLink(_:)), keyEquivalent: "")
            open.target = self
            open.representedObject = LinkBox(linkHere)
            menu.insertItem(open, at: 0)
            menu.insertItem(.separator(), at: 1)
        }
        if editor != nil, isEditable, let m = selectedMedia, m.kind == .image {
            let item = NSMenuItem(title: L10n.imageAltMenu, action: #selector(_nvEditAlt(_:)), keyEquivalent: "")
            item.target = self
            menu.insertItem(item, at: 0)
            menu.insertItem(.separator(), at: 1)
        }
        return menu
    }

    /// The selected picture's description for screen readers (`setImageAlt`, the web's `ImageBar`).
    @objc private func _nvEditAlt(_ sender: Any?) {
        guard let m = selectedMedia, m.kind == .image else { return }
        let alert = NSAlert()
        alert.messageText = L10n.imageAltTitle
        alert.informativeText = L10n.imageAltHint
        let field = NSTextField(string: m.name)
        field.placeholderString = L10n.imageAltPlaceholder
        field.frame = CGRect(x: 0, y: 0, width: 320, height: 24)
        field.setAccessibilityLabel(L10n.imageAltTitle)
        alert.accessoryView = field
        alert.addButton(withTitle: L10n.commonSave)
        alert.addButton(withTitle: L10n.commonCancel)
        alert.window.initialFirstResponder = field
        let offset = m.offset
        let done: (NSApplication.ModalResponse) -> Void = { [weak self] response in
            guard let self, response == .alertFirstButtonReturn else { return }
            // The picture may have lost the selection while the sheet was up.
            if let again = self.rendering.media.first(where: { $0.offset == offset && $0.kind == .image }) { self.selectMedia(again) }
            self.runCommand("setImageAlt", ["alt": field.stringValue])
        }
        if let window { alert.beginSheetModal(for: window, completionHandler: done) } else { done(alert.runModal()) }
    }

    /// AppKit's Font and Writing Direction submenus change the text view's attributes, which the engine owns and redraws
    /// over: they did nothing useful (and used to delete the selection, audit #1). The web's text menu has neither.
    private func stripAttributeItems(_ menu: NSMenu) {
        for item in menu.items.reversed() {
            guard let sub = item.submenu else { continue }
            let actions = sub.items.compactMap { $0.action.map(NSStringFromSelector) }
            let isFont = sub === NSFontManager.shared.fontMenu(false) || actions.contains { $0.contains("orderFrontFontPanel") || $0 == "addFontTrait:" || $0 == "underline:" }
            let isDirection = actions.contains { $0.contains("WritingDirection") || $0.contains("makeBaseWritingDirection") || $0.contains("makeTextWritingDirection") }
            if isFont || isDirection { menu.removeItem(item) }
        }
        // A separator left at either end or doubled.
        while let first = menu.items.first, first.isSeparatorItem { menu.removeItem(first) }
        while let last = menu.items.last, last.isSeparatorItem { menu.removeItem(last) }
        var i = menu.items.count - 1
        while i > 0 { if menu.items[i].isSeparatorItem, menu.items[i - 1].isSeparatorItem { menu.removeItem(at: i) }; i -= 1 }
    }

    /// AppKit's own "Make Link" / "Add Link…" / "Edit Link…" items work on the text view's storage (which the engine owns and
    /// redraws over), so they did nothing. They open the app's link editor instead, as Cmd+K and the web's link editor do:
    /// with text selected it links the selection; with none it inserts a new link at the caret.
    private func routeLinkItems(_ menu: NSMenu) {
        var found = false
        func walk(_ m: NSMenu) {
            for item in m.items {
                if let sub = item.submenu { walk(sub) }
                let action = item.action.map(NSStringFromSelector) ?? ""
                let title = item.title.lowercased()
                let isLinkItem = ["make link", "add link", "edit link"].contains { title.hasPrefix($0) }
                    || action.contains("akeLink") || action.contains("LinkPanel")
                guard isLinkItem, !action.hasPrefix("_nvLink") else { continue }
                item.title = caretInLink ? "Edit Link…" : "Make Link…"
                item.action = #selector(_nvLinkFromMenu(_:))
                item.target = self
                item.isEnabled = true
                found = true
            }
        }
        walk(menu)
        if !found {
            let item = NSMenuItem(title: caretInLink ? "Edit Link…" : "Make Link…", action: #selector(_nvLinkFromMenu(_:)), keyEquivalent: "")
            item.target = self
            let at = menu.items.firstIndex { $0.action == #selector(NSText.paste(_:)) }.map { $0 + 1 } ?? menu.items.count
            menu.insertItem(item, at: at)
        }
    }

    @objc private func _nvLinkFromMenu(_ sender: Any?) { EditorFocus.shared.openLinkEditor() }

    /// Right-click > Open link: the link under the click (kept on the item).
    @objc private func _nvOpenLink(_ sender: NSMenuItem) {
        if let box = sender.representedObject as? LinkBox { PageLinkActions.follow(box.target) }
    }

    /// A `LinkTarget` carried by a menu item.
    private final class LinkBox: NSObject {
        let target: LinkTarget
        init(_ target: LinkTarget) { self.target = target }
    }

    /// Edit ▸ Add Link (and anything else sending the link panel action): the app's link editor.
    override func orderFrontLinkPanel(_ sender: Any?) { EditorFocus.shared.openLinkEditor() }
    /// The box is being edited: opaque `--bg`, `--border-strong` border, move bar and width handle.
    var chrome = false {
        didSet {
            guard chrome != oldValue else { return }
            if !chrome { removeTitleField() }
            needsDisplay = true
        }
    }
    /// A mouse press in the box (return true when the canvas took it: starting to edit, moving, resizing, a fold arrow).
    var onMouseDown: ((MacBoxView, NSEvent) -> Bool)?
    /// Escape while editing with no menu open: the canvas leaves the text and selects the box (the web's `LeaveBoxOnEscape`).
    var onEscape: ((MacBoxView) -> Void)?
    /// The page can be edited here: the box shows its move bar and resize handles on hover and they can be dragged.
    var resizable = false {
        didSet { if resizable != oldValue { needsDisplay = true; window?.invalidateCursorRects(for: self) } }
    }
    /// A picture box (docs/design/images.md phase B): it shows the move bar on hover like any box, but no width handles (its
    /// picture's own handles size it, and the box follows the picture).
    var pictureBox = false {
        didSet { if pictureBox != oldValue { needsDisplay = true; window?.invalidateCursorRects(for: self) } }
    }
    /// The pointer is over the box (its gutters included): the web's `.canvas-box:hover` border, move bar and width handle.
    private(set) var hovering = false {
        didSet { if hovering != oldValue { needsDisplay = true } }
    }
    /// The picture under the pointer (its handles' reach included) on a page that can be edited: its resize handles show,
    /// as the web's `[data-resize-container]:hover [data-resize-handle]`, whether or not it is selected or its box edited.
    private var hoveredImage: BoxMedia? {
        didSet {
            guard hoveredImage?.offset != oldValue?.offset else { return }
            needsDisplay = true
            window?.invalidateCursorRects(for: self)
        }
    }

    /// The resize handles: the right edge (width; the web's `.canvas-box-width`, 14 pt wide here, the full height of the box)
    /// and the bottom-right corner (18 × 18). A text box's height follows its text, so both set the width.
    enum ResizeHandle { case edge, corner }

    /// The handle at `p` (this view's coordinates; points just outside the view count, the canvas asks for those too).
    func resizeHandle(at p: CGPoint) -> ResizeHandle? {
        guard resizable, !pictureBox, !inSelectMode else { return nil }
        let b = boxRect
        guard b.width > 0 else { return nil }
        if CGRect(x: b.maxX - 10, y: b.maxY - 10, width: 18, height: 18).contains(p) { return .corner }
        if CGRect(x: b.maxX - 6, y: b.minY, width: 14, height: b.height).contains(p) { return .edge }
        return nil
    }

    /// The parts of the handles inside this view (cursor rects).
    private func handleRects() -> [CGRect] {
        guard resizable, !pictureBox, !inSelectMode else { return [] }
        let b = boxRect
        return [CGRect(x: b.maxX - 6, y: b.minY, width: 14, height: max(b.height - 10, 0)),
                CGRect(x: b.maxX - 10, y: b.maxY - 10, width: 18, height: 18)].map { $0.intersection(bounds) }.filter { !$0.isNull && !$0.isEmpty }
    }

    static func cursor(for handle: ResizeHandle) -> NSCursor {
        switch handle {
        case .edge: return .resizeLeftRight
        // The corner grip only sets the width too (the web's box has the width edge alone, `ew-resize`; Mac audit 58).
        case .corner: return .resizeLeftRight
        }
    }

    /// The ↖↘ resize pointer (the web's `nwse-resize`): a picture's bottom-right handle.
    static let diagonalCursor: NSCursor = diagonal(mirrored: false)
    /// The ↗↙ resize pointer (the web's `nesw-resize`): a picture's bottom-left handle.
    static let antiDiagonalCursor: NSCursor = diagonal(mirrored: true)

    /// A picture's resize handle's pointer: the web's `ew-resize` on the side pills, `nesw-` / `nwse-resize` on the corners.
    static func cursor(for handle: ImageHandle) -> NSCursor {
        switch handle {
        case .left, .right: return .resizeLeftRight
        case .bottomLeft: return antiDiagonalCursor
        case .bottomRight: return diagonalCursor
        }
    }

    private static func diagonal(mirrored: Bool) -> NSCursor {
        if #available(macOS 15.0, *) { return NSCursor.frameResize(position: mirrored ? .bottomLeft : .bottomRight, directions: .all) }
        // macOS 14: a drawn one (black on a white edge, as the system pointers).
        let size = NSSize(width: 18, height: 18)
        let image = NSImage(size: size, flipped: true) { _ in
            let path = NSBezierPath()
            let f: (CGPoint) -> CGPoint = { mirrored ? CGPoint(x: 18 - $0.x, y: $0.y) : $0 }
            for (a, b) in [(CGPoint(x: 3, y: 3), CGPoint(x: 15, y: 15)), (CGPoint(x: 3, y: 3), CGPoint(x: 3, y: 9)), (CGPoint(x: 3, y: 3), CGPoint(x: 9, y: 3)),
                           (CGPoint(x: 15, y: 15), CGPoint(x: 15, y: 9)), (CGPoint(x: 15, y: 15), CGPoint(x: 9, y: 15))] {
                path.move(to: f(a))
                path.line(to: f(b))
            }
            path.lineCapStyle = .round
            NSColor.white.setStroke()
            path.lineWidth = 4
            path.stroke()
            NSColor.black.setStroke()
            path.lineWidth = 1.5
            path.stroke()
            return true
        }
        return NSCursor(image: image, hotSpot: NSPoint(x: 9, y: 9))
    }
    /// Pictures or files dropped on the box (the point is in this view's coordinates): the canvas opens the box and uploads them.
    var onDropMedia: ((MacBoxView, [PickedFile], CGPoint) -> Void)?
    /// The height changed (the box grows with its text).
    var onHeightChange: ((MacBoxView) -> Void)?
    /// The caret moved or the text changed (the canvas keeps the caret in view and the toolbar over the selection).
    var onCaretChange: ((MacBoxView) -> Void)?
    /// A `/`, `[[` or `@` menu opened, changed or closed (nil).
    var onMenu: ((MacBoxView, MenuContent?) -> Void)?
    private(set) var contentHeight: CGFloat = 28

    private var rendering = BoxRendering.empty
    private var shownContent: [ContentNode]?
    private var shownDocJSON: String?
    private var layoutWidth: CGFloat = 0

    // Editing
    private(set) var editor: BoxEditor?
    /// The view's text (the session's `textForView()`).
    private var text: NSString = ""
    private var sel = (lo: 0, hi: 0)
    /// A table column being dragged: the column and the width the mouse is at.
    private var columnPreview: (col: Int, width: CGFloat)?
    private var marked: (lo: Int, hi: Int)?
    private var suggestion: EditorSuggestion?
    /// Set while this view writes the storage or the selection itself (the engine's state), so the selection override
    /// doesn't send it back.
    private var syncing = false

    init(boxId: String) {
        self.boxId = boxId
        let storage = NSTextContentStorage()
        let layout = NSTextLayoutManager()
        storage.addTextLayoutManager(layout)
        if storage.textStorage == nil { storage.textStorage = NSTextStorage() }
        let container = NSTextContainer(size: CGSize(width: 600, height: CGFloat.greatestFiniteMagnitude))
        container.lineFragmentPadding = 0
        layout.textContainer = container
        super.init(frame: .zero, textContainer: container)
        isEditable = false
        isSelectable = false
        isRichText = true
        usesFontPanel = false
        drawsBackground = false
        isVerticallyResizable = false
        isHorizontallyResizable = false
        textContainer?.widthTracksTextView = false
        textContainer?.heightTracksTextView = false
        textContainerInset = NSSize(width: Self.gutterLeft + Self.padX, height: Self.gutterTop + Self.padY)
        allowsUndo = false
        // Nothing may change the text on its own: the engine owns it.
        isAutomaticQuoteSubstitutionEnabled = false
        isAutomaticDashSubstitutionEnabled = false
        isAutomaticTextReplacementEnabled = false
        isAutomaticSpellingCorrectionEnabled = false
        isAutomaticLinkDetectionEnabled = false
        isAutomaticDataDetectionEnabled = false
        isAutomaticTextCompletionEnabled = false
        smartInsertDeleteEnabled = false
        isContinuousSpellCheckingEnabled = true
        isGrammarCheckingEnabled = false
        // Not the text view's own types: files and pictures dropped on the box are uploaded (below).
        unregisterDraggedTypes()
        registerForDraggedTypes(Self.dropTypes)
        NotificationCenter.default.addObserver(self, selector: #selector(mediaLoaded(_:)), name: MediaCache.loaded, object: nil)
        setAccessibilityIdentifier("box:\(boxId)")
        applyColors()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    private func applyColors() {
        insertionPointColor = palette.text
        selectedTextAttributes = [.backgroundColor: palette.accent.withAlphaComponent(0.22)]
        appearance = NSAppearance(named: palette.isDark ? .darkAqua : .aqua)
        needsDisplay = true
    }

    private var renderer: BoxTextRenderer {
        BoxTextRenderer(tasks: tasks, pageTitles: pageTitles, width: layoutWidth, palette: palette, decor: decor, ruled: ruled)
    }

    /// The box itself (without the gutters), in this view's coordinates.
    var boxRect: CGRect {
        CGRect(x: Self.gutterLeft, y: Self.gutterTop, width: max(bounds.width - Self.gutterLeft - Self.gutterRight, 0),
               height: max(bounds.height - Self.gutterTop, 0))
    }

    /// The box in the canvas surface's coordinates.
    var boxFrame: CGRect {
        CGRect(x: frame.minX + Self.gutterLeft, y: frame.minY + Self.gutterTop, width: boxRect.width, height: boxRect.height)
    }

    /// The plain text drawn.
    var shownText: String { rendering.string.string }

    // VoiceOver (audit #32): the box is named, and its task lines (drawn pictures) are read as "Task, done: title".
    override func accessibilityLabel() -> String? { "Text box" }
    override func accessibilityHelp() -> String? {
        let lines = rendering.taskTitles.compactMap { t -> String? in
            guard case let .shown(title, done, due) = tasks[t.id] else { return nil }
            return "Task\(done ? ", done" : ""): \(title.isEmpty ? "Untitled" : title)" + (due.map { ", due \($0)" } ?? "")
        }
        return lines.isEmpty ? nil : lines.joined(separator: ". ")
    }

    /// The parts drawn as pictures, as VoiceOver elements (audit #32): each task's tick (a checkbox, ticked when done), checklist
    /// boxes, pictures (their alt text), file cards and page links, where they are on screen.
    override func accessibilityChildren() -> [Any]? {
        var out = super.accessibilityChildren() ?? []
        out += drawnElements()
        return out
    }

    private func drawnElements() -> [NSAccessibilityElement] {
        guard let window else { return [] }
        let visible = visibleRect
        func element(_ role: NSAccessibility.Role, _ rect: CGRect, _ label: String, value: Any? = nil) -> NSAccessibilityElement? {
            guard rect.intersects(visible) else { return nil }
            let screen = window.convertToScreen(convert(rect, to: nil))
            guard let e = NSAccessibilityElement.element(withRole: role, frame: screen, label: label, parent: self) as? NSAccessibilityElement else {
                return nil
            }
            if let value { e.setAccessibilityValue(value) }
            return e
        }
        var out: [NSAccessibilityElement] = []
        let left = textContainerInset.width
        for t in rendering.taskTitles {
            guard let line = lineBox(t.offset) else { continue }
            let r = CGRect(x: left + t.x - 26, y: line.top + 11, width: 24, height: 34)
            switch tasks[t.id] {
            case let .shown(title, done, due)?:
                let name = L10n.axTask(title: title.isEmpty ? "Untitled" : title) + (due.map { ", " + L10n.axDue(date: $0) } ?? "")
                if let e = element(.checkBox, r, name, value: NSNumber(value: done ? 1 : 0)) { out.append(e) }
            default:
                if let e = element(.staticText, r, L10n.axTaskGone) { out.append(e) }
            }
        }
        for m in rendering.markers {
            guard case let .checkbox(on) = m.kind, let line = lineBox(m.offset), line.height > 1 else { continue }
            let r = CGRect(x: left + m.x - 8 - 15, y: line.top + (line.height - 15) / 2, width: 15, height: 15)
            if let e = element(.checkBox, r, L10n.axChecklistItem, value: NSNumber(value: on ? 1 : 0)) { out.append(e) }
        }
        for m in rendering.media {
            guard let r = mediaRect(m) else { continue }
            if m.kind == .image {
                if let e = element(.image, r, m.name.isEmpty ? L10n.axImage : m.name) { out.append(e) }
            } else if let e = element(.button, r, L10n.axFile(name: m.name)) {
                out.append(e)
            }
        }
        let str = rendering.string
        if str.length > 0 {
            str.enumerateAttribute(.nvPageLink, in: NSRange(location: 0, length: str.length)) { v, range, _ in
                guard let id = v as? String, let r = segments(range.location, range.location + range.length, type: .standard).first else { return }
                let title = pageTitles[id].map { $0.isEmpty ? "Untitled" : $0 } ?? L10n.axPage
                if let e = element(.link, r, title) { out.append(e) }
            }
        }
        return out
    }

    /// Whether the floating text toolbar may show: not over a selected picture, file card or other node, nor in a code block
    /// (the web's bubble menu, audit #59).
    var toolbarAllowed: Bool {
        guard let s = editor?.session else { return false }
        if case .node = s.state().selection { return false }
        return s.codeLanguage() == nil
    }

    func tableState() -> TableState? { editor?.session.tableState() }
    func codeLanguage() -> String? { editor?.session.codeLanguage() }
    func codeLanguages() -> [CodeLanguage] { editor?.session.codeLanguages() ?? [] }
    func columnWidths() -> [Double]? { editor?.session.columnWidths() }
    func activeState() -> ViewActive? { editor?.session.viewRender().active }

    private var isFocused: Bool { window?.firstResponder === self }

    /// A task's title field is being edited (it has the keyboard, not the box).
    private var titleHasKeyboard: Bool { editor?.session.state().focusTaskId != nil && titleField?.currentEditor() != nil }

    /// The task title field is the one being typed in (BDD readout, `titleFocus`).
    var titleFieldHasKeyboard: Bool { titleField?.currentEditor() != nil }

    /// An engine command from the ribbon or a menu, sent like any edit.
    @discardableResult
    func command(_ name: String, _ argsJSON: String) -> Bool {
        guard editor != nil else { return false }
        let done = engine { s in Self.run(name, argsJSON, s) } ?? false
        // A task title being edited keeps the keyboard: `focusTitle` (a click on a title) has just given it to the title field,
        // and taking it back here ended that edit in the same click, so a second click was needed for the caret (Devon).
        if !titleHasKeyboard { refocus() }
        return done
    }

    func typeText(_ s: String) {
        guard editor != nil else { return }
        _ = engine { session in session.insertText(text: s) }
        refocus()
    }

    func backspaceKey() {
        guard editor != nil else { return }
        _ = engine { session in session.key(chord: "Backspace") }
        refocus()
    }

    func selectionClipboard() -> ClipboardData? {
        guard let c = PagePicks.copy(self) ?? editor?.session.copy(),
              !c.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return c
    }

    // MARK: Content

    /// The box's width in page units; lays the text out again when it changes.
    func setWidth(_ width: CGFloat) {
        let w = max(width - 2 * Self.padX, 20)
        guard w != layoutWidth else { return }
        layoutWidth = w
        textContainer?.size = CGSize(width: w, height: CGFloat.greatestFiniteMagnitude)
        rerender()
    }

    /// Read-only content (the core's typed box content). Ignored once an editor is attached.
    func show(content: [ContentNode]) {
        guard editor == nil, content != shownContent else { return }
        shownContent = content
        apply(renderer.render(BoxNode.document(content: content)))
    }

    /// Draw again (task titles or page titles changed, or the width, or the theme).
    func rerender() {
        if editor != nil {
            shownDocJSON = nil
            reload(invalidateInput: false)
        } else if let content = shownContent {
            apply(renderer.render(BoxNode.document(content: content)))
        }
    }

    private func apply(_ r: BoxRendering) {
        rendering = r
        // A box not open in the engine is hit-tested against this text (`closestOffset`, `linkTarget`): left empty, every tap
        // read offset 0 and a link in it never opened (Devon: links don't open on iPhone, only with Cmd on the Mac).
        if editor == nil { text = r.string.string as NSString }
        syncing = true
        textContentStorage?.performEditingTransaction {
            textContentStorage?.textStorage?.setAttributedString(r.string)
        }
        syncing = false
        textContainerInset = NSSize(width: Self.gutterLeft + Self.padX, height: Self.gutterTop + Self.padY + r.topMargin)
        if let lm = textLayoutManager { lm.ensureLayout(for: lm.documentRange) }
        syncFolds()
        let used = textLayoutManager?.usageBoundsForTextContainer.height ?? 0
        let h = max(ceil(used) + Self.padY + r.topMargin + Self.padY + r.bottomMargin, 41.2)
        needsDisplay = true
        if h != contentHeight {
            contentHeight = h
            onHeightChange?(self)
        }
    }

    // MARK: Drawing

    override func draw(_ dirtyRect: NSRect) {
        let p = palette
        let inset = textContainerInset
        let box = boxRect
        if chrome {
            let path = PlatformPath(roundedRect: box.insetBy(dx: 0.5, dy: 0.5), cornerRadius: 6)
            p.bg.setFill()
            path.fill()
            p.borderStrong.setStroke()
            path.lineWidth = 1
            path.stroke()
            // The move bar: 12 high, 9 above the box, top corners rounded.
            NSGraphicsContext.saveGraphicsState()
            NSBezierPath(rect: CGRect(x: box.minX - 1, y: box.minY - 9, width: box.width + 2, height: 12)).addClip()
            p.bgPressed.setFill()
            PlatformPath(roundedRect: CGRect(x: box.minX - 1, y: box.minY - 9, width: box.width + 2, height: 20), cornerRadius: 6).fill()
            NSGraphicsContext.restoreGraphicsState()
        } else if hovering && resizable && !selectedBox && !inSelectMode {
            // Hovered (the web's `.canvas-box:hover`): the `--border` outline and the move bar to drag it by, or click to select it.
            let path = PlatformPath(roundedRect: box.insetBy(dx: 0.5, dy: 0.5), cornerRadius: 6)
            p.border.setStroke()
            path.lineWidth = 1
            path.stroke()
            NSGraphicsContext.saveGraphicsState()
            NSBezierPath(rect: CGRect(x: box.minX - 1, y: box.minY - 9, width: box.width + 2, height: 9)).addClip()
            p.bgPressed.setFill()
            PlatformPath(roundedRect: CGRect(x: box.minX - 1, y: box.minY - 9, width: box.width + 2, height: 20), cornerRadius: 6).fill()
            NSGraphicsContext.restoreGraphicsState()
        }
        if resizable && !pictureBox && !inSelectMode && (chrome || hovering) {
            // The width handle on the right edge (5 × 32) and the corner grip (two strokes in the bottom-right corner).
            p.borderStrong.setFill()
            PlatformPath(roundedRect: CGRect(x: box.maxX - 2.5, y: box.midY - 16, width: 5, height: 32), cornerRadius: 2.5).fill()
            let grip = NSBezierPath()
            grip.move(to: CGPoint(x: box.maxX - 4, y: box.maxY - 11))
            grip.line(to: CGPoint(x: box.maxX - 11, y: box.maxY - 4))
            grip.move(to: CGPoint(x: box.maxX - 4, y: box.maxY - 6.5))
            grip.line(to: CGPoint(x: box.maxX - 6.5, y: box.maxY - 4))
            grip.lineWidth = 1.5
            grip.lineCapStyle = .round
            p.textMuted.setStroke()
            grip.stroke()
        }
        // The selection outline is the screen's only: Print with a box selected prints the page without it.
        if selectedBox, NSGraphicsContext.currentContextDrawingToScreen() {
            let path = PlatformPath(roundedRect: box.insetBy(dx: 1, dy: 1), cornerRadius: 6)
            p.accent.withAlphaComponent(0.08).setFill()
            path.fill()
            p.accent.setStroke()
            path.lineWidth = 2
            path.stroke()
        }
        // Not for people who can only view the page (`resizable` is off then; audit #84).
        if rendering.blank, resizable, !InkTool.shared.barOpen, let line = lineBox(0) {
            // The lone empty line shows the placeholder (LOOK.md 2.3), on the line's baseline; not in drawing mode (a clean page).
            let f = renderer.font(renderer.bodySize)
            NSAttributedString(string: "Type '/' for commands…", attributes: [.font: f, .foregroundColor: p.textPlaceholder])
                .draw(at: CGPoint(x: inset.width, y: line.baseline - f.ascender))
        }
        let painter = BoxPainter(palette: p)
        for d in rendering.decorations {
            guard d.to > d.from, let first = lineBox(d.from), let bottom = lineBottom(d.to) else { continue }
            painter.decoration(d, left: inset.width + d.left, right: inset.width + layoutWidth - d.right, first: first, bottom: bottom, preview: columnPreview)
        }
        drawPicks()
        drawRemoteTint()
        drawFindMatches()
        super.draw(dirtyRect)
        for m in rendering.markers {
            // Fold arrows are the overlay's (`syncFolds`): TextKit 2 draws the text in views over this one.
            if case .fold = m.kind { continue }
            guard let line = lineBox(m.offset) else { continue }
            painter.marker(m.kind, x: inset.width + m.x, line: line)
        }
        if chrome, let m = selectedMedia, let r = mediaRect(m) {
            painter.mediaSelection(m, rect: r)
        } else if let m = hoveredImage, let r = mediaRect(m) {
            // A hovered picture shows its resize handles (not the selection ring): a drag of one resizes it.
            for h in ImageHandle.allCases { h.draw(in: r) }
        }
        drawRemoteCarets()
    }

    // MARK: Images and file cards

    /// The image or file card under `p` (view coordinates).
    func mediaItem(at p: CGPoint) -> BoxMedia? {
        rendering.media.first { m in mediaRect(m)?.contains(p) ?? false }
    }

    /// Where an image or file card is drawn, in view coordinates.
    func mediaRect(_ m: BoxMedia) -> CGRect? {
        guard let line = lineBox(m.offset) else { return nil }
        return CGRect(x: textContainerInset.width + m.x, y: line.top, width: m.size.width, height: m.size.height)
    }

    /// The image or file card selected as a node (a click on it).
    var selectedMedia: BoxMedia? {
        guard editor != nil, sel.hi == sel.lo + 1 else { return nil }
        return rendering.media.first { $0.offset == sel.lo }
    }

    /// The picture whose resize handles show: the selected one in the box being edited, else the one under the pointer.
    private var handleImage: BoxMedia? {
        if chrome, let m = selectedMedia, m.kind == .image { return m }
        return hoveredImage
    }

    /// The image handle at `p` (view coordinates), with the picture and its rect: the selected picture's, or the hovered
    /// one's (a press there selects the picture and the drag resizes it, `MacCanvasView.boxMouseDown`).
    func imageHandle(at p: CGPoint) -> (handle: ImageHandle, rect: CGRect, aspect: CGFloat, maxWidth: CGFloat, media: BoxMedia)? {
        guard let m = handleImage, m.kind == .image, let r = mediaRect(m), m.size.width > 0,
              let h = ImageHandle.at(p, in: r, pad: 8) else { return nil }
        return (h, r, m.size.height / m.size.width, max(layoutWidth - m.x, 80), m)
    }

    /// The picture whose handles the pointer at `p` reaches, where the page can be edited.
    private func imageForHandles(at p: CGPoint) -> BoxMedia? {
        guard resizable, !inSelectMode, !InkTool.shared.inking else { return nil }
        return rendering.media.first { m in
            m.kind == .image && m.size.width > 0 && (mediaRect(m)?.insetBy(dx: -8, dy: -8).contains(p) ?? false)
        }
    }

    /// The picture (view coordinates) of a top-level image whose blank band beside it holds `p` (`ImageBeside`), if any.
    func pictureBeside(_ p: CGPoint) -> CGRect? {
        for m in rendering.media where ImageBeside.isTopLevelImage(m) {
            if let r = mediaRect(m), ImageBeside.inBand(picture: r, right: boxRect.maxX, point: p) { return r }
        }
        return nil
    }

    /// The column edge of the caret's table under `p` (view coordinates): the column left of it and its width. A drag of it sets the
    /// column's width (the web's resizable table).
    func tableEdge(at p: CGPoint) -> (col: Int, width: CGFloat)? {
        guard chrome, editor != nil, tableState() != nil else { return nil }
        return TableColumns.hit(rendering.decorations, caret: sel.lo, point: p, insetLeft: textContainerInset.width, layoutWidth: layoutWidth,
                                lineTop: { [self] in lineBox($0)?.top }, slop: 8)
    }

    /// While a column edge is dragged: the table is drawn with the column at `width`; nil ends the preview.
    func previewColumn(_ col: Int, width: CGFloat?) {
        columnPreview = width.map { (col, $0) }
        needsDisplay = true
    }

    /// The drag ended: the width goes to the engine (one undo step).
    func commitColumn(_ col: Int, width: CGFloat, from start: CGFloat) {
        columnPreview = nil
        guard abs(width - start) >= 1 else { needsDisplay = true; return }
        runCommand("setColumnWidth", ["col": col, "width": Double(max(width, TableColumns.minWidth).rounded())])
        needsDisplay = true
    }

    /// Resize the selected image (the web's resize handles): the width, and the height that keeps its shape.
    /// `more` is a later width of the same drag: the engine keeps the whole drag as one undo step.
    func resizeImage(width: CGFloat, aspect: CGFloat, more: Bool) {
        let w = max(width, 80).rounded()
        runCommand("setImageWidth", ["width": w, "height": (w * aspect).rounded(), "more": more])
    }

    func selectMedia(_ m: BoxMedia) {
        guard editor != nil else { return }
        selectByPlatform(lo: m.offset, hi: m.offset + 1)
    }

    /// The box's first picture, where it is drawn (this view's coordinates): a picture box is placed and sized by it
    /// (docs/design/images.md phase B).
    var pictureRect: CGRect? {
        rendering.media.first { $0.kind == .image }.flatMap { mediaRect($0) }
    }

    /// The canvas's picture items ("Float on Page", "Put Back in Text") for the selected picture's menu.
    var onPictureMenu: ((MacBoxView, BoxMedia) -> [NSMenuItem])?

    override func willOpenMenu(_ menu: NSMenu, with event: NSEvent) {
        super.willOpenMenu(menu, with: event)
        guard chrome, editor != nil, isEditable, let m = selectedMedia, m.kind == .image,
              let items = onPictureMenu?(self, m), !items.isEmpty else { return }
        // After the picture's Alt Text item (`menu(for:)`), else first.
        var at = menu.items.firstIndex { $0.action == #selector(_nvEditAlt(_:)) }.map { $0 + 1 } ?? 0
        for item in items {
            menu.insertItem(item, at: at)
            at += 1
        }
    }

    /// A picture arrived (or failed): draw again if this box shows it.
    /// The pictures in the box (their sources), for printing.
    var imageSources: [String] { rendering.media.filter { $0.kind == .image }.map(\.src) }

    @objc private func mediaLoaded(_ note: Notification) {
        guard let src = note.userInfo?["src"] as? String, rendering.media.contains(where: { $0.src == src }) else { return }
        rerender()
    }

    /// The line that starts at `offset`: its top, height and baseline in view coordinates.
    private func lineBox(_ offset: Int) -> BoxLineBox? {
        guard let lm = textLayoutManager, let loc = location(offset), let fragment = lm.textLayoutFragment(for: loc),
              let line = fragment.textLineFragments.first else { return nil }
        let frame = fragment.layoutFragmentFrame
        let bounds = line.typographicBounds
        let top = textContainerInset.height + frame.minY + bounds.minY
        return BoxLineBox(top: top, height: bounds.height, baseline: top + line.glyphOrigin.y)
    }

    /// The bottom of the line holding the character before `offset`, in view coordinates.
    private func lineBottom(_ offset: Int) -> CGFloat? {
        guard let lm = textLayoutManager, let loc = location(max(offset - 1, 0)), let fragment = lm.textLayoutFragment(for: loc),
              let line = fragment.textLineFragments.last else { return nil }
        return textContainerInset.height + fragment.layoutFragmentFrame.minY + line.typographicBounds.maxY
    }

    // MARK: Layout answers (TextKit 2, never the engine)

    private func location(_ offset: Int) -> NSTextLocation? {
        guard let cs = textContentStorage else { return nil }
        return cs.location(cs.documentRange.location, offsetBy: min(max(offset, 0), rendering.string.length))
    }

    private func segments(_ lo: Int, _ hi: Int, type: NSTextLayoutManager.SegmentType) -> [CGRect] {
        guard let lm = textLayoutManager, let a = location(lo), let b = location(hi), let range = NSTextRange(location: a, end: b) else { return [] }
        let inset = textContainerInset
        var rects: [CGRect] = []
        lm.enumerateTextSegments(in: range, type: type, options: [.rangeNotRequired]) { _, frame, _, _ in
            rects.append(frame.offsetBy(dx: inset.width, dy: inset.height))
            return true
        }
        return rects
    }

    /// The caret's rect at `offset` (view coordinates).
    func caretRect(at offset: Int) -> CGRect {
        guard let r = segments(offset, offset, type: .standard).first else {
            return CGRect(x: textContainerInset.width, y: textContainerInset.height, width: 2, height: 20)
        }
        return CGRect(x: r.minX, y: r.minY, width: 2, height: max(r.height, 16))
    }

    // MARK: Other people's carets

    /// The carets and selections of other people in this box (UTF-16 offsets in the box's text, from `LivePage.remoteCursors()`).
    var remoteCursors: [BoxCursor] = [] {
        didSet { if remoteCursors != oldValue { needsDisplay = true } }
    }

    /// Find in page (⌘F): this box's matches (UTF-16 ranges in its text), and the current one, drawn as the browser's find does.
    var findMatches: [NSRange] = [] {
        didSet { if findMatches != oldValue { needsDisplay = true } }
    }
    var findCurrent: NSRange? {
        didSet { if findCurrent != oldValue { needsDisplay = true } }
    }

    /// The text find in page searches (the box's own text, as drawn).
    var findableText: String { text as String }

    private func drawFindMatches() {
        guard !findMatches.isEmpty else { return }
        for m in findMatches {
            let current = m == findCurrent
            NSColor.systemYellow.withAlphaComponent(current ? 0.85 : 0.35).setFill()
            for r in segments(m.location, m.location + m.length, type: .highlight) { platformFill(r) }
        }
    }

    private func drawRemoteTint() {
        for c in remoteCursors where c.anchor != c.head {
            RemoteCursorPaint.tint(c.color, rects: segments(Int(min(c.anchor, c.head)), Int(max(c.anchor, c.head)), type: .selection))
        }
    }

    private func drawRemoteCarets() {
        for c in remoteCursors {
            RemoteCursorPaint.caret(name: c.name, color: c.color, caret: caretRect(at: Int(c.head)), bounds: bounds)
        }
    }

    /// Our own selection as the engine has it (anchor and head, view offsets), for the others' screens; nil without an editor.
    var viewSelectionNow: (anchor: UInt32, head: UInt32)? {
        guard let editor else { return nil }
        let r = editor.session.viewSelection()
        return (r.anchor, r.head)
    }

    /// The character offset nearest `point` (view coordinates).
    func closestOffset(to point: CGPoint) -> Int {
        let len = text.length
        guard let lm = textLayoutManager, let cs = textContentStorage else { return len }
        let p = CGPoint(x: point.x - textContainerInset.width, y: point.y - textContainerInset.height)
        if p.y < 0 { return 0 }
        if p.y > lm.usageBoundsForTextContainer.maxY { return len }
        // TextKit's hit test, kept on the clicked row (right of its end: that end), never the next line's start.
        let selections = lm.textSelectionNavigation.textSelections(
            interactingAt: p, inContainerAt: lm.documentRange.location,
            anchors: [], modifiers: [], selecting: false, bounds: .zero)
        let hit = selections.first?.textRanges.first.map { cs.offset(from: cs.documentRange.location, to: $0.location) }
        return LineHit.offset(at: p, hit: hit, layout: lm, storage: cs, text: text)
    }

    /// The selected text's bounds in this view's coordinates; nil for a caret (the floating toolbar).
    var selectionBounds: CGRect? {
        guard editor != nil, marked == nil, sel.hi > sel.lo else { return nil }
        let rects = segments(sel.lo, sel.hi, type: .selection)
        guard let first = rects.first else { return nil }
        return rects.reduce(first) { $0.union($1) }
    }

    /// What the canvas keeps in view now: the focused task title's field while a title is typed in (the box's own selection
    /// stays where it was left, often the box's end), else the caret (`CaretFollow`).
    var caretNow: CGRect {
        let title = titleField.flatMap { $0.currentEditor() != nil ? $0.frame : nil }
        return CaretFollow.target(caret: caretRect(at: sel.hi), focusedTitle: title)
    }

    /// NSTextView scrolls its selection into view itself (after the text is set again, its selection is briefly at the end):
    /// the canvas follows the caret instead (`keepCaretVisible`), so a long box is never scrolled to its bottom.
    override func scrollRangeToVisible(_ range: NSRange) {
        if editor == nil { super.scrollRangeToVisible(range) }
    }

    // MARK: Hit tests

    private var foldHits: [(rect: CGRect, id: String)] = []
    private let foldOverlay = FoldArrowsView()

    /// The fold arrows of task lines with notes or subtasks, in the gutter left of each task's circle: right when folded,
    /// down when open. Worked out after every layout (not in `draw`, which TextKit 2 may skip for the gutter) and drawn by
    /// an overlay view on top of the text, so they always show and their click targets are always current.
    private func syncFolds() {
        var arrows: [(point: CGPoint, collapsed: Bool)] = []
        foldHits = []
        let left = textContainerInset.width
        for m in rendering.markers {
            guard case let .fold(collapsed, id) = m.kind, let line = lineBox(m.offset) else { continue }
            let x = left + m.x - 21
            arrows.append((CGPoint(x: x, y: line.top + 21), collapsed))
            foldHits.append((CGRect(x: x - 6, y: line.top + 11, width: 20, height: 34), id))
        }
        if foldOverlay.superview !== self || subviews.last !== foldOverlay {
            foldOverlay.removeFromSuperview()
            addSubview(foldOverlay)
        }
        foldOverlay.frame = bounds
        foldOverlay.autoresizingMask = [.width, .height]
        foldOverlay.color = palette.textMuted
        foldOverlay.arrows = arrows
        foldOverlay.arrowRects = { [weak self] in
            guard let self, !self.inSelectMode else { return [] }
            return self.controlRects()
        }
        foldOverlay.handRects = { [weak self] in
            guard let self, !self.inSelectMode else { return [] }
            return self.circleRects()
        }
        foldOverlay.needsDisplay = true
        // The controls moved with the layout: their arrow-cursor rects (`resetCursorRects`, here and on the overlay) follow.
        window?.invalidateCursorRects(for: self)
        window?.invalidateCursorRects(for: foldOverlay)
    }

    /// The task whose fold arrow is at `p` (view coordinates).
    func foldTask(at p: CGPoint) -> String? { foldHits.first { $0.rect.contains(p) }?.id }

    /// Only the box (and its bar while edited, and fold arrows) takes the mouse: the gutters belong to the canvas.
    override func hitTest(_ point: NSPoint) -> NSView? {
        let p = convert(point, from: superview)
        var live = boxRect
        if chrome { live = live.union(CGRect(x: boxRect.minX, y: 0, width: boxRect.width, height: Self.gutterTop + 8)) }
        if live.contains(p) || (bounds.contains(p) && resizeHandle(at: p) != nil) || foldHits.contains(where: { $0.rect.contains(p) }) || taskChip(at: p) != nil { return super.hitTest(point) }
        return nil
    }

    /// Wait for the press `down` to end: true when the mouse came up without moving more than a few points (a click).
    private func releasedWithoutDrag(from down: NSEvent) -> Bool {
        guard let window else { return false }
        let start = down.locationInWindow
        while let e = window.nextEvent(matching: [.leftMouseUp, .leftMouseDragged]) {
            if e.type == .leftMouseUp { return true }
            if hypot(e.locationInWindow.x - start.x, e.locationInWindow.y - start.y) > 3 {
                // A drag: give the press back to the text view so it selects from where the press began.
                window.postEvent(e, atStart: true)
                return false
            }
        }
        return false
    }

    /// The window is dragged by its background (MacRoot): a press in a box is the box's, not the window's.
    override var mouseDownCanMoveWindow: Bool { false }

    override func mouseDown(with event: NSEvent) {
        let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
        let picking = flags == [.command] && editor != nil && isEditable
        // A plain press drops the picked lines (Picks.swift).
        if flags.isEmpty { PagePicks.clearAll(self) }
        if Bdd.on {
            let p = convert(event.locationInWindow, from: nil)
            BddTrace.note("boxDown:\(Int(p.x)),\(Int(p.y))")
        }
        if let onMouseDown, onMouseDown(self, event) { return }
        // A click on a link opens it (Devon: a plain click, not only Cmd-click). A press that drags instead selects as usual; the
        // link's text is edited from a click just before or after it, or right-click > Edit Link… (`routeLinkItems`).
        if flags.isEmpty || flags == [.command], event.clickCount == 1, editor != nil,
           let target = linkTarget(at: convert(event.locationInWindow, from: nil)) {
            if flags == [.command] || releasedWithoutDrag(from: event) {
                PageLinkActions.follow(target)
                return
            }
        }
        if picking, mediaItem(at: convert(event.locationInWindow, from: nil)) == nil, linkTarget(at: convert(event.locationInWindow, from: nil)) == nil {
            pickPress(event)
            return
        }
        // A code block's header: its language opens the language menu, "Copy" copies the code (audit #60).
        if editor != nil, isEditable, flags.isEmpty, codeHeaderClick(at: convert(event.locationInWindow, from: nil)) { return }
        // A click on a picture or file card selects it (a double click opens it); the text view would put a caret beside it.
        if editor != nil, isEditable, let m = mediaItem(at: convert(event.locationInWindow, from: nil)) {
            selectMedia(m)
            if event.clickCount == 2 { MediaHub.shared.open(m) }
            return
        }
        // A press inside the selected text and a drag: the text moves (Option: is copied) where it is dropped, in this box or
        // another (the web's ProseMirror drag, audit #30). A press without a drag puts the caret there.
        if editor != nil, isEditable, flags.isEmpty || flags == [.option], event.clickCount == 1, hasSelection {
            let o = closestOffset(to: convert(event.locationInWindow, from: nil))
            if o >= sel.lo, o < sel.hi, textDrag(from: event) { return }
        }
        // NSTextView's own click places the caret (its hit test, not `closestOffset`): `clickCaret` keeps it on the row.
        clickPoint = event.clickCount == 1 && flags.isEmpty ? convert(event.locationInWindow, from: nil) : nil
        defer { clickPoint = nil }
        super.mouseDown(with: event)
    }

    /// The code block header drawn by `BoxPainter` (language on the left, "Copy" on the right): true when the click hit one.
    private func codeHeaderClick(at p: CGPoint) -> Bool {
        let inset = textContainerInset
        let attrs: [NSAttributedString.Key: Any] = [.font: WebType.ui(12)]
        for d in rendering.decorations {
            guard case let .code(language) = d.kind, d.to > d.from, let first = lineBox(d.from) else { continue }
            let left = inset.width + d.left, right = inset.width + layoutWidth - d.right
            let top = first.top - d.topPad
            guard p.y >= top + 3, p.y <= top + 30 else { continue }
            let labelW = NSAttributedString(string: BoxPainter.codeLabel(language), attributes: attrs).size().width
            let copyW = NSAttributedString(string: "Copy", attributes: attrs).size().width
            if p.x >= right - 20 - copyW, p.x <= right - 8 {
                let lo = min(d.from, text.length), hi = min(d.to, text.length)
                let code = text.substring(with: NSRange(location: lo, length: hi - lo)).replacingOccurrences(of: "\u{FFFC}", with: "")
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(code, forType: .string)
                MediaHub.shared.shell?.say("Code copied")
                return true
            }
            if p.x >= left + 8, p.x <= left + 20 + labelW {
                selectByPlatform(lo: d.from, hi: d.from)
                let menu = NSMenu()
                for l in codeLanguages() {
                    let item = NSMenuItem(title: l.label, action: #selector(_nvSetCodeLanguage(_:)), keyEquivalent: "")
                    item.target = self
                    item.representedObject = l.id
                    item.state = l.id == language ? .on : .off
                    menu.addItem(item)
                }
                menu.popUp(positioning: nil, at: CGPoint(x: left + 8, y: top + 30), in: self)
                return true
            }
        }
        return false
    }

    @objc private func _nvSetCodeLanguage(_ item: NSMenuItem) {
        guard let id = item.representedObject as? String,
              let json = (try? JSONSerialization.data(withJSONObject: ["language": id])).flatMap({ String(data: $0, encoding: .utf8) }) else { return }
        command("setCodeLanguage", json)
    }

    /// Where a plain single click went down (this view's coordinates) while NSTextView tracks it.
    private var clickPoint: CGPoint?

    /// A caret NSTextView sets for a plain click (`o`) kept on the clicked row, and right of the row's end, that end: never
    /// the start of the next line (the offset after the line's break or wrap).
    private func clickCaret(_ o: Int) -> Int {
        guard let c = clickPoint, let lm = textLayoutManager, let cs = textContentStorage else { return o }
        let p = CGPoint(x: c.x - textContainerInset.width, y: c.y - textContainerInset.height)
        guard p.y >= 0, let row = LineHit.row(at: p, layout: lm, storage: cs, text: text) else { return o }
        return p.x >= row.endX ? row.end : LineHit.clamp(o, to: row)
    }

    /// A Cmd press: what was selected is kept as a pick, then the press makes the next selection as usual (a drag, a double
    /// click on a word, a triple click on a line); a plain Cmd-click picks (or unpicks) the line.
    private func pickPress(_ event: NSEvent) {
        let o = closestOffset(to: convert(event.locationInWindow, from: nil))
        PagePicks.commit(self, at: o)
        super.mouseDown(with: event)
        if event.clickCount == 1, !hasSelection { PagePicks.toggleLine(self, at: o) }
    }

    /// The floating views over the canvas (`CanvasCover`, this view's coordinates) when the cursor rects were last set.
    private var coversShown: [CGRect] = []

    /// No cursor rect of the box (NSTextView's own I-beam included) lies under a menu, sheet or popup over the page.
    override func addCursorRect(_ rect: NSRect, cursor: NSCursor) {
        for r in CanvasCover.uncovered(rect, in: self) { super.addCursorRect(r, cursor: cursor) }
    }

    /// A menu, sheet or popup came, moved or went (or the box scrolled under it) since the cursor rects were set: set them again (here and on the overlay).
    private func followCovers() {
        guard let window, CanvasCover.rects(in: self) != coversShown else { return }
        window.invalidateCursorRects(for: self)
        window.invalidateCursorRects(for: foldOverlay)
    }

    override func resetCursorRects() {
        coversShown = CanvasCover.rects(in: self)
        // Selection mode: task lines show the pointing hand (a click picks the line, it doesn't place a caret); the rest of the box
        // keeps the I-beam.
        let bands = inSelectMode ? taskBands() : []
        // The overlay's arrow rects go when selection mode comes on (task lines get the pointing hand) and back when it ends.
        if foldOverlay.shownSelect != inSelectMode { window?.invalidateCursorRects(for: foldOverlay) }
        guard !bands.isEmpty else {
            // The controls drawn into the text are buttons, not text: the arrow. The I-beam goes round them, never under them:
            // AppKit doesn't say which of two overlapping cursor rects wins, and NSTextView's own (`super`, the I-beam over the
            // whole visible rect, gutters and fold arrows included) won on real Macs.
            let visible = visibleRect
            let controls = controlRects().map { $0.intersection(visible) }.filter { !$0.isNull && !$0.isEmpty }
            // A task's circle is a button that ticks on the click: the pointing hand (the web's `cursor: pointer`).
            let circles = circleRects().map { $0.intersection(visible) }.filter { !$0.isNull && !$0.isEmpty }
            let handles = handleRects().map { $0.intersection(visible) }.filter { !$0.isNull && !$0.isEmpty }
            let links = linkRects().map { $0.intersection(visible) }.filter { !$0.isNull && !$0.isEmpty }
            // The move bar (shown on an edited box, and on any box under the pointer): the open hand (the web's `cursor: move`).
            let bar = showsMoveBar ? [moveBarRect.intersection(visible)].filter { !$0.isNull && !$0.isEmpty } : []
            // The shown picture's resize handles: the web's resize pointers.
            let picture = handleImage.flatMap { m in mediaRect(m).map { r in ImageHandle.allCases.map { ($0.hit(in: r, pad: 8).intersection(visible), Self.cursor(for: $0)) } } } ?? []
            let pictureHandles = picture.map { $0.0 }.filter { !$0.isNull && !$0.isEmpty }
            // The gutters of a box on a page that can be edited are the canvas's (the I-beam: a click there starts a box).
            let text = isEditable || resizable ? visible : boxRect.intersection(visible)
            if !text.isNull {
                for r in Self.cursorBands(text, minus: controls + circles + handles + links + bar + pictureHandles) { addCursorRect(r, cursor: .iBeam) }
            }
            for r in Self.cursorBands(visible, minus: circles + handles + links + bar + pictureHandles).flatMap({ band in controls.map { $0.intersection(band) } })
            where !r.isNull && !r.isEmpty { addCursorRect(r, cursor: .arrow) }
            for r in circles { addCursorRect(r, cursor: .pointingHand) }
            for r in links { addCursorRect(r, cursor: .pointingHand) }
            for r in bar { addCursorRect(r, cursor: .openHand) }
            for r in handles { addCursorRect(r, cursor: .resizeLeftRight) }
            for (r, c) in picture where !r.isNull && !r.isEmpty { addCursorRect(r, cursor: c) }
            return
        }
        var y = boxRect.minY
        for b in bands {
            if b.minY > y { addCursorRect(CGRect(x: boxRect.minX, y: y, width: boxRect.width, height: b.minY - y), cursor: .iBeam) }
            addCursorRect(b, cursor: .pointingHand)
            y = max(y, b.maxY)
        }
        if boxRect.maxY > y { addCursorRect(CGRect(x: boxRect.minX, y: y, width: boxRect.width, height: boxRect.maxY - y), cursor: .iBeam) }
    }

    /// The move bar shows: on the box being edited, and on any box under the pointer where the page can be edited (the
    /// web's `.canvas-box:hover .canvas-box-move`; picture boxes too). Not in task selection mode.
    private var showsMoveBar: Bool { !inSelectMode && (chrome || (resizable && !selectedBox)) }

    /// The move bar of an edited box (12 high, 9 above it), view coordinates.
    private var moveBarRect: CGRect {
        let b = boxRect
        return CGRect(x: b.minX - 1, y: b.minY - 9, width: b.width + 2, height: 12)
    }

    /// Page-link pills and addresses: the pointing hand over them, in the box being edited too (a click there opens the
    /// link, `mouseDown`; the I-beam there said it would put the caret in it).
    private func linkRects() -> [CGRect] {
        let str = rendering.string
        guard str.length > 0 else { return [] }
        var out: [CGRect] = []
        let all = NSRange(location: 0, length: str.length)
        str.enumerateAttribute(.nvPageLink, in: all) { v, r, _ in
            if v != nil { out += segments(r.location, r.location + r.length, type: .standard) }
        }
        str.enumerateAttribute(.nvHref, in: all) { v, r, _ in
            if v != nil { out += segments(r.location, r.location + r.length, type: .standard) }
        }
        return out
    }

    /// The Task menu's "Select tasks" (or a long-press selection) is on for this page.
    var inSelectMode: Bool { MediaHub.shared.pageId.map { NoteTasks.shared.selectMode(on: $0) } ?? false }

    /// The rows of the task lines (view coordinates, top to bottom), as `taskLine(at:)` finds them.
    private func taskBands() -> [CGRect] {
        rendering.taskTitles.compactMap { t in lineBox(t.offset).map { CGRect(x: 0, y: $0.top + 11, width: bounds.width, height: 34) } }
            .sorted { $0.minY < $1.minY }
    }

    /// The task circles drawn into the box's text, in view coordinates (`taskCircle(at:)`): the pointing hand over them.
    private func circleRects() -> [CGRect] {
        rendering.taskTitles.compactMap { t in
            lineBox(t.offset).map { CGRect(x: textContainerInset.width + t.x - 26, y: $0.top + 11, width: 24, height: 34) }
        }
    }

    /// The other controls drawn into the box's text, in view coordinates: fold arrows, task chips (date, assignee,
    /// priority, checklist, more…), checklist boxes, pictures and file cards. A click there is a button (MacCanvas's
    /// `onMouseDown`), never a caret, so the pointer over them is the arrow, not the I-beam.
    private func controlRects() -> [CGRect] {
        var rects: [CGRect] = foldHits.map(\.rect)
        let left = textContainerInset.width
        for t in rendering.taskTitles {
            guard let line = lineBox(t.offset) else { continue }
            for c in t.chips { rects.append(CGRect(x: left + t.x - 26 + c.x, y: line.top + 11, width: c.width, height: 34).insetBy(dx: -2, dy: 0)) }
        }
        for m in rendering.markers {
            guard case .checkbox = m.kind, let line = lineBox(m.offset), line.height > 1 else { continue }
            rects.append(CGRect(x: left + m.x - 8 - 15, y: line.top + (line.height - 15) / 2, width: 15, height: 15).insetBy(dx: -3, dy: -3))
        }
        for m in rendering.media { if let r = mediaRect(m) { rects.append(r) } }
        return rects
    }

    /// `region` without `holes`, as rects that don't overlap: the bands between the holes' top and bottom edges, each less
    /// the holes crossing it.
    static func cursorBands(_ region: CGRect, minus holes: [CGRect]) -> [CGRect] {
        guard !region.isEmpty else { return [] }
        let hs = holes.map { $0.intersection(region) }.filter { !$0.isNull && !$0.isEmpty }
        guard !hs.isEmpty else { return [region] }
        let ys = Set(hs.flatMap { [$0.minY, $0.maxY] } + [region.minY, region.maxY]).sorted()
        var out: [CGRect] = []
        for (y0, y1) in zip(ys, ys.dropFirst()) where y1 > y0 {
            let xs = hs.filter { $0.minY < y1 && $0.maxY > y0 }.map { ($0.minX, $0.maxX) }.sorted { $0.0 < $1.0 }
            var x = region.minX
            for (a, b) in xs {
                if a > x { out.append(CGRect(x: x, y: y0, width: a - x, height: y1 - y0)) }
                x = max(x, b)
            }
            if region.maxX > x { out.append(CGRect(x: x, y: y0, width: region.maxX - x, height: y1 - y0)) }
        }
        return out
    }

    /// A drawn control (fold arrow, task circle, chip, checklist box, picture or file card) is at `p` (view coordinates):
    /// the same hit tests the canvas's click handling uses (`MacCanvasView.boxMouseDown`), and the cursor rects.
    private func overControl(_ p: CGPoint) -> Bool {
        foldTask(at: p) != nil || taskCircle(at: p) != nil || taskChip(at: p) != nil || checkbox(at: p) != nil
            || mediaItem(at: p) != nil || controlRects().contains { $0.contains(p) }
    }

    /// The cursor for the pointer at `p` (view coordinates), the same rules as the cursor rects (`resetCursorRects`) and
    /// for every point, so each move sets it and none is left over from the last thing hovered (Devon: the hand stayed over
    /// text after a link, and a link showed the I-beam; NSTextView's own `mouseMoved` only sets the I-beam when it is the
    /// first responder, and never the hand). In order: the box's width handles, a picture's resize handles, task lines in
    /// selection mode, the move bar (open hand), a task's circle and links (pointing hand: a click ticks or opens), the
    /// other drawn controls (arrow), else the I-beam (over the text, and over the gutters where the canvas's I-beam is).
    func ownCursor(at p: CGPoint) -> NSCursor {
        if let h = resizeHandle(at: p) { return Self.cursor(for: h) }
        if let h = imageHandle(at: p) { return Self.cursor(for: h.handle) }
        let plain: NSCursor = isEditable || resizable || boxRect.contains(p) ? .iBeam : .arrow
        if inSelectMode { return taskLine(at: p) != nil ? .pointingHand : plain }
        if showsMoveBar, moveBarRect.contains(p) { return .openHand }
        if taskCircle(at: p) != nil { return .pointingHand }
        if linkTarget(at: p) != nil { return .pointingHand }
        return overControl(p) ? .arrow : plain
    }

    /// The box's own pointer tracking: mouse moves and cursor updates reach this view whether or not it is the first
    /// responder (NSTextView only tracks its own I-beam, and sends moves to the first responder: the title's field editor
    /// while a task title is edited).
    private var cursorTracking: NSTrackingArea?

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let cursorTracking { removeTrackingArea(cursorTracking) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseMoved, .cursorUpdate, .mouseEnteredAndExited, .activeInActiveApp, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        cursorTracking = area
    }

    override func mouseEntered(with event: NSEvent) {
        hovering = true
        super.mouseEntered(with: event)
    }

    override func mouseExited(with event: NSEvent) {
        hovering = false
        hoveredImage = nil
        super.mouseExited(with: event)
    }

    /// Sets `cursor`, and again once the event is handled: whatever sees the event after the box (NSTextView's own
    /// tracking, the field editor as first responder, the window's cursor rects) may set the I-beam on its way out.
    private func hold(_ cursor: NSCursor) {
        cursor.set()
        DispatchQueue.main.async { [weak self] in
            guard let self, let window = self.window else { return }
            let w = window.mouseLocationOutsideOfEventStream
            let p = self.convert(w, from: nil)
            if self.visibleRect.contains(p), !self.covered(at: w), self.pointerCursor(at: p) === cursor { cursor.set() }
        }
    }

    /// Whether a view over the box takes the mouse at window point `w` (the canvas's row handle beside the line, which sits
    /// in the box's left gutter; another box in front; a drop hint): that view's cursor rects and tracking set the pointer
    /// there, never the box's. Without this every move over the row handle put the box's I-beam back (Mac 1.99.692).
    private func covered(at w: CGPoint) -> Bool {
        guard let s = superview, let i = s.subviews.firstIndex(of: self), i + 1 < s.subviews.count else { return false }
        // `hitTest` takes a point in the view's superview's coordinates: the canvas surface's, for all of them.
        let p = s.convert(w, from: nil)
        for v in s.subviews[(i + 1)...].reversed() where !v.isHidden && v.alphaValue > 0.01 {
            if v.hitTest(p) != nil { return true }
        }
        return false
    }

    /// Under a menu, sheet or popup over the page (`CanvasCover`) the box's tracking still sees the pointer: that view's
    /// cursor (the arrow, the I-beam over its text fields), never the box's. Elsewhere the box's own (`ownCursor`).
    private func pointerCursor(at p: CGPoint) -> NSCursor {
        if let window {
            let w = convert(p, to: nil)
            if CanvasCover.covers(w, in: window) { return CanvasCover.cursor(at: w, in: window) }
        }
        return ownCursor(at: p)
    }

    /// Every move over the box sets its cursor (`ownCursor`), never NSTextView's: the I-beam came back late or not at all
    /// after the hand, and the hand never came over a link in the box being edited. The hovered picture's handles follow.
    override func mouseMoved(with event: NSEvent) {
        followCovers()
        let p = convert(event.locationInWindow, from: nil)
        // As the first responder the box also gets the window's moves elsewhere: those aren't its to set.
        guard visibleRect.contains(p) else {
            hoveredImage = nil
            super.mouseMoved(with: event)
            return
        }
        hovering = true
        // Over the row handle (or another view in front): its pointer, not the box's.
        if covered(at: event.locationInWindow) {
            hoveredImage = nil
            return
        }
        hoveredImage = imageForHandles(at: p)
        hold(pointerCursor(at: p))
        onHover?(self, p)
    }

    override func cursorUpdate(with event: NSEvent) {
        followCovers()
        guard !covered(at: event.locationInWindow) else { return }
        hold(pointerCursor(at: convert(event.locationInWindow, from: nil)))
    }

    /// The pointer moved over the box (this view's coordinates): the canvas shows the row handle beside the line there.
    var onHover: ((MacBoxView, CGPoint) -> Void)?

    /// The link (address or page-link pill) under `point` (this view's coordinates), if any.
    func linkTarget(at point: CGPoint) -> LinkTarget? {
        guard rendering.length > 0 else { return nil }
        let o = closestOffset(to: point)
        for i in [o, o - 1] {
            guard let target = LinkTarget.at(i, in: rendering.string) else { continue }
            if segments(i, i + 1, type: .standard).contains(where: { $0.insetBy(dx: -2, dy: -2).contains(point) }) { return target }
        }
        return nil
    }

    /// The comment thread whose mark is under `point` (this view's coordinates), if any.
    func commentThread(at point: CGPoint) -> String? {
        guard rendering.length > 0 else { return nil }
        let o = closestOffset(to: point)
        let str = rendering.string
        for i in [o, o - 1] where i >= 0 && i < rendering.length {
            guard let id = str.attribute(.nvThread, at: i, effectiveRange: nil) as? String, !id.isEmpty else { continue }
            if segments(i, i + 1, type: .standard).contains(where: { $0.insetBy(dx: -2, dy: -2).contains(point) }) { return id }
        }
        return nil
    }

    /// Does the text carry the mark of this comment thread?
    func hasThread(_ id: String) -> Bool {
        var found = false
        let whole = NSRange(location: 0, length: rendering.string.length)
        rendering.string.enumerateAttribute(.nvThread, in: whole, options: []) { value, _, stop in
            if (value as? String) == id {
                found = true
                stop.pointee = true
            }
        }
        return found
    }

    /// The selected text (the quote of a new comment); "" for a caret.
    var selectedQuote: String {
        guard editor != nil, sel.hi > sel.lo, sel.hi <= text.length else { return "" }
        return text.substring(with: NSRange(location: sel.lo, length: sel.hi - sel.lo)).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Is the caret in a link (for Cmd+K)?
    var caretInLink: Bool {
        let n = rendering.length
        return [sel.lo - 1, sel.lo].contains { $0 >= 0 && $0 < n && rendering.string.attribute(.nvHref, at: $0, effectiveRange: nil) != nil }
    }

    var hasSelection: Bool { sel.hi > sel.lo }

    /// What the link editor opens on: the selection, or the whole link around the caret (which is then selected in the
    /// engine, as the web's `extendMarkRange` does). Nil when not editing.
    func prepareLink() -> (text: String, href: String, rect: CGRect)? {
        guard editor != nil, marked == nil else { return nil }
        let str = rendering.string
        let n = rendering.length
        var lo = sel.lo, hi = sel.hi
        var href = ""
        func hrefAt(_ i: Int, _ r: inout NSRange) -> String? {
            guard i >= 0, i < n else { return nil }
            return str.attribute(.nvHref, at: i, longestEffectiveRange: &r, in: NSRange(location: 0, length: n)) as? String
        }
        var run = NSRange()
        if lo == hi {
            if let h = hrefAt(lo - 1, &run) ?? hrefAt(lo, &run) {
                href = h
                lo = run.location
                hi = run.location + run.length
                selectByPlatform(lo: lo, hi: hi)
            }
        } else if let h = hrefAt(lo, &run) {
            href = h
        }
        let shown = hi > lo ? text.substring(with: NSRange(location: lo, length: hi - lo)) : ""
        let rect = hi > lo ? (selectionBounds ?? caretRect(at: lo)) : caretRect(at: lo)
        return (shown, href, rect)
    }

    // MARK: Task titles (a task line's title has its own field, as on the web)

    private var titleField: TitleTextField?
    private var titleTask: String?
    private lazy var titleDelegate: TitleDelegate = {
        let d = TitleDelegate()
        d.box = self
        return d
    }()

    /// The task whose title is under `p` (view coordinates).
    func titleHit(at p: CGPoint) -> String? {
        for t in rendering.taskTitles {
            guard let line = lineBox(t.offset) else { continue }
            if CGRect(x: textContainerInset.width + t.x, y: line.top + 11, width: max(t.width, 30), height: 34).contains(p) { return t.id }
        }
        return nil
    }

    /// The chip (flag, due date, assignee, Add checklist, checklist count, open) under `p` (view coordinates), and its task:
    /// the row is one picture, so its chips are found here (BoxRender records where it drew them).
    func taskChip(at p: CGPoint) -> (id: String, kind: BoxTaskChip.Kind, rect: CGRect)? {
        for t in rendering.taskTitles {
            guard !t.chips.isEmpty, let line = lineBox(t.offset) else { continue }
            let left = textContainerInset.width + t.x - 26
            for c in t.chips {
                let r = CGRect(x: left + c.x, y: line.top + 11, width: c.width, height: 34)
                if r.insetBy(dx: -2, dy: 0).contains(p) { return (t.id, c.kind, r) }
            }
        }
        return nil
    }

    /// The task whose circle is under `p` (view coordinates): the circle left of the title.
    /// The task line at `p` (view coordinates), anywhere across its row: selection mode picks it.
    func taskLine(at p: CGPoint) -> String? {
        for t in rendering.taskTitles {
            guard let line = lineBox(t.offset) else { continue }
            if CGRect(x: 0, y: line.top + 11, width: bounds.width, height: 34).contains(p) { return t.id }
        }
        return nil
    }

    func currentTaskId() -> String? { editor.flatMap { CurrentTask.of($0.session) } }

    func pasteTaskClipboard() -> Bool { pasteTaskClip() }

    func taskCircle(at p: CGPoint) -> String? {
        for t in rendering.taskTitles {
            guard let line = lineBox(t.offset) else { continue }
            if CGRect(x: textContainerInset.width + t.x - 26, y: line.top + 11, width: 24, height: 34).contains(p) { return t.id }
        }
        return nil
    }

    /// The checklist item whose box is under `p` (view coordinates): its line's offset in the view text (for
    /// `EditorSession.toggleChecked`). The box is drawn, not a control (BoxPainter.marker), so it is found here.
    func checkbox(at p: CGPoint) -> Int? {
        for m in rendering.markers {
            guard case .checkbox = m.kind, let line = lineBox(m.offset), line.height > 1 else { continue }
            let r = CGRect(x: textContainerInset.width + m.x - 8 - 15, y: line.top + (line.height - 15) / 2, width: 15, height: 15)
            if r.insetBy(dx: -3, dy: -3).contains(p) { return m.offset }
        }
        return nil
    }

    /// A click on a task line's title edits the title (its own field, as on the web). Not in selection mode (a click picks the line).
    @discardableResult
    func beginTitleEdit(at p: CGPoint) -> Bool {
        if let page = MediaHub.shared.pageId, NoteTasks.shared.selectMode(on: page) { return false }
        guard editor != nil, let id = titleHit(at: p) else {
            BddTrace.note("titleMiss:\(Int(p.x)),\(Int(p.y))")
            return false
        }
        BddTrace.note("titleHit:\(id)")
        // The caret goes where the title was clicked (`updateTitleField`), in this one click.
        titleClickX = p.x
        runCommand("focusTitle", ["id": id])
        titleClickX = nil
        return true
    }

    /// While a click on a title focuses it: the click's x (view coordinates), where the field's caret goes.
    private var titleClickX: CGFloat?

    /// The task whose title field has the keyboard (the canvas follows it: `CaretFollow.Mark`).
    var focusedTitleId: String? { titleTask }

    private func updateTitleField(_ id: String?) {
        // Selection mode: titles can't be edited (a field taking first responder would select its whole title).
        guard let id, !inSelectMode, let t = rendering.taskTitles.first(where: { $0.id == id }), let line = lineBox(t.offset), editor != nil else {
            removeTitleField()
            return
        }
        let field: TitleTextField
        if let f = titleField {
            field = f
        } else {
            field = TitleTextField()
            field.titleUndo.isEditing = { [weak field] in field?.currentEditor() != nil }
            field.titleUndo.onChange = { [weak self] in self?.titleChanged() }
            field.isBordered = false
            field.isBezeled = false
            field.focusRingType = .none
            field.drawsBackground = true
            field.usesSingleLineMode = true
            field.cell?.isScrollable = true
            field.delegate = titleDelegate
            addSubview(field)
            titleField = field
        }
        field.font = WebType.ui(16)
        field.textColor = palette.text
        field.backgroundColor = palette.bg
        field.placeholderAttributedString = NSAttributedString(string: "Task", attributes: [.foregroundColor: palette.textPlaceholder, .font: WebType.ui(16)])
        // The field's text sits exactly on the title drawn in the row (`TitleFieldCell`): focusing it never moves the text. The
        // field starts `lead` left of the title so the field editor's own padding fits inside it.
        let lead = TitleFieldCell.lead
        field.frame = CGRect(x: textContainerInset.width + t.x - lead, y: line.top + 16, width: max(t.width, 60) + lead, height: 24)
        // A cut line is faded until pasted: its title field too.
        field.alphaValue = decor[id]?.cut == true ? 0.45 : 1
        if titleTask != id {
            titleTask = id
            field.stringValue = editor?.tasks?.title(id: id) ?? ""
            // Another task's title: the typing history was the last one's.
            field.titleUndo.removeAllActions()
        }
        // Cmd+Z and the ribbon's Undo take this title's typing first while it is edited (EditorFocus).
        EditorFocus.shared.titleUndo = field.titleUndo
        let focusing = field.currentEditor() == nil
        if focusing {
            syncing = true
            window?.makeFirstResponder(field)
            syncing = false
        }
        // A field taking first responder selects its whole title: the caret goes where the title was clicked, or (focused by a
        // key: Enter, Backspace on the line below) at the end of the title, as the engine types there.
        if focusing || titleClickX != nil, let editorText = field.currentEditor() {
            let length = (field.stringValue as NSString).length
            let at = titleClickX.map {
                TitleCaret.offset(in: field.stringValue, attributes: [.font: WebType.ui(16)], x: $0 - (textContainerInset.width + t.x), shown: t.width)
            } ?? length
            editorText.selectedRange = NSRange(location: min(at, length), length: 0)
        }
    }

    private func removeTitleField() {
        guard let f = titleField else { return }
        titleField = nil
        titleTask = nil
        f.delegate = nil
        if EditorFocus.shared.titleUndo === f.titleUndo { EditorFocus.shared.titleUndo = nil }
        f.titleUndo.removeAllActions()
        if f.currentEditor() != nil { window?.makeFirstResponder(nil) }
        f.removeFromSuperview()
    }

    fileprivate func titleChanged() {
        guard let id = titleTask, let f = titleField else { return }
        editor?.tasks?.editTitle(id: id, title: f.stringValue)
    }

    fileprivate func titleReturn() {
        flushTitle()
        if let id = titleTask { titleKey("Enter", id) }
    }

    fileprivate func titleEmptyBackspace() {
        guard let id = titleTask else { return }
        flushTitle()
        titleKey("Backspace", id)
    }

    /// Backspace at the start of a named title: a nested task goes one level out (never deleted); at the top level nothing.
    fileprivate func titleBackspaceAtStart() {
        guard let editor, titleTask != nil else { return }
        flushTitle()
        _ = engine(edits: false) { (try? $0.command(name: "titleBackspaceAtStart", argsJson: "")) ?? false }
        editor.edited()
        if editor.session.state().focusTaskId == nil { refocus() }
    }

    fileprivate func titleTab(outdent: Bool) {
        guard let id = titleTask else { return }
        flushTitle()
        titleKey(outdent ? "Shift+Tab" : "Tab", id)
    }

    fileprivate func titleDidEnd() { flushTitle() }

    /// Send a pending title change to the server now.
    private func flushTitle() { editor?.tasks?.flush() }

    /// Stop editing a task title (leaving the box ends the page's editing).
    func endTitleEdit() {
        flushTitle()
        removeTitleField()
    }

    /// A key in the focused title (Enter: the next task or a note line; Backspace in an empty title: a plain line).
    private func titleKey(_ chord: String, _ id: String) {
        guard let editor else { return }
        // Enter adds the new task after a folded task's subtree, or as the first subtask of an open one: the engine
        // needs to know which task lines are folded (that is kept on this device, not in the page).
        if chord == "Enter", let ids = try? JSONSerialization.data(withJSONObject: ["ids": Array(BoxTextRenderer.collapsedTasks)]),
           let json = String(data: ids, encoding: .utf8) {
            _ = try? editor.session.command(name: "setFoldedTasks", argsJson: json)
        }
        _ = engine(edits: false) { Self.key(chord, $0) }
        editor.edited()
        if editor.session.state().focusTaskId == nil { refocus() }
    }

    // MARK: Editing

    /// Make the box editable through `editor` (it stays attached and keeps drawing the session's state after editing ends).
    func attach(_ editor: BoxEditor) {
        self.editor = editor
        shownDocJSON = nil
        reload(invalidateInput: false)
    }

    /// Start or stop taking the keyboard and the mouse as an editor.
    func setActive(_ on: Bool) {
        guard editor != nil || !on else { return }
        isEditable = on
        isSelectable = on
        if on {
            refocus()
        } else if isFocused {
            window?.makeFirstResponder(nil)
        }
        window?.invalidateCursorRects(for: self)
        needsDisplay = true
    }

    /// Take the keyboard (again), keeping the engine's selection.
    func refocus() {
        guard editor != nil, isEditable, let window, !isFocused else { return }
        syncing = true
        window.makeFirstResponder(self)
        syncing = false
        pushSelection()
    }

    override var acceptsFirstResponder: Bool { editor != nil && isEditable }

    override func resignFirstResponder() -> Bool {
        // Losing focus ends an open composition (EDITOR.md 10.2).
        if marked != nil { engine { $0.finishComposition() } }
        let resigned = super.resignFirstResponder()
        // The keyboard went outside the page (Quick Add, a sidebar rename, the task sheet): the Format menu and the ribbon no
        // longer act on this hidden box (audit #9). Its own title field, the link editor or the canvas keep it.
        // Only another text field ends it: a click on the ribbon (its F6 region is focusable, so the click hands the first
        // responder to the SwiftUI hosting view before the button's action runs on mouse-up), the rail or the sidebar must
        // leave the box to the ribbon, or every ribbon button that acts on the box found none and did nothing (Make task, the
        // Task menu, lists, Table, marks…). The ribbon's commands give the box the keyboard back (`MacBoxView.command`).
        if resigned {
            DispatchQueue.main.async { [weak self] in
                guard let self, EditorFocus.shared.box === self else { return }
                if !Self.typingElsewhere(than: self) { return }
                EditorFocus.shared.set(nil)
            }
        }
        return resigned
    }

    /// After `box` gave up the keyboard: a text field outside its page (Quick Add, a sidebar rename, the search, the task sheet)
    /// has it now, so the ribbon and the Format menu should stop acting on the box. False when the keyboard went to the
    /// box's own canvas (its title field, the link editor, another box), to a control that takes no typing (a ribbon button,
    /// the rail, the sidebar's rows), or nowhere.
    static func typingElsewhere(than box: NSView) -> Bool {
        guard let window = box.window, let responder = window.firstResponder as? NSView else { return false }
        var canvas: NSView? = box.superview
        while let c = canvas, !(c is MacCanvasView) { canvas = c.superview }
        if let canvas, responder.isDescendant(of: canvas) { return false }
        if let text = responder as? NSText { return text.isEditable }
        if let field = responder as? NSTextField { return field.isEditable }
        return false
    }

    override func becomeFirstResponder() -> Bool {
        let became = super.becomeFirstResponder()
        // Back in the box being edited (after the focus left the page): the ribbon and Format menu act on it again.
        if became, editor != nil, isEditable, EditorFocus.shared.box !== self { EditorFocus.shared.set(self) }
        return became
    }

    /// Put the caret at `point` (view coordinates), as a click does.
    func placeCaret(at point: CGPoint) {
        guard editor != nil else { return }
        if let m = mediaItem(at: point) {
            selectMedia(m)
            return
        }
        let o = closestOffset(to: point)
        selectByPlatform(lo: o, hi: o)
    }

    // MARK: Moving blocks

    /// The line the caret is on (box view coordinates), where the block handle sits.
    var caretLineRect: CGRect? { editor == nil ? nil : caretRect(at: sel.hi) }
    /// Where the caret is, as a view offset: any offset in the block names the block.
    var caretOffset: Int { sel.hi }
    /// The view offset closest to `point` (view coordinates).
    func offset(at point: CGPoint) -> Int { closestOffset(to: point) }
    /// The line at a view offset (view coordinates).
    func lineRect(at offset: Int) -> CGRect { caretRect(at: offset) }

    /// The right end of the drawn text near `p` (view coordinates): the furthest row end on the rows at `p.y` and 14 pt
    /// above and below it. Nil when no row is there (above the text, between paragraphs, below the last line).
    func textEndX(near p: CGPoint) -> CGFloat? {
        guard let lm = textLayoutManager, let cs = textContentStorage else { return nil }
        let inset = textContainerInset
        var end: CGFloat?
        for dy: CGFloat in [-14, 0, 14] {
            let q = CGPoint(x: p.x - inset.width, y: p.y + dy - inset.height)
            guard q.y >= 0, let row = LineHit.row(at: q, layout: lm, storage: cs, text: text) else { continue }
            end = max(end ?? 0, row.endX + inset.width)
        }
        return end
    }

    /// Where a line dragged from `from` lands for the pointer at `p` (this view's coordinates), by the shared rules
    /// (`LineDrop`). Nil: no drop here.
    func lineDropTarget(from: Int, at p: CGPoint) -> LineDropTarget? {
        guard let session = editor?.session else { return nil }
        return LineDrop.target(session, from: from, at: p) { lineRect(at: $0) }
    }

    /// Drop the dragged line there (`EditorSession.lineDrop`); one undo step. False: nothing moved.
    func lineDrop(_ t: LineDropTarget) -> Bool {
        engine { $0.lineDrop(from: UInt32(t.from), above: t.above, below: t.below, spot: t.spot) } ?? false
    }

    /// Move the block at `from` before or after the block at `to` (`EditorSession.moveBlock`); one undo step. False: nothing moved.
    func moveBlock(from: Int, to: Int, after: Bool) -> Bool {
        engine { $0.moveBlock(from: UInt32(from), to: UInt32(to), after: after) } ?? false
    }

    /// The block at `offset` taken out of this box with its nested lines (`EditorSession.takeBlock`); one undo step. Nil: nothing taken.
    func takeBlock(at offset: Int) -> BlockSlice? {
        engine { $0.takeBlock(offset: UInt32(offset)) } ?? nil
    }

    /// The blocks of the picked lines taken out of this box (`EditorSession.takePicks`); one undo step. Nil: nothing picked.
    func takePicks() -> BlockSlice? {
        engine { $0.takePicks() } ?? nil
    }

    /// Put a slice before or after the block at `offset` (`EditorSession.insertBlockAt`); one undo step. False: refused.
    func insertBlock(_ slice: BlockSlice, at offset: Int, after: Bool) -> Bool {
        engine { (try? $0.insertBlockAt(offset: UInt32(offset), slice: slice, after: after)) ?? false } ?? false
    }

    /// Undo this box's newest change: a block taken for a drop that was then refused.
    func undoEdit() {
        _ = engine(edits: false) { $0.undo() }
    }

    // MARK: Line picks (Picks.swift)

    var pickSession: EditorSession? { editor?.session }

    var pickPeers: [PickBox] {
        let boxes = (superview?.subviews ?? []).compactMap { $0 as? MacBoxView }.filter { $0.editor != nil }
        return boxes.sorted { ($0.frame.minY, $0.frame.minX) < ($1.frame.minY, $1.frame.minX) }
    }

    @discardableResult
    func pickRun(edits: Bool, _ work: (EditorSession) -> Bool) -> Bool {
        let done = engine(fromProtocol: false, edits: edits, work) ?? false
        needsDisplay = true
        return done
    }

    /// The picked lines tinted like a selection (the web's `.is-range-picked`: the accent at 28 %).
    private func drawPicks() {
        let ranges = PagePicks.ranges(self)
        if ranges.isEmpty { return }
        palette.accent.withAlphaComponent(0.28).setFill()
        for r in ranges {
            for rect in segments(r.lo, r.hi, type: .selection) { NSBezierPath(rect: rect).fill() }
        }
    }

    /// Put the caret at a view offset of the text (the outline's "go to this heading").
    func placeCaret(offset: Int) {
        guard editor != nil else { return }
        selectByPlatform(lo: offset, hi: offset)
    }

    /// Put the caret at the end of the box.
    func placeCaretAtEnd() {
        selectByPlatform(lo: text.length, hi: text.length)
    }

    /// Someone else changed the page: the session already merged it; draw it.
    func remoteChanged() {
        reload(invalidateInput: true)
    }

    /// Run an engine call, then show the session's state. Calls the input protocol makes (`fromProtocol`) don't tell the
    /// input context; everything else (menu commands, undo, remote changes, keys) does (EDITOR.md 10.2).
    @discardableResult
    private func engine<T>(fromProtocol: Bool = false, edits: Bool = true, _ work: (EditorSession) -> T) -> T? {
        guard let editor else { return nil }
        let result = work(editor.session)
        if edits { editor.edited() }
        reload(invalidateInput: !fromProtocol)
        return result
    }

    private func runCommand(_ name: String, _ args: [String: Any]) {
        let json = (try? JSONSerialization.data(withJSONObject: args)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        command(name, json)
    }

    /// Read the session's state: text, selection, composition; draw again if the tree changed.
    private func reload(invalidateInput: Bool) {
        guard let editor else { return }
        let s = editor.session
        let state = s.state()
        text = s.textForView() as NSString
        let len = text.length
        func off(_ p: UInt32) -> Int { min(Int(s.posToViewOffset(pos: p)), len) }
        switch state.selection {
        case let .text(anchor, head):
            let a = off(anchor), h = off(head)
            sel = (lo: min(a, h), hi: max(a, h))
        case let .node(pos):
            let o = off(pos)
            sel = (lo: o, hi: min(o + 1, len))
        case .all:
            sel = (lo: 0, hi: len)
        }
        marked = state.composing.map { (lo: off($0.from), hi: off($0.to)) }
        suggestion = state.suggestion
        if state.docJson != shownDocJSON || marked != nil {
            shownDocJSON = marked == nil ? state.docJson : nil
            if let doc = BoxNode.document(json: state.docJson) {
                var r = renderer.render(doc)
                // Tab, moves and drags go past the completed tasks hidden here.
                s.setHiddenTasks(ids: r.hiddenTasks)
                if r.length != len {
                    // Never expected (the renderer walks the tree as the engine does); stay usable.
                    r = BoxRendering(string: NSAttributedString(string: (text as String) + "\u{200B}", attributes: [.font: NSFont.systemFont(ofSize: 16)]),
                                     markers: [], decorations: [], length: len, topMargin: 0)
                }
                if let m = marked, m.hi > m.lo, m.hi <= r.string.length {
                    let u = NSMutableAttributedString(attributedString: r.string)
                    u.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: NSRange(location: m.lo, length: m.hi - m.lo))
                    u.addAttribute(.underlineColor, value: palette.text, range: NSRange(location: m.lo, length: m.hi - m.lo))
                    r = BoxRendering(string: u, markers: r.markers, decorations: r.decorations, length: r.length, topMargin: r.topMargin,
                                     bottomMargin: r.bottomMargin, taskTitles: r.taskTitles, blank: r.blank)
                }
                apply(r)
            }
        }
        pushSelection()
        if chrome { updateTitleField(state.focusTaskId) }
        updateSuggestion()
        if invalidateInput { inputContext?.invalidateCharacterCoordinates() }
        onCaretChange?(self)
    }

    /// Show the engine's selection in the text view.
    private func pushSelection() {
        // While composing, the input method owns the text view's selection (moving it would discard the marked text).
        guard marked == nil else { return }
        let want = NSRange(location: sel.lo, length: sel.hi - sel.lo)
        guard selectedRanges.first?.rangeValue != want else { return }
        syncing = true
        super.setSelectedRanges([NSValue(range: want)], affinity: .downstream, stillSelecting: false)
        syncing = false
    }

    // MARK: Selection (NSTextView's layout-aware moves, sent to the engine)

    override func setSelectedRanges(_ ranges: [NSValue], affinity: NSSelectionAffinity, stillSelecting stillSelectingFlag: Bool) {
        var ranges = ranges
        if !syncing, ranges.count == 1, let r = ranges.first?.rangeValue, r.location != NSNotFound, r.length == 0, clickPoint != nil {
            ranges = [NSValue(range: NSRange(location: clickCaret(r.location), length: 0))]
        }
        super.setSelectedRanges(ranges, affinity: affinity, stillSelecting: stillSelectingFlag)
        guard !syncing, !stillSelectingFlag, editor != nil, let r = ranges.first?.rangeValue, r.location != NSNotFound else { return }
        let lo = r.location, hi = r.location + r.length
        guard lo != sel.lo || hi != sel.hi else { return }
        selectByPlatform(lo: lo, hi: hi)
    }

    /// The platform set the selection (clicks, arrows, word moves, the IME).
    private func selectByPlatform(lo a: Int, hi b: Int) {
        let len = text.length
        let lo = min(max(a, 0), len), hi = min(max(b, 0), len)
        engine(fromProtocol: true, edits: false) { s in
            if hi == lo + 1, isObjectLine(lo) {
                s.selectNode(pos: s.viewOffsetToPos(offset: UInt32(lo)))
            } else {
                s.setSelection(anchor: s.viewOffsetToPos(offset: UInt32(lo)), head: s.viewOffsetToPos(offset: UInt32(hi)))
            }
        }
    }

    /// Look mode (CI): select from `lo` to the end of the text through the engine, telling AppKit.
    func lookSelect(from lo: Int) {
        let len = text.length
        selectByPlatform(lo: lo, hi: len)
        pushSelection()
    }

    /// One object line's U+FFFC (a task line, a rule, an image): selecting it selects the node.
    private func isObjectLine(_ o: Int) -> Bool {
        guard o < text.length, text.character(at: o) == 0xFFFC else { return false }
        let before = o == 0 || text.character(at: o - 1) == 0x0A
        let after = o + 1 == text.length || text.character(at: o + 1) == 0x0A
        return before && after
    }

    // MARK: Suggestion menus (`/`, `[[`, `@`)

    private var menuRows: [MenuRow] = []
    private var menuKind = MenuContent.Kind.slash
    private var menuHighlight = 0
    private var menuKey = ""

    private func hideMenu() {
        guard !menuRows.isEmpty || menuKey != "" else { return }
        menuRows = []
        menuKey = ""
        onMenu?(self, nil)
    }

    /// Whether a `[[` or `@` menu with rows is open (their highlight and keys are this view's).
    private var ownMenuOpen: Bool {
        isFocused && suggestion != nil && menuKind != .slash && !menuRows.isEmpty
    }

    private func pageMatches(_ query: String) -> [MenuRow] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        var scored: [(Int, Int, PageChoice)] = []
        for (n, p) in pageChoices.enumerated() {
            let t = (p.title.isEmpty ? "Untitled" : p.title).lowercased()
            let score: Int
            if q.isEmpty { score = 1 } else if t.hasPrefix(q) { score = 0 } else if t.split(separator: " ").contains(where: { $0.hasPrefix(q) }) { score = 1 } else if t.contains(q) { score = 2 } else { score = -1 }
            if score >= 0 { scored.append((score, n, p)) }
        }
        scored.sort { ($0.0, $0.1) < ($1.0, $1.1) }
        return scored.prefix(8).map { MenuRow(id: $0.2.id, title: $0.2.title.isEmpty ? "Untitled" : $0.2.title, detail: $0.2.crumb, icon: "file-text", dot: nil) }
    }

    private func peopleMatches(_ query: String) -> [MenuRow] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let hits = people.filter { q.isEmpty || $0.name.lowercased().contains(q) || $0.email.lowercased().contains(q) }
        return hits.prefix(8).map { MenuRow(id: $0.id, title: $0.name, detail: $0.email, icon: nil, dot: PlatformColor(css: $0.color)) }
    }

    /// The engine's open suggestion menu: slash rows from the engine (it owns the highlight), pages and people from the app
    /// (this view owns their highlight).
    private func updateSuggestion() {
        guard isFocused, editor != nil, let s = suggestion else {
            hideMenu()
            return
        }
        let key = "\(s.trigger)|\(s.query)"
        if key != menuKey { menuKey = key; menuHighlight = 0 }
        let kind: MenuContent.Kind
        var rows: [MenuRow] = []
        var highlighted: Int?
        var empty: String?
        switch s.trigger {
        case .slash:
            kind = .slash
            rows = s.items.map { MenuRow(id: $0.id, title: $0.label, detail: $0.description, icon: $0.icon, dot: nil) }
            highlighted = s.highlighted.map { Int($0) }
        case .pageLink:
            kind = .page
            rows = pageMatches(s.query)
            empty = "Type a page title…"
        case .mention:
            kind = .mention
            rows = peopleMatches(s.query)
            empty = "No matching people"
        }
        if kind != .slash, !rows.isEmpty {
            menuHighlight = min(menuHighlight, rows.count - 1)
            highlighted = menuHighlight
        }
        menuRows = rows
        menuKind = kind
        if kind == .slash && rows.isEmpty {
            onMenu?(self, nil)
            return
        }
        let anchor = caretRect(at: min(Int(s.viewFrom), text.length))
        onMenu?(self, MenuContent(kind: kind, rows: rows, highlighted: highlighted, anchor: anchor, emptyText: empty))
    }

    /// Run row `i` of the open menu.
    func pickMenuRow(_ i: Int) {
        guard menuRows.indices.contains(i) else { return }
        let r = menuRows[i]
        switch menuKind {
        case .slash:
            runCommand("pickSlash", ["title": r.id])
            // The engine only removes the typed "/image"; the open panel is the view's.
            if r.id == "Image" { MediaHub.shared.pick(.image, into: self) }
            if r.id == "File attachment" { MediaHub.shared.pick(.file, into: self) }
            // Link: the app's link editor at the caret, as the web's editLink (audit #23).
            if r.id == "Link" { DispatchQueue.main.async { EditorFocus.shared.openLinkEditor() } }
        case .page: runCommand("pickPage", ["pageId": r.id])
        case .mention: runCommand("pickMention", ["id": r.id, "label": r.title])
        }
    }

    /// Enter or Tab on a slash row the view finishes (Image and File open the panel, Link the link editor): picked here, as a click
    /// does, not by the engine, which only removes the typed "/image" (audit #23). True when picked.
    private func pickViewSlashRow() -> Bool {
        guard menuKind == .slash, marked == nil, let s = suggestion, s.trigger == .slash, let h = s.highlighted.map({ Int($0) }),
              menuRows.indices.contains(h), ["Image", "File attachment", "Link"].contains(menuRows[h].id) else { return false }
        pickMenuRow(h)
        return true
    }

    /// Up and down while a menu is open move its highlight. True when handled.
    private func menuArrow(up: Bool) -> Bool {
        guard isFocused, suggestion != nil, !menuRows.isEmpty, marked == nil else { return false }
        if menuKind == .slash { return sendKey(up ? "ArrowUp" : "ArrowDown") }
        menuHighlight = (menuHighlight + (up ? menuRows.count - 1 : 1)) % menuRows.count
        updateSuggestion()
        return true
    }

    /// The block menu's Add line below: an empty line after the caret's line.
    func addLineBelow() {
        guard editor != nil, isEditable else { return }
        refocus()
        super.doCommand(by: #selector(NSResponder.moveToEndOfParagraph(_:)))
        sendKey("Enter")
    }

    /// The block menu's Delete line: the caret's line goes (picked, then deleted, as a picked line's Backspace).
    func deleteCaretLine() {
        guard editor != nil, isEditable else { return }
        let offset = caretOffset
        PagePicks.clearAll(self)
        PagePicks.toggleLine(self, at: offset)
        _ = PagePicks.handle("Backspace", in: self)
    }

    // MARK: Keys

    /// An engine command; a line Indent puts under a folded task unfolds it, as Tab does.
    private static func run(_ name: String, _ argsJSON: String, _ session: EditorSession) -> Bool {
        let done = (try? session.command(name: name, argsJson: argsJSON)) ?? false
        if done, name == "indent" { BoxTextRenderer.unfoldAround(session) }
        return done
    }

    /// A chord for the engine; a line Tab puts under a folded task unfolds it.
    private static func key(_ chord: String, _ session: EditorSession) -> Bool {
        let used = session.key(chord: chord)
        if used, chord == "Tab" { BoxTextRenderer.unfoldAround(session) }
        return used
    }

    /// A key chord for the engine (EDITOR.md 4 and 10.2). False when the engine didn't use it.
    @discardableResult
    func sendKey(_ chord: String) -> Bool {
        // Undo and redo are the page's, not the engine's own: one history for text, ink and boxes.
        if chord == "Mod+z" { EditorFocus.shared.undo(); return true }
        if chord == "Mod+Shift+z" || chord == "Mod+y" { EditorFocus.shared.redo(); return true }
        if PagePicks.handle(chord, in: self) { return true }
        guard editor != nil else { return false }
        let handled = engine(edits: false) { Self.key(chord, $0) } ?? false
        if handled { PageHistory.shared.refresh() }
        return handled
    }

    override func keyDown(with event: NSEvent) {
        // Option+Shift+Up/Down move the block (the engine's); other Option moves are NSTextView's (words, paragraphs).
        if editor != nil, marked == nil, event.modifierFlags.intersection([.command, .shift, .option, .control]) == [.option, .shift] {
            if event.keyCode == 126, sendKey("Alt+Shift+ArrowUp") { return }
            if event.keyCode == 125, sendKey("Alt+Shift+ArrowDown") { return }
        }
        super.keyDown(with: event)
    }

    /// Command chords the main menu doesn't have go to the engine (Cmd+E code, Cmd+Shift+7 / 8 lists, Cmd+. , Cmd+Return, Cmd+Y).
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        guard editor != nil, isFocused, marked == nil else { return super.performKeyEquivalent(with: event) }
        let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
        guard flags.contains(.command), !flags.contains(.control), !flags.contains(.option) else { return super.performKeyEquivalent(with: event) }
        let key = (event.charactersIgnoringModifiers ?? "").lowercased()
        let shift = flags.contains(.shift)
        var chord: String?
        // The web's editor keys (crates/nv-editor keymap.rs), ahead of the main menu: ⌘1 turns the line into a task here, not
        // Go > Today; ⇧⌘X is kept as a second strikethrough key.
        switch key {
        case "b": chord = shift ? "Mod+Shift+b" : "Mod+b"
        case "i" where !shift: chord = "Mod+i"
        case "u" where !shift: chord = "Mod+u"
        case "s" where shift: chord = "Mod+Shift+s"
        case "x" where shift: chord = "Mod+Shift+s"
        case "h" where shift: chord = "Mod+Shift+h"
        case "e" where !shift: chord = "Mod+e"
        case "y" where !shift: chord = "Mod+y"
        case "." where !shift: chord = "Mod+."
        case "\r" where !shift: chord = "Mod+Enter"
        case "1" where !shift: chord = "Mod+1"
        case "8", "*": chord = shift ? "Mod+Shift+8" : nil
        case "7", "&": chord = shift ? "Mod+Shift+7" : nil
        case "9", "(": chord = shift ? "Mod+Shift+9" : nil
        default: break
        }
        // ⇧⌘V pastes the clipboard's text without its formatting, as on the web (⌥⇧⌘V, Paste and Match Style, does too).
        if key == "v", shift {
            pasteAsPlainText(nil)
            return true
        }
        if let chord, sendKey(chord) { return true }
        // ⌘1 stays the box's even when the engine had nothing to turn into a task: never Go > Today from inside a box.
        if chord == "Mod+1" { return true }
        return super.performKeyEquivalent(with: event)
    }

    /// The Mac keybindings (`interpretKeyEvents` → selectors): the ones that change text are keys for the engine; caret moves
    /// stay NSTextView's.
    override func doCommand(by selector: Selector) {
        guard editor != nil else {
            super.doCommand(by: selector)
            return
        }
        let flags = NSApp.currentEvent?.modifierFlags ?? []
        switch selector {
        case #selector(NSResponder.insertNewline(_:)):
            if ownMenuOpen && marked == nil { pickMenuRow(menuHighlight); return }
            if !flags.contains(.shift), pickViewSlashRow() { return }
            sendKey(flags.contains(.shift) ? "Shift+Enter" : "Enter")
        case #selector(NSResponder.insertLineBreak(_:)), #selector(NSResponder.insertNewlineIgnoringFieldEditor(_:)):
            sendKey("Shift+Enter")
        case #selector(NSResponder.insertTab(_:)):
            if ownMenuOpen && marked == nil { pickMenuRow(menuHighlight); return }
            if pickViewSlashRow() { return }
            if !sendKey("Tab") { onTabOut?(self, false) }
        case #selector(NSResponder.insertBacktab(_:)):
            if !sendKey("Shift+Tab") { onTabOut?(self, true) }
        case #selector(NSResponder.deleteBackward(_:)), #selector(NSResponder.deleteBackwardByDecomposingPreviousCharacter(_:)):
            sendKey("Backspace")
        case #selector(NSResponder.deleteForward(_:)):
            sendKey("Delete")
        case #selector(NSResponder.deleteWordBackward(_:)):
            // The engine has no word keys: select the word, then delete it, as Cmd+Backspace does (audit #24).
            if !hasSelection { super.doCommand(by: #selector(NSResponder.moveWordBackwardAndModifySelection(_:))) }
            sendKey("Backspace")
        case #selector(NSResponder.deleteWordForward(_:)):
            if !hasSelection { super.doCommand(by: #selector(NSResponder.moveWordForwardAndModifySelection(_:))) }
            sendKey("Backspace")
        case #selector(NSResponder.deleteToBeginningOfLine(_:)), #selector(NSResponder.deleteToBeginningOfParagraph(_:)):
            if !hasSelection { super.doCommand(by: #selector(NSResponder.moveToBeginningOfLineAndModifySelection(_:))) }
            sendKey("Backspace")
        case #selector(NSResponder.deleteToEndOfLine(_:)), #selector(NSResponder.deleteToEndOfParagraph(_:)):
            if !hasSelection { super.doCommand(by: #selector(NSResponder.moveToEndOfLineAndModifySelection(_:))) }
            sendKey("Backspace")
        case #selector(NSResponder.cancelOperation(_:)):
            if PagePicks.handle("Escape", in: self) { return }
            if suggestion != nil {
                if menuKind == .slash { sendKey("Escape") } else { runCommand("dismissSuggestion", [:]) }
            } else if let onEscape {
                onEscape(self)
            } else {
                super.doCommand(by: selector)
            }
        case #selector(NSResponder.moveUp(_:)):
            if !menuArrow(up: true) { super.doCommand(by: selector) }
        case #selector(NSResponder.moveDown(_:)):
            if !menuArrow(up: false) { super.doCommand(by: selector) }
        default:
            super.doCommand(by: selector)
        }
    }

    // MARK: NSTextInputClient (EDITOR.md 10.4)

    override func insertText(_ string: Any, replacementRange: NSRange) {
        guard editor != nil else { return }
        let s = (string as? NSAttributedString)?.string ?? (string as? String) ?? ""
        if marked != nil {
            engine(fromProtocol: true) { $0.commitComposition(text: s) }
            return
        }
        if replacementRange.location != NSNotFound {
            // Press-and-hold accents, the character viewer, reconversion: replace that range.
            replaceRange(replacementRange, with: s)
            return
        }
        engine(fromProtocol: true) { session in
            if s == "\n" || s == "\r" {
                _ = session.key(chord: "Enter")
            } else if s == "\t" {
                _ = Self.key("Tab", session)
            } else if s.contains("\n") {
                for (i, part) in s.components(separatedBy: "\n").enumerated() {
                    if i > 0 { _ = session.key(chord: "Enter") }
                    if !part.isEmpty { session.insertText(text: part) }
                }
            } else {
                session.insertText(text: s)
            }
        }
    }

    override func setMarkedText(_ string: Any, selectedRange: NSRange, replacementRange: NSRange) {
        guard editor != nil else { return }
        let t = (string as? NSAttributedString)?.string ?? (string as? String) ?? ""
        let start = UInt32(max(selectedRange.location, 0))
        let end = UInt32(max(selectedRange.location + selectedRange.length, 0))
        let replace = replacementRange.location != NSNotFound ? replacementRange : nil
        engine(fromProtocol: true, edits: false) { s in
            if marked == nil, let r = replace {
                s.setSelection(anchor: s.viewOffsetToPos(offset: UInt32(r.location)), head: s.viewOffsetToPos(offset: UInt32(r.location + r.length)))
            }
            s.setComposition(text: t, selStart: start, selEnd: end)
        }
    }

    override func unmarkText() {
        guard marked != nil else { return }
        engine(fromProtocol: true) { $0.finishComposition() }
    }

    override func hasMarkedText() -> Bool { marked != nil }

    override func markedRange() -> NSRange {
        guard let m = marked else { return NSRange(location: NSNotFound, length: 0) }
        return NSRange(location: m.lo, length: m.hi - m.lo)
    }

    /// Replace a range of the view's text (spell-check corrections, accents, reconversion).
    private func replaceRange(_ range: NSRange, with replacement: String) {
        let len = text.length
        guard range.location != NSNotFound, range.location <= len else { return }
        let lo = range.location, hi = min(range.location + range.length, len)
        engine(fromProtocol: true) { s in
            let from = s.viewOffsetToPos(offset: UInt32(lo)), to = s.viewOffsetToPos(offset: UInt32(hi))
            if !s.replaceRange(from: from, to: to, text: replacement) {
                // Refused (the range isn't in text): type it over the range instead.
                s.setSelection(anchor: from, head: to)
                if replacement.isEmpty { _ = s.key(chord: "Backspace") } else { s.insertText(text: replacement) }
            }
        }
    }

    /// Anything else that would change the text (a spelling correction, a service, a drop) arrives here first: it goes to the
    /// engine and the text view's own change is refused.
    override func shouldChangeText(in affectedCharRange: NSRange, replacementString: String?) -> Bool {
        guard editor != nil, !syncing else { return false }
        // nil means an attribute-only change (AppKit's Font, Writing Direction, Substitutions items): never an edit of the
        // text. Treating it as "" deleted the selection (audit #1). Formatting goes through the engine.
        guard let replacementString else { return false }
        replaceRange(affectedCharRange, with: replacementString)
        return false
    }

    /// NSTextView registers its own drag types again whenever it turns editable: keep only files and pictures (audit #42), which
    /// the box uploads, so a drop still works after the box has been edited.
    override func updateDragTypeRegistration() {
        unregisterDraggedTypes()
        registerForDraggedTypes(Self.dropTypes)
    }

    /// Files and pictures (uploaded), and text, HTML and web addresses from other apps (pasted where they land, audit #30).
    static let dropTypes: [NSPasteboard.PasteboardType] = [.fileURL, .png, .tiff, .html, .string, .URL]

    /// Text, HTML or a web address dropped on the box: (box, html, plain text, the drop point in the box).
    var onDropText: ((MacBoxView, String, String, CGPoint) -> Void)?

    private func droppedText(_ board: NSPasteboard) -> (html: String, text: String)? {
        let html = board.string(forType: .html) ?? ""
        var text = board.string(forType: .string) ?? ""
        if text.isEmpty, let url = NSURL(from: board) as URL?, !url.isFileURL { text = url.absoluteString }
        return html.isEmpty && text.isEmpty ? nil : (html, text)
    }

    /// Paste dropped text through the engine at the caret (the canvas has put it at the drop point).
    func pasteDropped(html: String, text: String) {
        guard editor != nil, isEditable else { return }
        engine { _ = $0.paste(html: html, text: text) }
    }

    // Files and pictures dropped on the box are uploaded and inserted where they land; text is pasted there (from another app a
    // copy; text dragged from a box moves, `TextMove`).
    private func takesDrop(_ sender: NSDraggingInfo) -> Bool {
        let board = sender.draggingPasteboard
        if onDropMedia != nil, PlatformMedia.hasMedia(board), board.availableType(from: [TextMove.type]) == nil { return true }
        guard onDropText != nil, droppedText(board) != nil else { return false }
        // Into the dragged text itself: nothing to do.
        if board.availableType(from: [TextMove.type]) != nil, let m = TextMove.pending, m.box === self {
            let o = closestOffset(to: convert(sender.draggingLocation, from: nil))
            if o > m.lo, o < m.hi { return false }
        }
        return true
    }
    /// Always shown as a copy (every drag source allows it); a drag of box text still moves it unless Option is held.
    private func dropOperation(_ sender: NSDraggingInfo) -> NSDragOperation { takesDrop(sender) ? .copy : [] }
    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation { dropOperation(sender) }
    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { dropOperation(sender) }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool { takesDrop(sender) }
    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        guard takesDrop(sender) else { return false }
        let board = sender.draggingPasteboard
        if board.availableType(from: [TextMove.type]) != nil || !PlatformMedia.hasMedia(board), let t = droppedText(board) {
            let point = convert(sender.draggingLocation, from: nil)
            // Only a drag that carries the move mark: the text dragged from a box (a stale `pending` from a drop elsewhere is not).
            if board.availableType(from: [TextMove.type]) != nil, let m = TextMove.pending, !NSEvent.modifierFlags.contains(.option), let source = m.box {
                TextMove.pending = nil
                if source === self {
                    // The same box: paste where it lands, then take the text out of its old place (moved along when the paste
                    // went in before it).
                    let lengthBefore = text.length
                    let at = closestOffset(to: point)
                    onDropText?(self, t.html, t.text, point)
                    DispatchQueue.main.async { [weak self] in
                        guard let self else { return }
                        let shift = at <= m.lo ? self.text.length - lengthBefore : 0
                        self.deleteRange(lo: m.lo + shift, hi: m.hi + shift)
                    }
                } else {
                    // Another box: out of the old one first (it still has its editor), then in where it lands.
                    source.deleteRange(lo: m.lo, hi: m.hi)
                    onDropText?(self, t.html, t.text, point)
                }
                return true
            }
            TextMove.pending = nil
            onDropText?(self, t.html, t.text, point)
            return true
        }
        let items = PlatformMedia.pasteboardFiles(sender.draggingPasteboard)
        guard !items.isEmpty else { return false }
        onDropMedia?(self, items, convert(sender.draggingLocation, from: nil))
        return true
    }

    /// Take `lo..<hi` (view offsets) out of the box through the engine, one undo step (a moved text's old place).
    func deleteRange(lo: Int, hi: Int) {
        guard editor != nil, isEditable, hi > lo else { return }
        selectByPlatform(lo: lo, hi: hi)
        _ = engine { $0.key(chord: "Backspace") }
    }

    /// Wait for the press to become a drag (4 pt); then drag the selection out as HTML and text, marked as a move. False: no drag
    /// (the mouse went up first), and the caret goes where it was pressed.
    private func textDrag(from down: NSEvent) -> Bool {
        guard let window else { return false }
        let start = down.locationInWindow
        while let e = window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) {
            if e.type == .leftMouseUp {
                let o = closestOffset(to: convert(e.locationInWindow, from: nil))
                selectByPlatform(lo: o, hi: o)
                return true
            }
            if hypot(e.locationInWindow.x - start.x, e.locationInWindow.y - start.y) >= 4 {
                guard let c = editor?.session.copy(), !c.text.isEmpty else { return false }
                let item = NSPasteboardItem()
                item.setString(c.html, forType: .html)
                item.setString(c.text, forType: .string)
                item.setString("1", forType: TextMove.type)
                TextMove.pending = TextMove(box: self, lo: sel.lo, hi: sel.hi)
                let drag = NSDraggingItem(pasteboardWriter: item)
                let local = convert(start, from: nil)
                drag.setDraggingFrame(CGRect(x: local.x, y: local.y - 10, width: 240, height: 20), contents: TextMove.image(c.text, palette.text))
                beginDraggingSession(with: [drag], event: down, source: self)
                return true
            }
        }
        return false
    }

    // MARK: Clipboard

    // MARK: Task model (TaskModel.swift)

    /// A task-model call on the engine (add subtask, make checklist item, link chips), sent like any edit.
    @discardableResult
    func taskCall<T>(_ work: (EditorSession) -> T) -> T? { engine(fromProtocol: false, work) }

    /// The row of a task line drawn in this box (view coordinates), nil when it isn't drawn here (`TaskFlash`).
    func taskRowRect(_ id: String) -> CGRect? {
        guard let t = rendering.taskTitles.first(where: { $0.id == id }), let line = lineBox(t.offset) else { return nil }
        return CGRect(x: 0, y: line.top + 11, width: bounds.width, height: 34)
    }

    /// The task lines drawn in this box, in order.
    func taskIds() -> [String] { rendering.taskTitles.map(\.id) }

    /// BDD readout (`titleEnds`): just inside the end of each drawn task title's text, as an offset from this view's top-left
    /// corner in window points (the page's zoom is in it). The row is one picture, so XCUITest has no element to aim a click
    /// "at the end of the title" by; the place comes from what was drawn.
    func bddTitleEnds() -> [(id: String, at: CGPoint)] {
        let origin = convert(CGPoint.zero, to: nil)
        return rendering.taskTitles.compactMap { t -> (id: String, at: CGPoint)? in
            guard case let .shown(title, _, _) = tasks[t.id], let line = lineBox(t.offset) else { return nil }
            let text = NSAttributedString(string: title, attributes: [.font: WebType.ui(16)]).size().width
            let x = textContainerInset.width + t.x + max(min(text, t.width) - 3, 1)
            let p = convert(CGPoint(x: x, y: line.top + 11 + 17), to: nil)
            return (id: t.id, at: CGPoint(x: p.x - origin.x, y: origin.y - p.y))
        }
    }

    /// Cmd+X / Cmd+C over task lines on a task-model server: the task clipboard. A cut leaves the lines where they are,
    /// faded, until a paste moves them (Excel-style); a copy pastes as new tasks. False: the plain text clipboard.
    private func clipTaskLines(cut: Bool) -> Bool {
        guard NoteTasks.shared.supported, !PagePicks.active(self), let s = editor?.session, let session = MediaHub.shared.session else { return false }
        let ids = s.selectedTaskIds()
        guard !ids.isEmpty else { return false }
        guard session.clipTasks(cut ? .cut : .copy, ids, fromPage: MediaHub.shared.pageId, fragment: s.selectionJson()) != nil else { return false }
        // The selected text around the task lines is cut now (it is on the task clipboard), or the paste would double it.
        if cut { _ = taskCall { $0.cutAroundTasks() } }
        return true
    }

    /// Cmd+V of a task clipboard: the text around the tasks goes in at the caret, then the server moves (a cut) or copies the
    /// tasks there and the live page brings their lines; "Copy link" pastes chips. False: not a task clipboard.
    func pasteTaskClip() -> Bool {
        guard NoteTasks.shared.supported, let editor, let session = MediaHub.shared.session, let shell = MediaHub.shared.shell,
              let clip = TaskPasteboard.read() else { return false }
        if clip.op != .link, !clip.fragmentWithoutTasks.isEmpty {
            _ = engine(fromProtocol: false) { $0.pasteFragmentJson(json: clip.fragmentWithoutTasks) }
        }
        var to = editor.session.taskPlace()
        if to.parentTaskId == nil {
            if to.pageId == nil { to.pageId = MediaHub.shared.pageId }
            if to.boxId == nil, editor.boxId != "default" { to.boxId = editor.boxId }
        }
        session.pasteTasks(clip, to: to, shell: shell) { [weak self] ids in
            _ = self?.engine(fromProtocol: false) { $0.insertTaskLinks(taskIds: ids) }
        }
        return true
    }

    override func copy(_ sender: Any?) {
        if clipTaskLines(cut: false) { return }
        guard let c = PagePicks.copy(self) ?? editor?.session.copy() else { return }
        Self.put(c)
    }

    override func cut(_ sender: Any?) {
        if clipTaskLines(cut: true) { return }
        guard let c = PagePicks.cut(self) ?? engine(fromProtocol: false, { $0.cut() }) else { return }
        Self.put(c)
    }

    override func paste(_ sender: Any?) {
        if editor != nil, pasteTaskClip() { return }
        let board = NSPasteboard.general
        // Files copied in Finder (their names are on the pasteboard as text too) and pictures with no text are uploaded.
        if editor != nil, PlatformMedia.hasFiles(board) {
            MediaHub.shared.upload(PlatformMedia.pasteboardFiles(board), into: self)
            return
        }
        var html = board.string(forType: .html) ?? ""
        let plain = board.string(forType: .string) ?? ""
        // A picture with no HTML (Safari's Copy Image puts its address beside it): the picture, not the address (audit #62).
        let hasRTF = board.types?.contains(where: { $0 == .rtf || $0 == .rtfd }) ?? false
        if editor != nil, html.isEmpty, !hasRTF, board.data(forType: .tiff) != nil || board.data(forType: .png) != nil {
            MediaHub.shared.upload(PlatformMedia.pasteboardFiles(board), into: self)
            return
        }
        // RTF only (TextEdit, Pages): as HTML, so bold, lists and links come along.
        if html.isEmpty, let rtf = board.data(forType: .rtf) ?? board.data(forType: .rtfd),
           let a = NSAttributedString(rtf: rtf, documentAttributes: nil) ?? NSAttributedString(rtfd: rtf, documentAttributes: nil),
           let data = try? a.data(from: NSRange(location: 0, length: a.length), documentAttributes: [.documentType: NSAttributedString.DocumentType.html]),
           let converted = String(data: data, encoding: .utf8) {
            html = converted
        }
        guard !html.isEmpty || !plain.isEmpty else {
            if editor != nil { MediaHub.shared.upload(PlatformMedia.pasteboardFiles(board), into: self) }
            return
        }
        engine { _ = $0.paste(html: html, text: plain) }
    }

    /// Paste is on for pictures and files too (the text view only knows its own types).
    override func validateMenuItem(_ item: NSMenuItem) -> Bool {
        if item.action == #selector(NSText.paste(_:)), editor != nil, isEditable, PlatformMedia.hasMedia(.general) { return true }
        // Copy and Cut take the picked lines too (Picks.swift).
        if item.action == #selector(NSText.copy(_:)) || item.action == #selector(NSText.cut(_:)), editor != nil, PagePicks.active(self) { return true }
        return super.validateMenuItem(item)
    }

    override func pasteAsPlainText(_ sender: Any?) {
        let plain = NSPasteboard.general.string(forType: .string) ?? ""
        guard !plain.isEmpty else { return }
        engine { _ = $0.paste(html: "", text: plain) }
    }

    override func pasteAsRichText(_ sender: Any?) { paste(sender) }

    override func selectAll(_ sender: Any?) { sendKey("Mod+a") }

    private static func put(_ c: ClipboardData) {
        let board = NSPasteboard.general
        board.clearContents()
        board.setString(c.text, forType: .string)
        if !c.html.isEmpty { board.setString(c.html, forType: .html) }
    }
}

/// A task line's title field. Titles live in the task store, not in the page, so the page's undo (`PageHistory`) never
/// held their typing: the field keeps its own (`TitleUndo`), given to the shared field editor while it edits this field
/// (`undoManagerForTextView:`, asked of the field editor's delegate, which is this field; and the responder chain's
/// `undoManager`, which runs from the field editor to this field).
final class TitleTextField: NSTextField {
    let titleUndo = TitleUndo()

    override class var cellClass: AnyClass? {
        get { TitleFieldCell.self }
        set {}
    }

    override var undoManager: UndoManager? { titleUndo }

    @objc(undoManagerForTextView:)
    func titleUndoManager(for view: NSTextView) -> UndoManager? { titleUndo }
}

/// The task title field's cell: its text lies exactly where BoxRender's task row draws the title (`taskRow`: the title's
/// left edge, the line centred in the 24 pt band the field covers), editing or not, so a click on a title never shifts its
/// text (Devon, Mac 1.99.615: the text moved a little and looked selected). A plain cell puts it at the top of its frame and
/// 2 pt in, and the field editor adds its own line padding.
final class TitleFieldCell: NSTextFieldCell {
    /// How far left of the title the field starts (MacBoxView.updateTitleField): room for the field editor's line padding.
    static let lead: CGFloat = 4

    /// Where the title's text goes in a frame `r` (the field's bounds).
    private func textRect(_ r: NSRect) -> NSRect {
        let height = (font ?? WebType.ui(16)).lineHeight
        return NSRect(x: r.minX + Self.lead, y: r.minY + (r.height - height) / 2, width: max(r.width - Self.lead, 1), height: height)
    }

    /// The field editor's frame: the text rect less the editor's line padding on the left, so its glyphs start where the
    /// drawn title's do.
    private func editorRect(_ r: NSRect, _ text: NSText) -> NSRect {
        let pad = (text as? NSTextView)?.textContainer?.lineFragmentPadding ?? 0
        let t = textRect(r)
        return NSRect(x: t.minX - pad, y: t.minY, width: t.width + pad, height: t.height)
    }

    /// What AppKit lays the field editor out in when it does so itself: the text rect less the field editor's usual 2 pt line
    /// padding (`editorRect` uses the editor's actual padding).
    override func drawingRect(forBounds rect: NSRect) -> NSRect {
        let t = textRect(rect)
        return NSRect(x: t.minX - 2, y: t.minY, width: t.width + 2, height: t.height)
    }

    override func titleRect(forBounds rect: NSRect) -> NSRect { drawingRect(forBounds: rect) }

    override func edit(withFrame rect: NSRect, in controlView: NSView, editor textObj: NSText, delegate: Any?, event: NSEvent?) {
        super.edit(withFrame: editorRect(rect, textObj), in: controlView, editor: textObj, delegate: delegate, event: event)
    }

    override func select(withFrame rect: NSRect, in controlView: NSView, editor textObj: NSText, delegate: Any?, start selStart: Int, length selLength: Int) {
        super.select(withFrame: editorRect(rect, textObj), in: controlView, editor: textObj, delegate: delegate, start: selStart, length: selLength)
    }

    override func drawInterior(withFrame cellFrame: NSRect, in controlView: NSView) {
        // While the field editor shows the text, it draws it.
        if (controlView as? NSTextField)?.currentEditor() != nil { return }
        let r = textRect(cellFrame)
        if stringValue.isEmpty {
            placeholderAttributedString?.draw(with: r, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
        } else {
            attributedStringValue.draw(with: r, options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
        }
    }
}

/// The task title field's delegate: Return goes to the engine (the next task or a note line), Backspace in an empty title too.
private final class TitleDelegate: NSObject, NSTextFieldDelegate {
    weak var box: MacBoxView?

    func controlTextDidChange(_ obj: Notification) { box?.titleChanged() }

    func controlTextDidEndEditing(_ obj: Notification) { box?.titleDidEnd() }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy commandSelector: Selector) -> Bool {
        if commandSelector == #selector(NSResponder.insertNewline(_:)) {
            box?.titleReturn()
            return true
        }
        if commandSelector == #selector(NSResponder.deleteBackward(_:)), textView.string.isEmpty {
            box?.titleEmptyBackspace()
            return true
        }
        if commandSelector == #selector(NSResponder.deleteBackward(_:)), textView.selectedRange() == NSRange(location: 0, length: 0) {
            box?.titleBackspaceAtStart()
            return true
        }
        // Tab: a subtask of the task above; Shift+Tab: a task of its own again (the engine sets parent_id).
        if commandSelector == #selector(NSResponder.insertTab(_:)) {
            box?.titleTab(outdent: false)
            return true
        }
        if commandSelector == #selector(NSResponder.insertBacktab(_:)) {
            box?.titleTab(outdent: true)
            return true
        }
        return false
    }
}
extension MacBoxView: PickBox {}

/// Draws the task fold arrows over the box's text (`MacBoxView.syncFolds`); never takes the mouse (the box answers it).
/// As the box's topmost subview (over NSTextView's own text subviews and the title field) it also carries the arrow
/// cursor over the drawn controls, so no I-beam rect lies above them.
private final class FoldArrowsView: NSView {
    var arrows: [(point: CGPoint, collapsed: Bool)] = []
    var color: NSColor = .secondaryLabelColor
    /// The drawn controls, in the box's coordinates (none in selection mode).
    var arrowRects: () -> [CGRect] = { [] }
    /// The task circles (buttons: the pointing hand), in the box's coordinates (none in selection mode).
    var handRects: () -> [CGRect] = { [] }
    /// Selection mode was on when the cursor rects were last set.
    private(set) var shownSelect = false

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func addCursorRect(_ rect: NSRect, cursor: NSCursor) {
        for r in CanvasCover.uncovered(rect, in: self) { super.addCursorRect(r, cursor: cursor) }
    }

    override func resetCursorRects() {
        guard let box = superview as? MacBoxView else { return }
        shownSelect = box.inSelectMode
        let visible = visibleRect
        for r in arrowRects() {
            let local = convert(r, from: box).intersection(visible)
            if !local.isNull, !local.isEmpty { addCursorRect(local, cursor: .arrow) }
        }
        for r in handRects() {
            let local = convert(r, from: box).intersection(visible)
            if !local.isNull, !local.isEmpty { addCursorRect(local, cursor: .pointingHand) }
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        for a in arrows {
            PlatformImage.lucide(a.collapsed ? "chevron-right" : "chevron-down", size: 14, color: color)?.paint(at: a.point)
        }
    }
}

/// Selected text being dragged out of a box (audit #30): where it came from, so the drop can take it out of its old place.
struct TextMove {
    weak var box: MacBoxView?
    let lo: Int
    let hi: Int

    static var pending: TextMove?
    /// Marks a drag of box text (a move inside the app).
    static let type = NSPasteboard.PasteboardType("com.devswartz.notivelo.text-move")

    /// The picture under the pointer while dragging: the start of the text.
    static func image(_ text: String, _ color: NSColor) -> NSImage {
        let line = String(text.replacingOccurrences(of: "\n", with: " ").prefix(40))
        let s = NSAttributedString(string: line, attributes: [.font: WebType.ui(13), .foregroundColor: color.withAlphaComponent(0.7)])
        let size = CGSize(width: min(ceil(s.size().width) + 4, 240), height: 20)
        return NSImage(size: size, flipped: true) { _ in
            s.draw(at: CGPoint(x: 2, y: 2))
            return true
        }
    }
}
