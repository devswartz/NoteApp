import AppKit
import UniformTypeIdentifiers
import NotiveloCore
import PDFKit
import SwiftUI

/// The page on the Mac below its top bar, laid out as the web app's `.page-article` (LOOK.md 4.5) like the iPad's
/// `PageCanvasView`: the title and "Edited …" line, then the canvas surface whose origin is 40 pt in from the note area's left
/// edge, so a box at x = 0 has its text under the title. Boxes are `MacBoxView`s at their saved positions; the box being
/// edited gets the web's chrome (border, grey top bar, right width handle). In an NSScrollView with magnification (pinch, and
/// View ▸ Zoom through `Shell.zoom`). Click a box to edit it through the editor engine (one box at a time); click empty canvas
/// to make a box (or, while editing, to stop). A live page redraws on every change, keeping zoom, scroll position and the caret.
struct MacCanvas: NSViewRepresentable {
    let page: PageSnapshot
    /// Where box editors get the document and send edits; nil: read-only.
    let host: PageEditHost?
    let title: String
    let subline: String
    let palette: Palette
    var decor: [String: TaskDecor] = [:]
    var zoom: Double = 1
    var onZoom: ((Double) -> Void)?
    /// The page's icon (an emoji); whether "Add icon" shows on hover and the row opens the picker (`onIcon`, with the row's
    /// frame in this view); `showAddIcon`: "Add icon" always shows (the look states).
    var icon: String?
    var canEditIcon = false
    var showAddIcon = false
    var onIcon: ((CGRect) -> Void)?
    /// The title is a text field when this is set: (page id, new title), when Return is pressed or the field loses focus.
    var onRename: ((String, String) -> Void)?
    /// A short message for the user (the shell's toast).
    var notify: ((String) -> Void)?
    /// A click on a task's circle on a page line (task id); nil: the page's tasks can't be ticked here.
    var onTaskToggle: ((String) -> Void)?
    /// A click on a task line's chip (flag, due date, assignee, checklist count, open): the task sheet.
    var onTaskChip: ((String, BoxTaskChip.Kind, CGRect) -> Void)?
    /// The ⋯ chip of a task line: its menu, at the chip (window coordinates, top-left origin).
    var onTaskMenu: ((String, CGRect) -> Void)?
    /// False: the page is read only for this person (a viewer), `MacCanvasView.canEdit`.
    var canEdit = true

    func makeNSView(context: Context) -> MacCanvasView {
        MacCanvasView()
    }

    func updateNSView(_ view: MacCanvasView, context: Context) {
        view.notify = notify
        view.onTaskToggle = onTaskToggle
        view.onTaskChip = onTaskChip
        view.onTaskMenu = onTaskMenu
        view.onZoom = onZoom
        view.onIcon = onIcon
        view.onRename = onRename
        view.canEdit = canEdit
        view.setHeader(title: title, subline: subline, palette: palette, icon: icon, canEditIcon: canEditIcon, showAddIcon: showAddIcon)
        view.decor = decor
        view.setZoom(zoom)
        view.show(page, host: host)
    }
}

/// The page surface (the scroll view's document): rule lines or grid, 28 points apart, as the web app draws them (LOOK.md 1.3):
/// a 1 pt line on the last point of every band, the pattern starting 7 pt below the surface origin; and the title.
final class MacSurfaceView: NSView {
    static let rule: CGFloat = 28

    /// No pointer of the page's (resize handles past the boxes) under a menu or sheet over it (`CanvasCover`).
    override func addCursorRect(_ rect: NSRect, cursor: NSCursor) {
        for r in CanvasCover.uncovered(rect, in: self) { super.addCursorRect(r, cursor: cursor) }
    }
    var onMouseDown: ((NSEvent) -> Void)?
    var ruleColor = Palette.light.pageRule
    var title = NSAttributedString()
    var titleRect = CGRect.zero
    var subline = NSAttributedString()
    var sublineRect = CGRect.zero
    /// The row above the title: the page's icon, or "Add icon" (when `showAdd`).
    var iconEmoji: NSAttributedString?
    var iconRect = CGRect.zero
    var addGlyph: NSImage?
    var addLabel: NSAttributedString?
    var showAdd = false
    /// Printing: the page's colour behind the page (nil: plain paper). Never drawn on screen.
    var printFill: NSColor?
    private var rules = "none"
    private var originY: CGFloat = 0

    override var isFlipped: Bool { true }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    /// The window is dragged by its background (MacRoot): a press on the page is the page's.
    override var mouseDownCanMoveWindow: Bool { false }

    override func mouseDown(with event: NSEvent) { onMouseDown?(event) }

    /// Right-click on empty canvas: the canvas's menu (Paste, New text box here).
    var onMenu: ((NSEvent) -> NSMenu?)?
    override func menu(for event: NSEvent) -> NSMenu? { onMenu?(event) }

    /// The boxes' resize handles where they reach past the box views (right of and below the box): their pointers.
    var handleCursors: (() -> [(CGRect, NSCursor)])?

    /// The page can be edited: empty canvas shows the I-beam (a click there makes a text box; the web's `.can-edit { cursor: text }`).
    var editable: (() -> Bool)?

    override func resetCursorRects() {
        if editable?() ?? false { addCursorRect(bounds, cursor: .iBeam) }
        for (r, c) in handleCursors?() ?? [] { addCursorRect(r, cursor: c) }
    }

    func configure(rules: String, originY: CGFloat) {
        guard rules != self.rules || originY != self.originY else { return }
        self.rules = rules
        self.originY = originY
        needsDisplay = true
    }

    override func draw(_ dirtyRect: NSRect) {
        if let fill = printFill, !NSGraphicsContext.currentContextDrawingToScreen() {
            fill.setFill()
            dirtyRect.fill()
        }
        if rules == "lines" || rules == "grid" {
            ruleColor.setFill()
            let step = Self.rule
            let top = originY + 7
            var y = top + step - 1
            while y < bounds.maxY {
                if y + 1 >= dirtyRect.minY && y <= dirtyRect.maxY { platformFill(CGRect(x: dirtyRect.minX, y: y, width: dirtyRect.width, height: 1)) }
                y += step
            }
            if rules == "grid" {
                var x: CGFloat = 0
                while x < bounds.maxX {
                    if x + 1 >= dirtyRect.minX && x <= dirtyRect.maxX {
                        let from = max(top, dirtyRect.minY)
                        platformFill(CGRect(x: x, y: from, width: 1, height: max(dirtyRect.maxY - from, 0)))
                    }
                    x += step
                }
            }
        }
        subline.draw(with: sublineRect, options: [.usesLineFragmentOrigin], context: nil)
        if let iconEmoji {
            iconEmoji.draw(with: iconRect, options: [.usesLineFragmentOrigin], context: nil)
        } else if showAdd {
            addGlyph?.paint(at: CGPoint(x: iconRect.minX, y: iconRect.minY + 6.5))
            addLabel?.draw(with: CGRect(x: iconRect.minX + 21, y: iconRect.minY + 5, width: 130, height: 18), options: [.usesLineFragmentOrigin], context: nil)
        }
    }
}

final class MacCanvasView: NSView {
    /// The surface origin: 40 pt in (the block-handle gutter), and below the article's top padding
    /// (32), icon row (28 + 4), title (36 × 1.2), sub-line (6 + 18.75 + 22) and the canvas padding (14).
    static let originX: CGFloat = 40
    static let originY: CGFloat = 32 + 28 + 4 + 43.2 + 6 + 18.75 + 22 + 14

    private let scroll = NSScrollView()
    private let surface = MacSurfaceView()
    private var palette = Palette.light
    private var paletteKey = ""
    var decor: [String: TaskDecor] = [:]
    var notify: ((String) -> Void)?
    var onZoom: ((Double) -> Void)?
    /// Ticks or unticks the task whose circle was clicked (nil: circles are not clickable).
    var onTaskToggle: ((String) -> Void)?
    /// Opens the task sheet for a chip on a task line (Add checklist is the canvas's own).
    var onTaskChip: ((String, BoxTaskChip.Kind, CGRect) -> Void)?
    /// The ⋯ chip of a task line: its menu, at the chip (window coordinates, top-left origin).
    var onTaskMenu: ((String, CGRect) -> Void)?
    private var shownID: String?
    private var shownTasks: [String: TaskLine] = [:]
    private var shownTitles: [String: String] = [:]
    private var shownDecor: [String: TaskDecor] = [:]
    private var settings: PageSettings?
    /// PDF printouts: page images under the boxes and the ink (`PrintoutLayer`).
    private let printoutLayer = PrintoutLayer()
    private var boxes: [PageBox] = []
    private var boxViews: [String: MacBoxView] = [:]
    private var editors: [String: BoxEditor] = [:]
    private weak var host: PageEditHost?
    private weak var editing: MacBoxView?
    private var opening: String?
    private var laidOutWidth: CGFloat = 0
    private var geometry: BoxGeometryStore = LocalBoxGeometry()
    private var needsGeometry = true
    private var lastPage: PageSnapshot?
    private var lastCommit = Date.distantPast
    /// The boxes as the page document has them (before local changes).
    private var pageBoxes: [PageBox] = []
    private var dragging = false
    private enum Drag {
        case move(id: String, start: CGPoint, x: Double, y: Double), resize(id: String, start: CGPoint, w: Double)
        /// A resize handle of the selected image (the shape stays: `aspect` is height over width).
        case image(id: String, handle: ImageHandle, start: CGPoint, w: CGFloat, aspect: CGFloat, maxW: CGFloat)
        /// A column edge of the edited box's table (`w` is the column's width when the drag began).
        case column(id: String, col: Int, start: CGPoint, w: CGFloat)
    }

    // Popups over the page (outside the scroll view, so they keep their size when zoomed).
    private var toolbarHost: NSHostingView<AnyView>?
    private var swatchKind: String?
    private var menuHost: NSHostingView<AnyView>?
    private weak var menuOwner: MacBoxView?
    private var linkHost: NSHostingView<AnyView>?

    // Ink: highlighters behind the boxes, pens in front; the mouse and trackpad draw while a pen tool is chosen.
    private let ink = MacInkController()
    private let blockHandle = MacBlockHandle()
    private let dropLine = NSView()
    /// The line drag's indicator extras: the ring at the line's start and the hint at its end (`LineDrop`).
    private let dropRing = NSView()
    private let dropHint = NSTextField(labelWithString: "")
    /// The offset of the block being dragged by its handle (nil: no drag).
    private var blockFrom: Int?
    /// The line the pointer is over in the box being edited (a view offset in it): the row handle shows beside it, as the
    /// web's drag handle follows the hovered block. Nil: beside the caret's line.
    private var blockHover: Int?
    /// The caret the row handle last followed (a caret move puts the handle back beside it).
    private var handleCaret: CaretFollow.Mark?
    private var inkNeeded = true

    // The row above the title: the page's icon, or "Add icon" on hover (src/pages/PageView.tsx `PageIcon`).
    private var icon: String?
    private var canEditIcon = false
    private var forceAddIcon = false
    private var hovering = false
    private var tracking: NSTrackingArea?
    var onIcon: ((CGRect) -> Void)?
    /// The page title: a text field (the web's textarea). (page id, title) go to onRename when it ends editing.
    private let titleField: NSTextField = CoverAwareTextField()
    private var shownTitle = ""
    private var wantedTitle = ""
    private var titleAttrs: [NSAttributedString.Key: Any] = [:]
    var onRename: ((String, String) -> Void)? {
        didSet { titleField.isEditable = onRename != nil }
    }
    /// A page's icon is 56 pt (line 1.1, padding 2) in a row taller than the empty one (28 pt): the title and the page's
    /// origin move down with it.
    private var headerShift: CGFloat { icon.map { $0.isEmpty ? 0 : 56 * 1.1 + 4 - 28 } ?? 0 }
    private var originYNow: CGFloat { Self.originY + headerShift }
    private var lookDone = false

    override var isFlipped: Bool { true }

    override init(frame: NSRect) {
        super.init(frame: frame)
        // The line menu and the note bulk bar reach the boxes through here (TaskModel.swift).
        TaskLineHub.edit = { [weak self] id, work in self?.editTask(id, work) }
        TaskLineHub.pageTaskIds = { [weak self] in self?.boxViews.values.sorted { $0.frame.minY > $1.frame.minY }.flatMap { $0.taskIds() } ?? [] }
        // BDD readout: where each task title's text ends, per box view on the page (`MacBoxView.bddTitleEnds`).
        if Bdd.on {
            BddGeometry.titleEnds = { [weak self] in
                guard let self else { return "" }
                var out: [String] = []
                for view in self.boxViews.values where view.superview != nil && view.window != nil {
                    for end in view.bddTitleEnds() {
                        out.append("\(end.id)~\(view.boxId)~\(Int(end.at.x.rounded()))~\(Int(end.at.y.rounded()))")
                    }
                }
                return out.sorted().joined(separator: "|")
            }
        }
        publishAddBox()
        scroll.hasVerticalScroller = true
        scroll.hasHorizontalScroller = true
        scroll.autohidesScrollers = true
        scroll.drawsBackground = false
        scroll.borderType = .noBorder
        applyZoomMode()
        scroll.documentView = surface
        surface.addSubview(ink.under)
        surface.addSubview(ink.over)
        surface.addSubview(ink.input)
        ink.onInking = { [weak self] in self?.stopEditing() }
        ink.zoom = { [weak self] in self?.scroll.magnification ?? 1 }
        ink.session.pasteImage = { [weak self] p in self?.pasteImageFromInk(at: p) }
        ink.notify = { [weak self] in self?.notify?($0) }
        PageHistory.shared.notify = { [weak self] in self?.notify?($0) }
        PageHistory.shared.beginStep = { [weak self] in self?.beginHistoryStep() }
        scroll.contentView.postsBoundsChangedNotifications = true
        addSubview(scroll)
        titleField.isBordered = false
        titleField.drawsBackground = false
        titleField.focusRingType = .none
        titleField.isEditable = false
        titleField.isSelectable = true
        titleField.usesSingleLineMode = false
        titleField.cell?.wraps = true
        titleField.cell?.isScrollable = false
        titleField.lineBreakMode = .byWordWrapping
        titleField.maximumNumberOfLines = 0
        titleField.delegate = self
        titleField.setAccessibilityIdentifier("page-title")
        surface.addSubview(titleField)
        surface.onMouseDown = { [weak self] event in self?.surfaceMouseDown(event) }
        surface.onMenu = { [weak self] event in self?.surfaceMenu(event) }
        surface.editable = { [weak self] in self?.writeHost != nil }
        surface.handleCursors = { [weak self] in
            guard let self, self.writeHost != nil else { return [] }
            return self.boxViews.values.filter { $0.resizable && !$0.pictureBox && $0.superview != nil }.flatMap { view -> [(CGRect, NSCursor)] in
                let f = view.boxFrame
                return [(CGRect(x: view.frame.maxX, y: f.minY, width: f.maxX + 8 - view.frame.maxX, height: max(f.height - 10, 0)), NSCursor.resizeLeftRight),
                        (CGRect(x: f.maxX - 10, y: f.maxY, width: 18, height: 8), NSCursor.resizeLeftRight),
                        (CGRect(x: view.frame.maxX, y: f.maxY - 10, width: f.maxX + 8 - view.frame.maxX, height: 10), NSCursor.resizeLeftRight)]
            }
        }
        setAccessibilityIdentifier("page-scroll")
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(clipBoundsChanged), name: NSView.boundsDidChangeNotification, object: scroll.contentView)
        center.addObserver(self, selector: #selector(magnified), name: NSScrollView.didEndLiveMagnifyNotification, object: scroll)
        center.addObserver(self, selector: #selector(inkToolChanged), name: InkTool.changed, object: nil)
        center.addObserver(self, selector: #selector(revealRequested(_:)), name: CanvasNav.revealNote, object: nil)
        center.addObserver(self, selector: #selector(taskRevealRequested(_:)), name: TaskFlash.revealNote, object: nil)
        center.addObserver(self, selector: #selector(userScrolled), name: NSScrollView.willStartLiveScrollNotification, object: scroll)
        center.addObserver(self, selector: #selector(commentsChanged), name: CommentsModel.changed, object: nil)
        center.addObserver(self, selector: #selector(fullWidthChanged), name: FullWidth.changed, object: nil)
        center.addObserver(self, selector: #selector(commentUnset(_:)), name: CommentsModel.unset, object: nil)
        center.addObserver(self, selector: #selector(coversChanged), name: CanvasCover.changed, object: nil)
        EditorFocus.shared.onLink = { [weak self] in self?.showLinkEditor() }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit {
        NotificationCenter.default.removeObserver(self)
        if EditorFocus.shared.box == nil { EditorFocus.shared.onLink = nil }
        EditorFocus.shared.withdrawAddBox(self)
    }

    /// A menu, sheet or dialog drawn over the page (SwiftUI, `coversCanvas`) has the mouse there: SwiftUI drawn over this view
    /// doesn't stop AppKit's hit test, so clicks, drags and scrolls on it went through to the text under it. (The canvas's
    /// own popups are its subviews, found first.)
    override func hitTest(_ point: NSPoint) -> NSView? {
        if let window, let superview, CanvasCover.covers(superview.convert(point, to: nil), in: window, outside: self) { return nil }
        return super.hitTest(point)
    }

    private var coversPending = false

    /// A cover came, moved or went: the page's cursor rects are set again (around it), once per turn of the run loop.
    @objc private func coversChanged() {
        guard !coversPending else { return }
        coversPending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.coversPending = false
            guard let window = self.window else { return }
            func reset(_ v: NSView) {
                window.invalidateCursorRects(for: v)
                v.subviews.forEach(reset)
            }
            reset(self)
        }
    }

    override func layout() {
        super.layout()
        scroll.frame = bounds
        relayoutIfWidthChanged()
    }

    /// The part of the surface in view, in surface points.
    private var visible: CGSize {
        let s = scroll.contentView.bounds.size
        return CGSize(width: max(s.width, 1), height: max(s.height, 1))
    }

    @objc private func clipBoundsChanged() {
        relayoutIfWidthChanged()
        loadPrintouts()
        outlineScrolled()
    }

    /// The outline's accented heading follows the scroll (`CanvasNav.scrolled`; 96 pt is the page area's top under the chrome).
    private func outlineScrolled() {
        guard window != nil else { return }
        CanvasNav.shared.scrolled(top: scroll.contentView.bounds.minY + 96) { [weak self] id, offset in
            guard let self, let view = self.boxViews[id] else { return nil }
            let local = offset.map { view.caretRect(at: Int($0)) } ?? view.bounds
            return self.surface.convert(local, from: view).minY
        }
    }

    private func relayoutIfWidthChanged() {
        let w = scroll.contentView.bounds.width
        if abs(w - laidOutWidth) > 0.5 {
            laidOutWidth = w
            relayout()
        }
    }

    // MARK: Zoom

    /// View ▸ Zoom In / Out / Actual Size: the shell's zoom, applied about the middle of what is in view.
    func setZoom(_ z: Double) {
        guard ZoomPolicy.allowsZoom(inking: InkTool.shared.inking) else { return }
        let m = CGFloat(z)
        guard abs(scroll.magnification - m) > 0.004 else { return }
        let vis = scroll.contentView.bounds
        scroll.setMagnification(m, centeredAt: CGPoint(x: vis.midX, y: vis.midY))
        updateToolbar()
    }

    /// Zoom belongs to ink mode: pinch and View ▸ Zoom work only with a pen tool chosen; typing keeps plain scroll and selection, and
    /// leaving ink puts the page back at 100%.
    /// Leaving ink snaps back on its own: an animated return to 100% and the page left-aligned, about the part that was in view.
    @objc private func inkToolChanged() {
        let drawing = InkTool.shared.barOpen
        if drawing != shownDrawing {
            shownDrawing = drawing
            // Drawing mode keeps the page clean: the empty boxes' "Type '/' for commands…" goes and comes back with typing.
            for view in boxViews.values { view.needsDisplay = true }
        }
        let inking = InkTool.shared.inking
        let target = ZoomPolicy.scale(scroll.magnification, inking: inking, mac: true)
        guard !inking, abs(scroll.magnification - target) > 0.004 else {
            if applyZoomMode() { magnified() }
            return
        }
        // No pinch from here on; the 1…1 range is set once the animation has ended (it would clamp it at once).
        scroll.allowsMagnification = false
        let midY = scroll.contentView.bounds.midY
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.25
            ctx.allowsImplicitAnimation = true
            scroll.animator().magnification = target
        }, completionHandler: { [weak self] in
            guard let self else { return }
            self.applyZoomMode()
            let clip = self.scroll.contentView
            let docH = self.scroll.documentView?.frame.height ?? 0
            let y = min(max(0, midY - clip.bounds.height / 2), max(0, docH - clip.bounds.height))
            clip.scroll(to: NSPoint(x: 0, y: y))
            self.scroll.reflectScrolledClipView(clip)
            self.magnified()
        })
    }

    /// Drawing mode as the box views were last drawn for.
    private var shownDrawing = false

    /// The mode's zoom (`ZoomPolicy`): magnification allowed and 0.5…3 in ink mode; while typing not allowed and locked to 1…1
    /// (trackpad pinch, smart zoom and View ▸ Zoom then do nothing). Back to 100% first when leaving ink. True when it reset the zoom.
    @discardableResult
    private func applyZoomMode() -> Bool {
        let inking = InkTool.shared.inking
        let range = ZoomPolicy.range(inking: inking, mac: true)
        let target = ZoomPolicy.scale(scroll.magnification, inking: inking, mac: true)
        var reset = false
        if abs(scroll.magnification - target) > 0.004 {
            let vis = scroll.contentView.bounds
            scroll.setMagnification(target, centeredAt: CGPoint(x: vis.midX, y: vis.midY))
            reset = true
        }
        scroll.minMagnification = range.lowerBound
        scroll.maxMagnification = range.upperBound
        scroll.allowsMagnification = inking
        return reset
    }

    /// A pinch ended: tell the shell (View ▸ Actual Size then goes back from here).
    @objc private func magnified() {
        onZoom?((Double(scroll.magnification) * 100).rounded() / 100)
        updateToolbar()
    }

    // MARK: Showing the page

    /// The title (36/1.2, 700, −0.025 em; "Untitled" in `--border-strong` when empty) and the "Edited …" line (12.5 muted).
    func setHeader(title: String, subline: String, palette: Palette, icon: String?, canEditIcon: Bool, showAddIcon: Bool) {
        let iconChanged = self.icon != icon
        self.icon = icon
        self.canEditIcon = canEditIcon
        forceAddIcon = showAddIcon
        let key = "\(palette.isDark)-\(palette.bg.hashValue)-\(palette.textMuted.hashValue)"
        if key != paletteKey {
            paletteKey = key
            self.palette = palette
            for view in boxViews.values {
                view.palette = palette
                view.rerender()
            }
            surface.ruleColor = palette.pageRule
        }
        let titleSize: CGFloat = 36
        let titleLine = titleSize * 1.2
        let titleFont = WebType.ui(titleSize, 700)
        let style = NSMutableParagraphStyle()
        style.minimumLineHeight = titleLine
        style.maximumLineHeight = titleLine
        let titleAttributes: [NSAttributedString.Key: Any] = [
            .font: titleFont, .kern: -0.025 * titleSize, .paragraphStyle: style,
            .foregroundColor: palette.text,
            .baselineOffset: (titleLine - titleFont.lineHeight) / BoxTextRenderer.baselineDivisor,
        ]
        var hintAttributes = titleAttributes
        hintAttributes[.foregroundColor] = palette.borderStrong
        surface.title = NSAttributedString(string: title.isEmpty ? "Untitled" : title, attributes: title.isEmpty ? hintAttributes : titleAttributes)
        titleAttrs = titleAttributes
        wantedTitle = title
        titleField.font = titleFont
        titleField.textColor = palette.text
        titleField.placeholderAttributedString = NSAttributedString(string: "Untitled", attributes: hintAttributes)
        // What the person is typing is not overwritten by a refresh.
        if titleField.currentEditor() == nil {
            shownTitle = title
            titleField.attributedStringValue = NSAttributedString(string: title, attributes: titleAttributes)
        }
        surface.subline = NSAttributedString(string: subline, attributes: [.font: WebType.ui(12.5), .foregroundColor: palette.textMuted])
        if let icon, !icon.isEmpty {
            let line = NSMutableParagraphStyle()
            line.minimumLineHeight = 56 * 1.1
            line.maximumLineHeight = 56 * 1.1
            surface.iconEmoji = NSAttributedString(string: icon, attributes: [.font: NSFont.systemFont(ofSize: 56), .paragraphStyle: line])
        } else {
            surface.iconEmoji = nil
        }
        surface.addGlyph = PlatformImage.lucide("face-slightly-smiling-plus", size: 15, color: palette.textMuted)
        surface.addLabel = NSAttributedString(string: "Add icon", attributes: [.font: WebType.ui(13, 500), .foregroundColor: palette.textMuted])
        refreshIconRow()
        layoutHeader()
        if iconChanged, shownID != nil { relayout() }
    }

    /// "Add icon" shows while the pointer is over the page (the web's `.page-article:hover .page-icon-add`), or always in the
    /// look states.
    private func refreshIconRow() {
        let noIcon = (icon ?? "").isEmpty
        let show = noIcon && (forceAddIcon || (canEditIcon && hovering))
        if surface.showAdd != show {
            surface.showAdd = show
            surface.needsDisplay = true
        }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }

    override func mouseEntered(with event: NSEvent) {
        hovering = true
        refreshIconRow()
    }

    override func mouseExited(with event: NSEvent) {
        hovering = false
        refreshIconRow()
    }

    private func layoutHeader() {
        let left = Self.originX + MacBoxView.padX
        let width = max(visible.width - left - 40, 100)
        let measured = titleField.attributedStringValue.length > 0 ? titleField.attributedStringValue : surface.title
        let used = measured.boundingRect(with: CGSize(width: width, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin], context: nil).height
        let row = 28 + headerShift
        let hasIcon = !(icon ?? "").isEmpty
        surface.iconRect = CGRect(x: left - (hasIcon ? 4 : 8), y: 32, width: hasIcon ? 240 : 160, height: row)
        surface.titleRect = CGRect(x: left, y: 32 + row + 4, width: width, height: max(ceil(used), 43.2))
        surface.sublineRect = CGRect(x: left, y: surface.titleRect.maxY + 6, width: width, height: 18.75)
        // The field's cell insets its text 2 pt: the frame is 2 pt wider on each side so the text sits where it was drawn.
        titleField.frame = surface.titleRect.insetBy(dx: -2, dy: 0)
        surface.needsDisplay = true
    }

    /// Return in the title moves into the first box (the web's onEnter).
    fileprivate func titleReturned() {
        window?.makeFirstResponder(nil)
        guard writeHost != nil, let first = boxes.min(by: { ($0.y, $0.x) < ($1.y, $1.x) }), let view = boxViews[first.id] else { return }
        beginEditing(view, at: nil)
    }

    /// Focus left the title: save it if it changed.
    fileprivate func titleEnded() {
        let text = titleField.stringValue.replacingOccurrences(of: "\n", with: " ").trimmingCharacters(in: .whitespaces)
        guard let id = shownID, text != shownTitle else { return }
        shownTitle = text
        onRename?(id, text)
    }

    func show(_ page: PageSnapshot, host: PageEditHost?) {
        Self.current = self
        Self.installPasteMonitor()
        if page.id != shownID {
            // A title being typed on the page that closes is saved to that page.
            if titleField.currentEditor() != nil {
                window?.makeFirstResponder(nil)
                shownTitle = wantedTitle
                titleField.attributedStringValue = NSAttributedString(string: wantedTitle, attributes: titleAttrs)
            }
            stopEditing()
            boxViews.values.forEach { $0.removeFromSuperview() }
            boxViews = [:]
            editors = [:]
            pictureIds = []
            shownID = page.id
            needsGeometry = true
            inkNeeded = true
            ink.reset()
            hideToolbar()
            hideMenu()
            scroll.contentView.scroll(to: .zero)
            scroll.reflectScrolledClipView(scroll.contentView)
        }
        if self.host !== host {
            self.host = host
            ink.host = host
            publishAddBox()
            host?.onRemoteChange = { [weak self] in self?.remoteChanged() }
            host?.onCursors = { [weak self] list in self?.setRemoteCursors(list) }
            host?.onSynced = { [weak self] in
                self?.reopenStaleEditors()
                self?.reloadInk()
            }
            needsGeometry = true
            inkNeeded = true
        }
        if needsGeometry {
            needsGeometry = false
            let store: BoxGeometryStore
            if let host, host.savesBoxes { store = LiveBoxGeometry(host: host) } else { store = LocalBoxGeometry() }
            store.onFailure = { [weak self] id, message in self?.boxFailed(id, message) }
            geometry = store
        }
        lastPage = page
        let tasksChanged = page.tasks != shownTasks || page.pageTitles != shownTitles || decor != shownDecor
        // Selection mode came on or went off: editing stops as it starts (no caret, no title field taking the keyboard and
        // selecting its title), and the task lines' cursor changes between the I-beam and the arrow.
        let selectingNow = decor.values.contains { $0.selecting }
        if selectingNow != shownDecor.values.contains(where: { $0.selecting }) {
            if selectingNow, editing != nil { stopEditing(drop: false) }
            if selectingNow, let r = window?.firstResponder as? NSView, r.isDescendant(of: self) { window?.makeFirstResponder(nil) }
            for view in boxViews.values { window?.invalidateCursorRects(for: view) }
        }
        shownTasks = page.tasks
        shownTitles = page.pageTitles
        shownDecor = decor
        settings = page.info.settings
        // Look shots of the page's rule lines and grid (corpus mode can't write page settings).
        if let look = LookData.state, look == "page-grid" || look == "page-lines" {
            settings = PageSettings(color: page.info.settings.color, rules: look == "page-grid" ? "grid" : "lines")
        }
        // -NVRuleLines lines|grid|none (screenshots).
        if let rules = ShotArgs.ruleLines { settings = PageSettings(color: page.info.settings.color, rules: rules) }
        printoutLayer.set(page.printouts, on: surface)
        let shown = page.boxes
        let contentOf = Dictionary(shown.map { ($0.box.id, $0.content) }, uniquingKeysWith: { a, _ in a })
        pageBoxes = shown.map { $0.box }
        let merged = geometry.apply(to: pageBoxes)
        boxes = merged

        var seen = Set<String>()
        for box in merged {
            let id = box.id
            seen.insert(id)
            let view = boxViews[id] ?? makeBoxView(id)
            view.tasks = page.tasks
            view.pageTitles = page.pageTitles
            view.pageChoices = page.pageChoices
            view.people = page.people
            view.decor = decor
            view.ruled = settings?.rules == "lines" || settings?.rules == "grid"
            view.resizable = writeHost != nil
            view.setWidth(width(of: box))
            if view.editor == nil {
                view.show(content: contentOf[id] ?? [])
            }
            if tasksChanged { view.rerender() }
        }
        for (id, view) in boxViews where !seen.contains(id) {
            // The box was deleted (by someone else): stop editing it.
            if view === editing { stopEditing() }
            view.removeFromSuperview()
            boxViews[id] = nil
            editors[id] = nil
        }
        relayout()
        refreshPictureBoxes()
        if inkNeeded {
            inkNeeded = false
            reloadInk()
        }
        runLookIfAsked()
    }

    /// A box's y as stored, or on a page with rule lines or a grid its nearest whole line (as the web draws it, CanvasEditor
    /// `drawn`), so a box placed before the lines were turned on still has its text on them.
    private func storedY(_ box: PageBox) -> CGFloat {
        CGFloat(RuleSnap.y(box.y, rules: settings?.rules))
    }

    /// A box's drawn width: wide boxes span the visible note area minus 40 pt on each side.
    private func width(of box: PageBox) -> CGFloat {
        // A picture box is laid out wide enough for its picture and cut down to it (`pictureFrame`).
        if !box.wide, pictureIds.contains(box.id) { return PictureMoves.layoutWidth }
        // Full width stretches only wide boxes (as on Windows): a box sized by hand keeps its width.
        guard box.wide else { return CGFloat(box.w) }
        let w = scroll.contentView.bounds.width
        let visible = w > 1 ? w : 900
        return max(visible - Self.originX - 40, 120)
    }

    private func makeBoxView(_ id: String) -> MacBoxView {
        let view = MacBoxView(boxId: id)
        view.palette = palette
        view.onHeightChange = { [weak self] box in
            self?.relayout()
            self?.pictureBoxEmptied(box)
        }
        view.onMenu = { [weak self] box, content in self?.showMenu(box, content) }
        view.onContextMenu = { [weak self] box, event in self?.contextMenu(for: box, event: event) }
        view.onPictureMenu = { [weak self] box, m in self?.pictureMenuItems(box, m) ?? [] }
        view.onTabOut = { [weak self] box, back in self?.tabOut(of: box, back: back) }
        view.onMouseDown = { [weak self] box, event in self?.boxMouseDown(box, event) ?? false }
        view.onHover = { [weak self] box, p in self?.blockHovered(box, p) }
        view.onEscape = { [weak self] box in
            guard let self, self.writeHost != nil else { return }
            self.select(box.boxId)
            // An empty box goes when it is left (`removeIfEmpty`): nothing is left to select.
            if self.boxViews[box.boxId] == nil { self.select(nil) }
        }
        view.onDropMedia = { [weak self] box, items, point in
            guard let self, self.writeHost != nil else { return }
            self.beginEditing(box, at: point) { MediaHub.shared.upload(items, into: box) }
        }
        view.onDropText = { [weak self] box, html, text, point in
            guard let self, self.writeHost != nil else { return }
            self.beginEditing(box, at: point) { [weak box] in box?.pasteDropped(html: html, text: text) }
        }
        view.onCaretChange = { [weak self] box in
            guard let self, box === self.editing else { return }
            // Only a caret that moved (or a title that took the keyboard) is followed: ticking a task or a checklist item draws
            // the box again with the caret where it was, and the page keeps its scroll (`CaretFollow.follows`).
            let now = box.viewSelectionNow.map { CaretFollow.Mark(box: box.boxId, anchor: $0.anchor, head: $0.head, title: box.focusedTitleId) }
            if let now, CaretFollow.follows(last: self.followedCaret, now: now) { self.keepCaretVisible(box) }
            self.followedCaret = now
            EditorFocus.shared.refreshTable()
            if let s = box.viewSelectionNow { self.host?.setLocalCursor(boxId: box.boxId, anchor: s.anchor, head: s.head) }
            // Typing or arrowing: the row handle goes back beside the caret's line until the mouse moves again.
            if now != nil, now != self.handleCaret { self.blockHover = nil }
            self.handleCaret = now
            self.updateToolbar()
        }
        boxViews[id] = view
        view.remoteCursors = remoteCursorList.filter { $0.boxId == id }
        surface.addSubview(view)
        return view
    }

    /// Box frames, the surface and the scroll size from the boxes' geometry and their text's height.
    private var relaying = false
    /// Where the keyboard was when the page last followed it (`onCaretChange`).
    private var followedCaret: CaretFollow.Mark?
    /// Each box's drawn y (page coordinates) from the last layout: its stored y, or lower when pushed (`PushDown`).
    private var drawnY: [String: CGFloat] = [:]
    /// The page's picture boxes (core's `pictureBoxIds()`, read after each `show`): drawn without a frame, sized to the picture.
    private var pictureIds: Set<String> = []
    /// Counts the picture-box reads, so only the latest one is kept.
    private var pictureReads = 0

    private func relayout() {
        guard !relaying else { return }
        relaying = true
        defer { relaying = false }
        let ox = Self.originX, oy = originYNow
        var maxX: CGFloat = 0, maxY: CGFloat = 0
        // A wide box squeezed by a narrow window pushes the boxes under it down (view only, `PushDown`).
        var placed: [PushDown.Box] = []
        for box in boxes {
            guard let view = boxViews[box.id] else { continue }
            let w = width(of: box)
            view.setWidth(w)
            placed.append(PushDown.Box(id: box.id, x: CGFloat(box.x), y: storedY(box), w: w, h: view.contentHeight, squeezed: box.wide && w < CGFloat(box.w)))
        }
        drawnY = LookData.state == "page-wide-column-before" ? [:] : PushDown.ys(placed) // the look shot of the old layout
        for box in boxes {
            guard let view = boxViews[box.id] else { continue }
            let w = width(of: box)
            view.setWidth(w)
            view.zOrder = box.z
            view.raised = view === editing
            var f = CGRect(x: ox + CGFloat(box.x), y: oy + (drawnY[box.id] ?? storedY(box)), width: w, height: view.contentHeight)
            view.frame = CGRect(x: f.minX - MacBoxView.gutterLeft, y: f.minY - MacBoxView.gutterTop,
                                width: f.width + MacBoxView.gutterLeft + MacBoxView.gutterRight, height: f.height + MacBoxView.gutterTop)
            // A picture box: the picture's top-left at the box's place, the box as wide and tall as the picture.
            view.resizable = writeHost != nil
            view.pictureBox = pictureIds.contains(box.id)
            if !box.wide, let pf = pictureFrame(view, at: f.origin) {
                view.frame = pf
                f = view.boxFrame
            }
            maxX = max(maxX, f.maxX)
            maxY = max(maxY, f.maxY)
        }
        // Stacking order: higher z in front (the box being edited in front of all).
        surface.sortSubviews({ a, b, _ in
            func key(_ v: NSView) -> Double {
                if let page = v as? PrintoutPageView { return page.sortKey }
                if let chip = v as? PrintoutChip { return chip.sortKey }
                return (v as? MacBoxView)?.sortKey ?? (v as? MacInkView)?.sortKey ?? (v as? MacInkInput)?.sortKey ?? -1
            }
            let ka = key(a), kb = key(b)
            return ka < kb ? .orderedAscending : (ka > kb ? .orderedDescending : .orderedSame)
        }, context: nil)
        if let corner = printoutLayer.layout(origin: CGPoint(x: ox, y: oy)) {
            maxX = max(maxX, corner.x)
            maxY = max(maxY, corner.y)
        }
        PageBottom.y = boxes.isEmpty ? nil : Double(maxY - oy)
        let vis = visible
        let size = CGSize(width: max(maxX + 240, vis.width), height: max(maxY + 320, oy + 320, vis.height))
        if surface.frame.size != size {
            surface.setFrameSize(size)
            surface.needsDisplay = true // the rule lines and grid reach the new edges
        }
        ink.layout(in: surface.bounds, origin: CGPoint(x: ox, y: oy), dark: palette.isDark, accent: palette.accent)
        if let settings { surface.configure(rules: settings.rules, originY: oy) }
        layoutHeader()
        applySelection()
        window?.invalidateCursorRects(for: surface)
        printoutLayer.palette = palette
        loadPrintouts()
    }

    /// Fetch the printed pages near what is on screen, drop the far ones' pictures.
    private func loadPrintouts() {
        guard !printoutLayer.isEmpty else { return }
        printoutLayer.load(visible: scroll.contentView.documentVisibleRect)
    }

    // MARK: Selected box

    /// The box selected as a whole (click its top bar, or right-click it): the accent outline, and Delete, Cmd-C/X/V/D act on it.
    private var selected: String?
    /// Boxes Cmd-clicked besides `selected` (the web's box selection, audit #26): copy, cut, duplicate and delete take them all.
    private var picked: [String] = []
    private var selectedIds: [String] {
        guard let selected else { return [] }
        return picked.filter { $0 != selected && boxViews[$0] != nil } + [selected]
    }

    /// Whether this person may edit the page (the web's `canEdit`): false for a workspace viewer, a View only notebook or a
    /// view-only page share. The page is then read only: no new boxes, no typing, moving, resizing, pasting or deleting (audit #2).
    var canEdit = true {
        didSet {
            guard canEdit != oldValue else { return }
            if !canEdit { stopEditing(); if selected != nil { select(nil) } }
            ink.drawingAllowed = canEdit
            for view in boxViews.values { view.resizable = writeHost != nil }
            publishAddBox()
            window?.invalidateCursorRects(for: surface)
        }
    }
    /// The host for anything that changes the page: nil when the page is read only.
    private var writeHost: PageEditHost? { canEdit ? host : nil }

    override var acceptsFirstResponder: Bool { selected != nil }

    private func applySelection() {
        for (id, view) in boxViews { view.selectedBox = id == selected || (selected != nil && picked.contains(id)) }
    }

    private func select(_ id: String?) {
        if id != nil { stopEditing() }
        picked = []
        selected = id
        applySelection()
        if id != nil {
            hideToolbar()
            window?.makeFirstResponder(self)
        } else if window?.firstResponder === self {
            window?.makeFirstResponder(nil)
        }
    }

    @objc func copy(_ sender: Any?) {
        guard let host, !selectedIds.isEmpty else { return }
        BoxActions.copy(selectedIds, host: host) { [weak self] problem in self?.notify?(problem ?? "Box copied") }
    }

    @objc func cut(_ sender: Any?) {
        guard let host = writeHost, !selectedIds.isEmpty else { return }
        BoxActions.cut(selectedIds, host: host) { [weak self] problem in
            if let problem { self?.notify?(problem) } else { self?.select(nil); self?.notify?("Box cut") }
        }
    }

    @objc func paste(_ sender: Any?) {
        guard let host = writeHost else { return }
        BoxActions.paste(host: host) { [weak self] ids, problem in
            if let problem { self?.notify?(problem); return }
            if let last = ids.last { self?.selected = last; self?.applySelection() }
        }
    }

    @objc func delete(_ sender: Any?) {
        guard let host = writeHost, !selectedIds.isEmpty else { return }
        // The web selects the next box (else the previous one) after a delete (audit #84).
        let next = selected.flatMap { adjacentBox(to: $0, back: false) ?? adjacentBox(to: $0, back: true) }
        BoxActions.delete(selectedIds, host: host) { [weak self] problem, taskIds in
            guard let self else { return }
            if let problem { self.notify?(problem); return }
            self.select(nil)
            BoxActions.sayDeleted(taskIds, fallback: self.notify)
            if let next, self.boxViews[next] != nil { self.select(next) }
        }
    }

    @objc func duplicateBox(_ sender: Any?) {
        guard let host = writeHost, !selectedIds.isEmpty else { return }
        BoxActions.duplicate(selectedIds, host: host) { [weak self] ids, problem in
            if let problem { self?.notify?(problem); return }
            if let last = ids.last { self?.selected = last; self?.applySelection() }
        }
    }

    /// The box menu's Print: the selected box whole (pictures, tables) under the page's title, as Print with a box selected does
    /// (`PrintSelection.swift`); its text on white when the page has no such box yet.
    @objc func printBox(_ sender: Any?) {
        guard let id = selected, let view = boxViews[id] else { return }
        let title = shownTitle
        if let only = lastPage?.only(box: id) {
            notify?("Preparing to print…")
            PagePrinter.pdf(of: only) { [weak self] data in
                if let data { PagePrinter.printPDF(data, title: title) } else { self?.notify?("There is nothing to print yet.") }
            }
            return
        }
        let text = view.shownText.replacingOccurrences(of: "\u{FFFC}", with: "")
        if !PagePrinter.printSelection(title: shownTitle, html: "", text: text) { notify?("There is nothing to print yet.") }
    }

    override func keyDown(with event: NSEvent) {
        guard let id = selected else { super.keyDown(with: event); return }
        let flags = event.modifierFlags.intersection([.command, .shift, .option, .control])
        let shift = flags == .shift
        switch event.keyCode {
        case 51, 117:
            // Delete and forward delete remove the selected box.
            delete(nil)
        case 53:
            // Esc lets the box go (audit #84).
            select(nil)
        case 36 where flags.isEmpty, 76 where flags.isEmpty:
            // Return edits the box again, the caret at the end (the web's Enter on a selected box; audit #25).
            if writeHost != nil, let view = boxViews[id] { beginEditing(view, at: nil) }
        case 48 where flags.isEmpty || shift:
            // Tab and Shift+Tab select the next or previous box in reading order.
            if let next = adjacentBox(to: id, back: shift) { select(next) }
        case 123 where flags.isEmpty || shift, 124 where flags.isEmpty || shift, 125 where flags.isEmpty || shift, 126 where flags.isEmpty || shift:
            nudge(id, key: event.keyCode, fine: shift)
        default:
            super.keyDown(with: event)
        }
    }

    /// The boxes in reading order (top to bottom, then left to right, as drawn).
    private var readingOrder: [String] {
        boxes.sorted { a, b in
            let ya = drawnY[a.id] ?? CGFloat(a.y), yb = drawnY[b.id] ?? CGFloat(b.y)
            return ya != yb ? ya < yb : a.x < b.x
        }.map(\.id)
    }

    /// The box after (or before) `id` in reading order; nil at either end.
    private func adjacentBox(to id: String, back: Bool) -> String? {
        let order = readingOrder
        guard let i = order.firstIndex(of: id) else { return nil }
        let j = back ? i - 1 : i + 1
        return order.indices.contains(j) ? order[j] : nil
    }

    /// The arrows move the selected box 10 pt (Shift: 1 pt; on a ruled page up and down go a whole line), as the web's nudge.
    private func nudge(_ id: String, key: UInt16, fine: Bool) {
        guard writeHost != nil, let b = boxes.first(where: { $0.id == id }) else { return }
        let ruled = settings?.rules == "lines" || settings?.rules == "grid"
        let step = fine ? 1.0 : 10.0
        let vstep = ruled ? RuleSnap.unit : step
        var x = b.x, y = b.y
        switch key {
        case 123: x -= step
        case 124: x += step
        case 125: y += vstep
        default: y -= vstep
        }
        geometry.moveBox(id, x: max(x, 0), y: max(y, 0))
        geometry.commit(id)
        boxes = geometry.apply(to: pageBoxes)
        relayout()
    }

    /// Tab or Shift+Tab the box being typed in didn't use: the next (or previous) box takes the keyboard (audit #25).
    private func tabOut(of box: MacBoxView, back: Bool) {
        guard let next = adjacentBox(to: box.boxId, back: back), let view = boxViews[next] else { return }
        beginEditing(view, at: nil)
    }

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        let flags = event.modifierFlags.intersection(.deviceIndependentFlagsMask)
        if selected != nil, window?.firstResponder === self, flags == .command, event.charactersIgnoringModifiers == "d" {
            duplicateBox(nil)
            return true
        }
        return super.performKeyEquivalent(with: event)
    }

    /// Right-click on a box that is not being edited: Copy, Cut, Duplicate, Paste, Delete.
    private func contextMenu(for box: MacBoxView, event: NSEvent? = nil) -> NSMenu? {
        guard host != nil, box !== editing else { return nil }
        select(box.boxId)
        let menu = NSMenu()
        menu.autoenablesItems = false
        // A picture (docs/design/images.md phase B): Float on Page, or Put Back in Text for a picture box, first.
        if canEdit, writeHost != nil, let event, let m = box.mediaItem(at: box.convert(event.locationInWindow, from: nil)) ?? pictureOf(box) {
            let items = pictureMenuItems(box, m)
            for item in items { menu.addItem(item) }
            if !items.isEmpty { menu.addItem(.separator()) }
        }
        func add(_ title: String, _ action: Selector) {
            let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
            item.target = self
            menu.addItem(item)
        }
        add("Copy", #selector(copy(_:)))
        // View only (audit #2): Copy and Print, nothing that changes the page.
        guard canEdit else {
            menu.addItem(.separator())
            add("Print selection", #selector(printBox(_:)))
            return menu
        }
        add("Cut", #selector(cut(_:)))
        add("Duplicate", #selector(duplicateBox(_:)))
        if BoxClipboard.canPaste { add("Paste", #selector(paste(_:))) }
        menu.addItem(.separator())
        add("Print selection", #selector(printBox(_:)))
        menu.addItem(.separator())
        add("Delete", #selector(delete(_:)))
        return menu
    }

    /// Right-click on empty canvas (the web's canvas menu, audit #28): Paste (copied boxes where clicked, or text and pictures as
    /// a new box there) and New text box here.
    private func surfaceMenu(_ event: NSEvent) -> NSMenu? {
        let p = surface.convert(event.locationInWindow, from: nil)
        guard writeHost != nil, p.y >= originYNow else { return nil }
        stopEditing()
        if selected != nil { select(nil) }
        let menu = NSMenu()
        menu.autoenablesItems = false
        let board = NSPasteboard.general
        let hasText = board.string(forType: .string)?.isEmpty == false || board.string(forType: .html)?.isEmpty == false
        if BoxClipboard.canPaste || hasText || PlatformMedia.hasMedia(board) {
            menu.addItem(SurfaceMenuItem("Paste") { [weak self] in self?.pasteOnCanvas(at: p) })
        }
        menu.addItem(SurfaceMenuItem("New text box here") { [weak self] in self?.createBox(at: p) })
        return menu
    }

    /// Paste on empty canvas at `p` (surface coordinates): copied boxes land there; text, HTML or pictures go into a new box there.
    private func pasteOnCanvas(at p: CGPoint) {
        guard let host = writeHost else { return }
        if BoxClipboard.canPaste {
            let at = CGPoint(x: max(p.x - Self.originX, 0), y: max(p.y - originYNow, 0))
            BoxActions.paste(host: host, at: at) { [weak self] ids, problem in
                if let problem { self?.notify?(problem); return }
                if let last = ids.last { self?.select(last) }
            }
            return
        }
        createBox(at: p) { view in view.paste(nil) }
    }

    // MARK: Mouse

    private func surfaceMouseDown(_ event: NSEvent) {
        let p = surface.convert(event.locationInWindow, from: nil)
        BddTrace.note("pageDown:\(Int(p.x)),\(Int(p.y))")
        if linkEditorShown { hideLinkEditor(refocus: false) }
        // A printout's chip: open the original PDF.
        if let printout = printoutLayer.chip(at: p) {
            PrintoutLayer.openOriginal(printout)
            return
        }
        // The icon row (the icon, or "Add icon" while it shows): the shell's icon picker.
        if canEditIcon, let onIcon, surface.showAdd || surface.iconEmoji != nil, surface.iconRect.insetBy(dx: -6, dy: -4).contains(p) {
            onIcon(convert(surface.iconRect, from: surface))
            return
        }
        if let hit = moveHit(p) ?? barOrHandleHit(p) {
            startDrag(hit)
            return
        }
        if selected != nil { select(nil) }
        // A click on empty canvas makes a box there (the web's click-to-create), in the same click that stops editing (audit #29).
        if writeHost == nil || p.y < originYNow {
            stopEditing()
        } else {
            stopEditing()
            createBox(at: p)
        }
    }

    /// Follows a press on a control drawn into `box` until the button comes up: true for a click (released over the
    /// control, `over` in the box's coordinates, without leaving it or moving more than a few points), false when the
    /// pointer moved off it or the press became a drag. A button's behaviour (NSButton, SwiftUI's Button).
    private func trackClick(_ box: MacBoxView, _ down: NSEvent, over: (CGPoint) -> Bool) -> Bool {
        guard let window = box.window else { return true }
        let start = down.locationInWindow
        var cancelled = false
        while let e = window.nextEvent(matching: [.leftMouseUp, .leftMouseDragged]) {
            let p = e.locationInWindow
            if hypot(p.x - start.x, p.y - start.y) > 4 || !over(box.convert(p, from: nil)) { cancelled = true }
            if e.type == .leftMouseUp { return !cancelled }
        }
        return false
    }

    /// A press in a box. True when the canvas took it (start editing, move, resize, fold arrow, a link); false: the box's own
    /// text selection handles it.
    private func boxMouseDown(_ box: MacBoxView, _ event: NSEvent) -> Bool {
        let local = box.convert(event.locationInWindow, from: nil)
        // A resize handle (the right edge or the bottom-right corner): before the text, so the drag never selects text.
        let at = surface.convert(event.locationInWindow, from: nil)
        if box.resizeHandle(at: local) != nil, moveHit(at) == nil, let hit = barOrHandleHit(at), case .resize = hit {
            if linkEditorShown { hideLinkEditor(refocus: false) }
            startDrag(hit)
            return true
        }
        // Selection mode (the Task menu's "Select tasks"): a click anywhere on a task line picks it or lets it go (Shift: every
        // line from the last one picked); the title doesn't take the keyboard, the tick doesn't complete, chips don't open.
        if let page = MediaHub.shared.pageId, NoteTasks.shared.selectMode(on: page), let id = box.taskLine(at: local) {
            if event.modifierFlags.contains(.shift), let all = TaskLineHub.pageTaskIds?() {
                NoteTasks.shared.extend(to: id, in: all, page: page)
            } else {
                NoteTasks.shared.toggle(id, page: page)
            }
            return true
        }
        // A task's fold arrow (in the gutter, outside the box's own text).
        if let id = box.foldTask(at: local) {
            BoxTextRenderer.toggleCollapsed(id)
            box.rerender()
            return true
        }
        // A task's circle: ticks or unticks it on the click (press and release over the circle, as the Tasks view's
        // TaskCircle button), not on the press; moving off the circle or dragging cancels.
        if let onTaskToggle, let id = box.taskCircle(at: local) {
            guard trackClick(box, event, over: { box.taskCircle(at: $0) == id }) else { return true }
            // Cmd- or Shift-click on the circle picks the line for the bulk bar (the web's tick-box gutter).
            if !event.modifierFlags.intersection([.command, .shift]).isEmpty, let page = MediaHub.shared.pageId {
                NoteTasks.shared.toggle(id, page: page)
                return true
            }
            onTaskToggle(id)
            return true
        }
        // A checklist item's box (drawn, not a control): ticks or unticks the item, as the web's checkbox does. The caret
        // doesn't move and a box that isn't edited stays so. Only where the page can be edited (not a viewer).
        if let offset = box.checkbox(at: local) {
            guard writeHost != nil, onTaskToggle != nil else { return true }
            withEngine(box) { box in
                if box.taskCall({ $0.toggleChecked(offset: UInt32(offset)) }) == true { Haptics.tap() }
            }
            return true
        }
        // A chip on a task line: the row is one picture, so its buttons are found by where BoxRender drew them.
        if let chip = box.taskChip(at: local) {
            if chip.kind == .more {
                let r = box.convert(chip.rect, to: nil)
                let h = window?.contentView?.bounds.height ?? 0
                onTaskMenu?(chip.id, CGRect(x: r.minX, y: h - r.maxY, width: r.width, height: r.height))
                return true
            }
            let r = box.convert(chip.rect, to: nil)
            let h = window?.contentView?.bounds.height ?? 0
            taskChipClicked(box, chip.id, chip.kind, rect: CGRect(x: r.minX, y: h - r.maxY, width: r.width, height: r.height))
            return true
        }
        if linkEditorShown { hideLinkEditor(refocus: false) }
        let p = surface.convert(event.locationInWindow, from: nil)
        if let hit = moveHit(p) ?? barOrHandleHit(p) {
            startDrag(hit)
            return true
        }
        // A resize handle of a picture that shows it on hover (not selected, or its box not edited): the picture is selected,
        // its box edited, and the drag resizes it.
        if writeHost != nil, let h = box.imageHandle(at: local) {
            if selected != nil { select(nil) }
            let grab = { [weak self, weak box] in
                guard let self, let box else { return }
                box.selectMedia(h.media)
                // Still pressed (opening the box can take a moment): the drag resizes the picture.
                guard NSEvent.pressedMouseButtons & 1 != 0 else { return }
                self.startDrag(.image(id: box.boxId, handle: h.handle, start: p, w: h.rect.width, aspect: h.aspect, maxW: h.maxWidth))
            }
            if box === editing { grab() } else { beginEditing(box, at: nil, then: grab) }
            return true
        }
        // A press on a picture: dragged, it moves (docs/design/images.md phase B); without a move it selects the picture.
        if pictureDragged(box, event) { return true }
        if selected != nil { select(nil) }
        // Well right of a picture: a new box there, not the caret after the picture (docs/design/images.md phase A).
        if besideImageClicked(box, event) { return true }
        if box !== editing {
            // A double click on a picture or file card opens it (the first click is already starting the edit).
            if event.clickCount == 2, let m = box.mediaItem(at: local) {
                MediaHub.shared.open(m)
                return true
            }
            // A link in a box that is not being edited opens (an address in the browser, a page pill here), as the web's
            // read-only text does; in the box being edited a plain click edits and Cmd-click opens (MacBoxView.mouseDown).
            if let target = box.linkTarget(at: local) {
                PageLinkActions.follow(target)
                return true
            }
            // Text with a comment: its thread opens in the comments panel (the editing carries on).
            if let thread = box.commentThread(at: local) { CommentsModel.shared.focus(thread) }
            beginEditing(box, at: local)
            return true
        }
        if let thread = box.commentThread(at: local) { CommentsModel.shared.focus(thread) }
        // A click on a task line's title edits the title.
        return box.beginTitleEdit(at: local)
    }

    /// A plain click in the blank band well right of a top-level picture (`ImageBeside`, docs/design/images.md phase A): a new
    /// box where the click was, made exactly as a click on empty canvas makes one (`createBox`: in front, edited, gone again
    /// when left empty). It used to snap to the picture's top, so a box beside a picture could only start along the top of
    /// the gap. Runs after the handles (`moveHit`, `barOrHandleHit`) had their turn. True when it made a box.
    private func besideImageClicked(_ box: MacBoxView, _ event: NSEvent) -> Bool {
        guard writeHost != nil, !InkTool.shared.inking, event.clickCount == 1,
              event.modifierFlags.intersection([.shift, .command, .option, .control]).isEmpty,
              box.pictureBeside(box.convert(event.locationInWindow, from: nil)) != nil else { return false }
        let p = surface.convert(event.locationInWindow, from: nil)
        guard p.y >= originYNow else { return false }
        stopEditing()
        createBox(at: p)
        return true
    }

    /// "Add checklist" puts an empty checklist at the top of the task's notes (the core's `addChecklist`), editing the box;
    /// the checklist count folds or unfolds the task's notes; the date, flag and avatar open their picker at the chip and the
    /// expand icon opens the task's panel (`PageScreen`; Devon's task-row spec: only the expand icon opens the panel).
    private func taskChipClicked(_ box: MacBoxView, _ id: String, _ kind: BoxTaskChip.Kind, rect: CGRect) {
        if kind == .addSubtask {
            // A new empty subtask line at the end of the task's notes, its title focused (the web's ListTree button).
            guard writeHost != nil, onTaskToggle != nil else { return }
            if BoxTextRenderer.collapsedTasks.contains(id) { BoxTextRenderer.toggleCollapsed(id) }
            beginEditing(box, at: nil) { [weak box] in
                guard let box else { return }
                if box.taskCall({ $0.addSubtask(parentTaskId: id) }) == nil { box.rerender() }
            }
            return
        }
        if kind == .checklist {
            BoxTextRenderer.toggleCollapsed(id)
            box.rerender()
            return
        }
        guard kind == .addChecklist else {
            onTaskChip?(id, kind, rect)
            return
        }
        // Editing tasks is allowed where ticking them is (a page that saves, not a viewer).
        guard writeHost != nil, onTaskToggle != nil else { return }
        if BoxTextRenderer.collapsedTasks.contains(id) { BoxTextRenderer.toggleCollapsed(id) }
        beginEditing(box, at: nil) { [weak box] in
            guard let box else { return }
            if !box.command("addChecklist", "{\"id\":\"\(id)\"}") { box.rerender() }
        }
    }

    // MARK: Task lines (TaskModel.swift)

    /// Run `work` on the session of the box holding task `id`, editing that box.
    private func editTask(_ id: String, _ work: @escaping (EditorSession) -> Void) {
        guard writeHost != nil, let box = boxViews.values.first(where: { $0.taskIds().contains(id) }) else { return }
        beginEditing(box, at: nil) { [weak box] in
            guard let box else { return }
            _ = box.taskCall { work($0) }
        }
    }

    // MARK: Ink

    /// `-lookState ink-demo` (CI): a pen squiggle, a second pen stroke and a highlighter over the first line, made with the
    /// core's stroke builder, so the screenshot shows ink on the Mac.
    private func showDemoInk() {
        func outline(_ tool: UInt8, _ color: UInt32, _ width: Float, _ pts: [(Double, Double)]) -> [Float] {
            let builder = InkStrokeBuilder(tool: tool, color: color, width: width, pressure: false, tilt: false)
            var samples: [Double] = []
            for (i, p) in pts.enumerated() { samples += [p.0, p.1, 0.5, 1.2, 0, Double(i) * 8] }
            try? builder.pushMany(samples: samples)
            return builder.preview(predicted: [])
        }
        let wave = stride(from: 0.0, through: 320.0, by: 6.0).map { ($0 + 20, 130 + 28 * sin($0 / 28)) }
        let loop = stride(from: 0.0, through: 6.3, by: 0.15).map { (420 + 40 * cos($0), 150 + 40 * sin($0)) }
        let list: [(ops: [Float], color: UInt32, highlighter: Bool)] = [
            (outline(1, 0xFACC_1559, 18, [(0, 14), (60, 14), (130, 14)]), 0xFACC_1559, true),
            (outline(0, 0x1D4E_D8FF, 4, wave), 0x1D4E_D8FF, false),
            (outline(0, 0xDC26_26FF, 2.5, loop), 0xDC26_26FF, false),
        ]
        ink.under.setDemo(list)
        ink.over.setDemo(list)
    }

    /// Read the page's strokes again (a page opened, someone else changed it, the connection came back, an edit of ours).
    private func reloadInk() {
        if LookData.state == "ink-demo" {
            showDemoInk()
            return
        }
        guard host != nil else {
            ink.reset()
            return
        }
        ink.reload()
    }

    // MARK: Look states

    /// `-lookState cursors` (CI): Ana's caret and Ben's selection in two boxes, with their name flags.
    private func runLookCursors() {
        guard !lookDone, UserDefaults.standard.bool(forKey: "previewSignedIn"), boxViews.count > 1 else { return }
        lookDone = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self else { return }
            let ids = self.boxViews.filter { $0.value.shownText.count > 6 }.sorted { $0.key < $1.key }.map(\.key)
            self.setRemoteCursors(LookCursors.demo(boxIds: ids))
        }
    }

    /// Look states with a box being edited (`-lookState edit-caret` and the like, CI screenshots, as the iPad's
    /// `PageCanvasView.runLookIfAsked`): the caret at the end of "Box c", as the web reference.
    private func runLookIfAsked() {
        if LookData.state == "cursors" { runLookCursors(); return }
        guard !lookDone, UserDefaults.standard.bool(forKey: "previewSignedIn"),
              let state = LookData.state,
              ["edit-caret", "ribbon-page-active", "edit-selection", "slash-menu", "edit-new-box", "edit-link", "box-selected", "table-tools", "code-language", "picks", "block-drop"].contains(state) else { return }
        if state == "box-selected" {
            // A box selected as a whole (no caret): the accent outline, as after a click on its top bar.
            guard let view = boxViews.values.first(where: { $0.shownText.contains("Box c") }) else { return }
            lookDone = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
                self?.selected = view.boxId
                self?.applySelection()
            }
            return
        }
        if state == "edit-new-box" {
            guard !boxViews.isEmpty else { return }
            lookDone = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
                guard let self else { return }
                self.createBox(at: CGPoint(x: Self.originX + 300, y: originYNow + 80))
                if let id = self.boxes.last?.id {
                    self.geometry.moveBox(id, x: 420, y: 110)
                    self.geometry.commit(id)
                    self.boxes = self.geometry.apply(to: self.pageBoxes)
                    self.relayout()
                }
            }
            return
        }
        guard let box = boxViews.values.first(where: { $0.shownText.contains("Box c") }) else { return }
        lookDone = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self, weak box] in
            guard let self, let box else { return }
            self.beginEditing(box, at: nil) {
                let none = NSRange(location: NSNotFound, length: 0)
                if state == "slash-menu" {
                    box.insertText("\n", replacementRange: none)
                    box.insertText("/", replacementRange: none)
                }
                // The last line ("Box c").
                let shown = box.shownText as NSString
                let nl = shown.range(of: "\n", options: .backwards).location
                let start = nl == NSNotFound ? 0 : nl + 1
                if state == "edit-link" {
                    // The last line made a link, then the editor opened on it (prefilled, with Open and Remove).
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                        box.lookSelect(from: start)
                        EditorFocus.shared.run("editLink", ["text": shown.substring(from: start), "href": "example.com/notes"])
                    }
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { self.showLinkEditor() }
                }
                if state == "table-tools" {
                    // A 3 x 3 table after "Box c", the caret in its first cell: the ribbon's Table group.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                        EditorFocus.shared.run("insertTable", ["rows": 3, "cols": 3, "header": true])
                    }
                }
                if state == "code-language" {
                    // "Box c" turned into a code block, the caret in it, the language menu open (the web's select).
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) {
                        EditorFocus.shared.run("toggleCodeBlock")
                        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { EditorFocus.shared.onCodeMenu?() }
                    }
                }
                if state == "picks" {
                    // The first and the last line picked (as Cmd-click on each): the accent 28 % band of the web line picks.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                        for o in [0, start] {
                            PagePicks.commit(box, at: o)
                            PagePicks.toggleLine(box, at: o)
                        }
                    }
                }
                if state == "block-drop" {
                    // A block drag in progress: the drop line just under the first line.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) {
                        PagePicks.commit(box, at: 0)   // the dragged block (the first line), tinted as a pick: accent 28 %
                        PagePicks.toggleLine(box, at: 0)
                        let first = box.lineRect(at: 0)
                        let t = self.blockTarget(box, CGPoint(x: MacBoxView.gutterLeft + 20, y: first.maxY + 1))
                        self.dropLine.wantsLayer = true
                        self.dropLine.layer?.backgroundColor = self.palette.accent.cgColor
                        let y = self.surface.convert(CGPoint(x: 0, y: t.after ? t.rect.maxY : t.rect.minY), from: box).y
                        let r = self.surface.convert(box.boxRect, from: box)
                        self.dropLine.frame = CGRect(x: r.minX, y: y - 1, width: r.width, height: 2)
                        self.dropLine.isHidden = false
                        self.surface.addSubview(self.dropLine, positioned: .above, relativeTo: nil)
                    }
                }
                if state == "edit-selection" {
                    for t in [0.3, 1.0, 2.0] {
                        DispatchQueue.main.asyncAfter(deadline: .now() + t) {
                            box.lookSelect(from: start)
                            self.updateToolbar()
                        }
                    }
                }
            }
        }
    }

    // MARK: Comments

    /// The toolbar's Comment button: mark the selection with a new thread and ask for the comment in the panel.
    private func startComment() {
        guard let box = editing, writeHost != nil else { return }
        let quote = box.selectedQuote
        guard !quote.isEmpty else { return }
        CommentsModel.shared.begin(box: box, quote: quote)
        hideToolbar()
    }

    /// Full width was turned on or off: lay the boxes out again.
    @objc private func fullWidthChanged() { relayout() }

    /// Threads were loaded, resolved or focused: draw the marks again (resolved ones plain, the open one stronger).
    @objc private func commentsChanged() {
        for view in boxViews.values { view.rerender() }
    }

    /// Take a thread's mark off the page (a cancelled or deleted thread): in every box that carries it, opening the boxes that
    /// were never edited.
    @objc private func commentUnset(_ note: Notification) {
        guard let id = note.object as? String else { return }
        let json = "{\"threadId\":\"\(id)\"}"
        for (boxId, view) in boxViews where view.hasThread(id) {
            if view.editor != nil {
                view.command("unsetComment", json)
            } else if let host {
                BoxEditor.open(boxId: boxId, host: host) { [weak self, weak view] result in
                    guard let self, let view, self.boxViews[boxId] === view, case let .success(editor) = result else { return }
                    self.editors[boxId] = editor
                    view.attach(editor)
                    view.command("unsetComment", json)
                }
            }
        }
    }

    // MARK: Creating, moving and resizing boxes

    /// A click on empty canvas: a box 360 wide, 12 pt above the click, in front. On a live page the box exists on the server at
    /// once and is opened in the editor, so it can be typed in.
    private func createBox(at p: CGPoint, then: ((MacBoxView) -> Void)? = nil) {
        let x = max(Double(p.x - Self.originX), 0)
        let y = max(Double(p.y - originYNow - 12), 0)
        let front = (boxes.map(\.z).max() ?? 0) + 1
        let id = geometry.createBox(x: x, y: y, width: 360, front: front)
        boxes = geometry.apply(to: pageBoxes)
        let view = makeBoxView(id)
        view.show(content: [])
        view.setWidth(360)
        relayout()
        if geometry.savesToServer {
            beginEditing(view, at: nil) { [weak view] in if let view { then?(view) } }
        } else {
            // No server (corpus pages): the box is drawn as the web draws a new one, without an editor.
            editing = view
            view.chrome = true
            relayout()
            EditorFocus.shared.set(nil)
        }
    }

    /// The ribbon's Image and File attachment (and Insert in the menu bar) with no box being edited can still put what was
    /// picked on the page: in a new box (`EditorFocus.addBox`).
    private func publishAddBox() {
        EditorFocus.shared.offerAddBox(self, can: writeHost != nil) { [weak self] then in self?.addBoxBelow(then) }
    }

    /// A new box 24 px under the lowest one (the web's `boxBelow`, as the phone's "Add a text box"), opened in the editor
    /// and scrolled to, then given to `then`.
    private func addBoxBelow(_ then: @escaping (EditorTarget) -> Void) {
        guard writeHost != nil else { return }
        let bottom = boxes.reduce(0.0) { m, b in max(m, b.y + Double(boxViews[b.id]?.contentHeight ?? 40)) }
        let y = boxes.isEmpty ? 0 : bottom + 24
        createBox(at: CGPoint(x: Self.originX, y: originYNow + 12 + CGFloat(y))) { view in
            view.scrollToVisible(view.bounds)
            then(view)
        }
    }

    /// The lasso's Paste Image on blank canvas: a box at the click, and the clipboard's picture uploaded into it.
    private func pasteImageFromInk(at p: CGPoint) {
        let items = PlatformMedia.pasteboardFiles(NSPasteboard.general)
        guard !items.isEmpty, writeHost != nil else { return }
        // Page point to the surface (the ink's origin); the box's top is 12 pt above where it is made.
        let at = CGPoint(x: p.x + ink.input.origin.x, y: p.y + ink.input.origin.y + 12)
        createBox(at: at) { view in MediaHub.shared.upload(items, into: view) }
    }

    /// The server refused a box change (the store has taken it back): say so and draw the page as it is.
    private func boxFailed(_ id: String, _ message: String?) {
        if let message { notify?(message) }
        if let view = boxViews[id], !geometry.apply(to: pageBoxes).contains(where: { $0.id == id }) {
            if view === editing { stopEditing(drop: false) }
            view.removeFromSuperview()
            boxViews[id] = nil
            editors[id] = nil
        }
        if let lastPage {
            show(lastPage, host: host)
        } else {
            boxes = geometry.apply(to: pageBoxes)
            relayout()
        }
    }

    /// A box left empty goes away (the web removes an empty box on leaving it): at once on screen, on the server by
    /// `deleteBox`, which refuses a box that has anything in it.
    private func removeIfEmpty(_ box: MacBoxView) {
        guard box.boxId != "default", box.shownText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        if geometry.savesToServer {
            if box.editor == nil && !geometry.isLocal(box.boxId) { return } // never opened: not ours to remove
        } else if !geometry.isLocal(box.boxId) {
            return
        }
        geometry.deleteBox(box.boxId)
        boxes.removeAll { $0.id == box.boxId }
        boxViews[box.boxId] = nil
        editors[box.boxId] = nil
        box.removeFromSuperview()
    }

    /// The box is being edited or dragged: in front of the others (the web does on focus and on drag start).
    private func bringToFront(_ id: String) {
        guard let mine = boxes.first(where: { $0.id == id }) else { return }
        let others = boxes.filter { $0.id != id }.map(\.z).max() ?? -1
        guard mine.z <= others else { return }
        geometry.bringToFront(id, z: others + 1)
        boxes = geometry.apply(to: pageBoxes)
        relayout()
    }

    /// The edited box's own handles: a selected image's resize handles and a table's column edges.
    private func moveHit(_ p: CGPoint) -> Drag? {
        guard let box = editing, box.superview != nil, let b = boxes.first(where: { $0.id == box.boxId }) else { return nil }
        // A selected image's resize handles come first (they sit inside the box). A hovered picture's are `boxMouseDown`'s:
        // it selects the picture first (the resize acts on the selection).
        if let h = box.imageHandle(at: box.convert(p, from: surface)), box.selectedMedia?.offset == h.media.offset {
            return .image(id: b.id, handle: h.handle, start: p, w: h.rect.width, aspect: h.aspect, maxW: h.maxWidth)
        }
        // A table's column edge (inside the box).
        if let e = box.tableEdge(at: box.convert(p, from: surface)) { return .column(id: b.id, col: e.col, start: p, w: e.width) }
        return nil
    }

    /// The move bar above any box, and its resize handles (the right edge and the bottom-right corner), front box first: the
    /// web's `.canvas-box-move` and `.canvas-box-width` are on every box, not only the one being typed in.
    private func barOrHandleHit(_ p: CGPoint) -> Drag? {
        guard writeHost != nil, !(MediaHub.shared.pageId.map { NoteTasks.shared.selectMode(on: $0) } ?? false) else { return nil }
        let views = boxViews.values.sorted { $0.sortKey > $1.sortKey }
        for view in views {
            guard view.superview != nil, let b = boxes.first(where: { $0.id == view.boxId }) else { continue }
            if view.resizeHandle(at: view.convert(p, from: surface)) != nil {
                return .resize(id: b.id, start: p, w: Double(view.boxFrame.width)) // a wide box from the width it is drawn at
            }
        }
        for view in views {
            guard view.superview != nil, let b = boxes.first(where: { $0.id == view.boxId }) else { continue }
            let f = view.boxFrame
            // A picture box has its move bar too (its picture is also dragged by itself, `pictureDragged`): without it the
            // picture's box had no handle to move it by (Mac 1.99.687).
            if CGRect(x: f.minX, y: f.minY - 16, width: f.width, height: 20).contains(p) {
                return .move(id: b.id, start: p, x: b.x, y: Double(drawnY[b.id] ?? CGFloat(b.y))) // from where it is drawn
            }
        }
        return nil
    }

    /// Follow the mouse until it is released, moving or resizing the box and sending the geometry every so often.
    private func startDrag(_ hit: Drag) {
        guard let window else { return }
        hideToolbar()
        dragging = true
        var imageSent: (at: Date, width: CGFloat) = (.distantPast, 0)
        var imageWanted: CGFloat = 0
        switch hit {
        case let .move(id, _, _, _), let .resize(id, _, _): bringToFront(id)
        case let .image(_, _, _, w, _, _): imageSent = (.distantPast, w); imageWanted = w
        case .column: break
        }
        var columnWidth: CGFloat = 0
        var moved = false
        let resizeCursor: NSCursor? = {
            // A picture's handle keeps its resize pointer for the whole drag.
            if case let .image(_, handle, _, _, _, _) = hit { return MacBoxView.cursor(for: handle) }
            guard case let .resize(id, start, _) = hit, let view = boxViews[id], let h = view.resizeHandle(at: view.convert(start, from: surface)) else { return nil }
            return MacBoxView.cursor(for: h)
        }()
        resizeCursor?.push()
        defer { if resizeCursor != nil { NSCursor.pop() } }
        while let event = window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp]) {
            let p = surface.convert(event.locationInWindow, from: nil)
            if event.type == .leftMouseUp { break }
            switch hit {
            case let .move(_, start, _, _), let .resize(_, start, _):
                if abs(p.x - start.x) + abs(p.y - start.y) > 3 { moved = true }
                if !moved { continue }
            default: break
            }
            if case let .image(id, handle, start, w, aspect, maxW) = hit {
                let dx = p.x - start.x
                imageWanted = min(max(w + (handle.growsLeft ? -dx : dx), 80), maxW).rounded()
                if abs(imageWanted - imageSent.width) >= 2, Date().timeIntervalSince(imageSent.at) > 0.05 {
                    let more = imageSent.at != .distantPast
                    imageSent = (Date(), imageWanted)
                    boxViews[id]?.resizeImage(width: imageWanted, aspect: aspect, more: more)
                }
                continue
            }
            if case let .column(id, col, start, w) = hit {
                columnWidth = max(w + (p.x - start.x), TableColumns.minWidth)
                boxViews[id]?.previewColumn(col, width: columnWidth)
                continue
            }
            switch hit {
            case .image, .column: break
            case let .move(id, start, x, y):
                geometry.moveBox(id, x: max(x + Double(p.x - start.x), 0), y: RuleSnap.y(max(y + Double(p.y - start.y), 0), rules: settings?.rules))
            case let .resize(id, start, w):
                geometry.resizeBox(id, width: min(max(w + Double(p.x - start.x), 120), 2400))
            }
            boxes = geometry.apply(to: pageBoxes)
            relayout()
            if Date().timeIntervalSince(lastCommit) > 0.15 {
                lastCommit = Date()
                switch hit {
                case let .move(id, _, _, _), let .resize(id, _, _): geometry.commit(id)
                case .image, .column: break
                }
            }
        }
        switch hit {
        case let .move(id, _, _, _), let .resize(id, _, _): geometry.commit(id)
        case let .image(id, _, _, _, aspect, _):
            if imageWanted != imageSent.width { boxViews[id]?.resizeImage(width: imageWanted, aspect: aspect, more: imageSent.at != .distantPast) }
        case let .column(id, col, _, w):
            boxViews[id]?.commitColumn(col, width: columnWidth > 0 ? columnWidth : w, from: w)
        }
        dragging = false
        // A click on the move bar (no drag) selects the box, so it can be copied, cut, printed or deleted (the web's startDrag).
        if case let .move(id, _, _, _) = hit, !moved {
            if NSEvent.modifierFlags.contains(.command), let current = selected {
                // Cmd-click adds the box to the selection or takes it out.
                if id == current {
                    let rest = picked.filter { $0 != id }
                    selected = rest.last
                    picked = Array(rest.dropLast())
                } else if picked.contains(id) {
                    picked.removeAll { $0 == id }
                } else {
                    picked.append(id)
                }
                applySelection()
                if selected == nil, window.firstResponder === self { window.makeFirstResponder(nil) }
            } else {
                select(id)
            }
            return
        }
        updateToolbar()
    }

    // MARK: Editing

    /// Focus `box` with the caret at `point` (box coordinates; nil: at the end). Opens the box in the engine the first time.
    private func beginEditing(_ box: MacBoxView, at point: CGPoint?, restoreSelection: Bool = false, then: (() -> Void)? = nil) {
        if box === editing {
            if let point { box.placeCaret(at: point) }
            then?()
            return
        }
        stopEditing()
        if selected != nil { selected = nil; applySelection() }
        let focus = { [weak self, weak box] in
            guard let self, let box, box.superview != nil else { return }
            self.editing = box
            box.chrome = true
            if !restoreSelection { self.bringToFront(box.boxId) }
            self.relayout()
            box.setActive(true)
            if !restoreSelection { if let point { box.placeCaret(at: point) } else { box.placeCaretAtEnd() } }
            if let point { box.beginTitleEdit(at: point) }
            EditorFocus.shared.set(box)
            self.updateToolbar()
            then?()
        }
        if box.editor != nil {
            focus()
            return
        }
        guard let host = writeHost, opening == nil else { return }
        let id = box.boxId
        opening = id
        BoxEditor.open(boxId: id, host: host) { [weak self, weak box] result in
            guard let self else { return }
            self.opening = nil
            guard let box, self.boxViews[id] === box, case let .success(editor) = result else { return }
            self.editors[id] = editor
            box.attach(editor)
            focus()
        }
    }

    /// Run `work` with `box` open in the engine, without editing it (no caret, the box being edited stays so): a checklist
    /// tick on any box. Opens the box in the engine the first time.
    private func withEngine(_ box: MacBoxView, _ work: @escaping (MacBoxView) -> Void) {
        if box.editor != nil {
            work(box)
            return
        }
        guard let host = writeHost else { return }
        let id = box.boxId
        BoxEditor.open(boxId: id, host: host) { [weak self, weak box] result in
            guard let self, let box, self.boxViews[id] === box else { return }
            // Opened meanwhile (a second quick click): the work goes to that engine.
            if box.editor == nil {
                guard case let .success(editor) = result else { return }
                self.editors[id] = editor
                box.attach(editor)
            }
            work(box)
        }
    }

    private func stopEditing(drop: Bool = true) {
        guard let box = editing else { return }
        host?.clearLocalCursor()
        editing = nil
        blockHover = nil
        blockHandle.isHidden = true
        hideToolbar()
        hideMenu()
        if linkEditorShown { hideLinkEditor(refocus: false) }
        if drop { removeIfEmpty(box) }
        box.endTitleEdit()
        box.chrome = false
        box.setActive(false)
        EditorFocus.shared.set(nil)
        relayout()
    }

    /// Other people's carets (polled by the live page): each box draws its own.
    private var remoteCursorList: [BoxCursor] = []

    private func setRemoteCursors(_ list: [BoxCursor]) {
        remoteCursorList = list
        CanvasNav.shared.publish(list)
        for (id, view) in boxViews { view.remoteCursors = list.filter { $0.boxId == id } }
    }

    /// Someone else changed the page: every open box's session is on the live page and takes the change at its next call
    /// (the read-only boxes redraw from the snapshot in `show`).
    private func remoteChanged() {
        reloadInk()
        for id in editors.keys { boxViews[id]?.remoteChanged() }
    }

    /// After a reconnect that made a new live page, the boxes being edited open again on it (their sessions belong to the
    /// old page); what was typed is on the new page from the store.
    private func reopenStaleEditors() {
        guard let host, let token = host.pageToken else { return }
        for (id, editor) in editors where editor.pageToken != nil && editor.pageToken != token {
            BoxEditor.open(boxId: id, host: host) { [weak self] result in
                guard let self, let view = self.boxViews[id], self.editors[id] === editor, case let .success(fresh) = result else { return }
                self.editors[id] = fresh
                view.attach(fresh)
                if view === self.editing { EditorFocus.shared.set(view) }
            }
        }
    }

    /// The page's undo or redo is about to run (`PageHistory`): stop a pen stroke, note each open box's revision; the
    /// returned closure runs once core has taken the step.
    private func beginHistoryStep() -> (() -> Void)? {
        if ink.session.busy { ink.session.cancel() }
        let before = editors.mapValues { $0.session.revision() }
        return { [weak self] in self?.historyStepped(before) }
    }

    /// Core took an undo or redo step: draw what it changed again (strokes, boxes' text, geometry) and, when it was a box's
    /// text, put the caret back in that box (the session restored its selection), as the web does.
    private func historyStepped(_ before: [String: UInt64]) {
        reloadInk()
        geometry.pageUndone()
        var touched: MacBoxView?
        for (id, editor) in editors {
            guard let view = boxViews[id] else { continue }
            if editor.session.revision() != before[id], touched == nil || view === editing { touched = view }
            view.remoteChanged()
        }
        if let view = touched, view !== editing, !InkTool.shared.inking {
            // That box takes the keyboard with the caret where the session put it (where the change was), kept in view.
            beginEditing(view, at: nil, restoreSelection: true) { [weak self, weak view] in
                if let self, let view { self.keepCaretVisible(view) }
            }
        } else {
            editing?.refocus()
        }
    }

    // MARK: Going to a heading, following someone

    @objc private func userScrolled() { CanvasNav.shared.userMoved() }

    @objc private func revealRequested(_ note: Notification) {
        guard let id = note.userInfo?["box"] as? String else { return }
        reveal(boxId: id, offset: (note.userInfo?["offset"] as? UInt32).map { Int($0) }, caret: note.userInfo?["caret"] as? Bool ?? false,
               onlyIfHidden: note.userInfo?["onlyIfHidden"] as? Bool ?? false)
    }

    /// Going to a task's line from the Tasks view (`TaskFlash`): when this page has drawn the line, put it in the middle of the view.
    @objc private func taskRevealRequested(_ note: Notification) {
        guard let request = note.object as? TaskFlash.Request, window != nil else { return }
        for view in boxViews.values {
            guard let local = view.taskRowRect(request.taskId) else { continue }
            let r = surface.convert(local, from: view)
            request.rect = r
            let visible = scroll.contentView.bounds
            let bottom = max(0, surface.bounds.height - visible.height)
            scroll.contentView.scroll(to: CGPoint(x: visible.minX, y: min(max(r.midY - visible.height / 2, 0), bottom)))
            scroll.reflectScrolledClipView(scroll.contentView)
            return
        }
    }

    /// Scroll to a box, or to the line at `offset` in it (view offset). `caret`: edit there. `onlyIfHidden`: leave it when it is in view.
    func reveal(boxId: String, offset: Int?, caret: Bool, onlyIfHidden: Bool) {
        guard let view = boxViews[boxId] else { return }
        var local = view.bounds
        if let offset { local = view.caretRect(at: offset).insetBy(dx: -4, dy: -10) }
        let r = surface.convert(local, from: view)
        let visible = scroll.contentView.bounds
        if !(onlyIfHidden && visible.insetBy(dx: 0, dy: 60).contains(r)) {
            let wanted = onlyIfHidden ? r.midY - visible.height / 2 : r.minY - 80
            let bottom = max(0, surface.bounds.height - visible.height)
            scroll.contentView.scroll(to: CGPoint(x: visible.minX, y: min(max(wanted, 0), bottom)))
            scroll.reflectScrolledClipView(scroll.contentView)
        }
        if caret, writeHost != nil, let offset {
            beginEditing(view, at: nil) { [weak view] in view?.placeCaret(offset: offset) }
        }
    }

    // MARK: Block handle

    /// The ⋮⋮ handle left of the block the caret is in, while a box is edited: drag it to move the block within the box
    /// (`EditorSession.moveBlock`); a line shows where it lands.
    private func updateBlockHandle() {
        guard let box = editing, !dragging, writeHost?.savesBoxes ?? false, blockFrom == nil,
              let rect = blockHover.map({ box.lineRect(at: $0) }) ?? box.caretLineRect else {
            if blockFrom == nil { blockHandle.isHidden = true }
            return
        }
        if blockHandle.superview == nil {
            blockHandle.onBegan = { [weak self] in self?.blockBegan() }
            blockHandle.onMoved = { [weak self] p in self?.blockMoved(to: p) }
            blockHandle.onEnded = { [weak self] p in self?.blockEnded(at: p) }
            blockHandle.onClick = { [weak self] in self?.blockClicked() }
            dropLine.wantsLayer = true
            dropLine.isHidden = true
            surface.addSubview(blockHandle)
            surface.addSubview(dropLine)
        }
        blockHandle.image = PlatformImage.lucide("grip-vertical", size: 16, color: palette.textMuted)
        let c = surface.convert(CGPoint(x: box.boxRect.minX - 11, y: rect.midY), from: box)
        blockHandle.frame = CGRect(x: c.x - 9, y: c.y - 14, width: 18, height: 28)
        surface.addSubview(blockHandle, positioned: .above, relativeTo: nil)
        blockHandle.isHidden = false
        window?.invalidateCursorRects(for: blockHandle)
    }

    private func blockBegan() {
        guard let box = editing else { return }
        blockFrom = blockHover ?? box.caretOffset
        blockHandle.alphaValue = 0.6
    }

    /// The pointer moved over a box (`MacBoxView.onHover`, view coordinates): over the text of the box being edited, the
    /// row handle moves beside the line there (it showed only beside the caret's line, so the rows looked handle-less).
    private func blockHovered(_ box: MacBoxView, _ p: CGPoint) {
        guard box === editing, !dragging, blockFrom == nil, box.editor != nil else { return }
        let r = box.boxRect
        // The handle's own column (left of the text) keeps the line it is beside.
        guard p.y >= r.minY, p.y < r.maxY, p.x >= r.minX + 2 else { return }
        let offset = box.offset(at: CGPoint(x: min(max(p.x, r.minX + MacBoxView.padX + 1), r.maxX - MacBoxView.padX), y: p.y))
        let line = box.lineRect(at: offset)
        if let h = blockHover, box.lineRect(at: h) == line { return }
        blockHover = offset
        updateBlockHandle()
    }

    /// The box under `p` (surface coordinates): a block can be dropped in another box too.
    private func boxUnder(_ p: CGPoint) -> MacBoxView? {
        surface.subviews.reversed().compactMap { $0 as? MacBoxView }.first { $0.frame.contains(p) }
    }

    private func blockMoved(to p: CGPoint) {
        guard let box = editing, let from = blockFrom else { return }
        let target = boxUnder(p) ?? box
        // In its own box (gutter included) the line drops by the shared rules: height picks the gap, x snaps the level.
        if target === box, !PagePicks.active(box), let t = box.lineDropTarget(from: from, at: surface.convert(p, to: box)) {
            showLineDrop(box, t)
            return
        }
        hideLineDropExtras()
        let t = blockTarget(target, surface.convert(p, to: target))
        dropLine.layer?.backgroundColor = palette.accent.cgColor
        let y = surface.convert(CGPoint(x: 0, y: t.after ? t.rect.maxY : t.rect.minY), from: target).y
        let r = surface.convert(target.boxRect, from: target)
        dropLine.frame = CGRect(x: r.minX, y: y - 1, width: r.width, height: 2)
        dropLine.isHidden = false
        surface.addSubview(dropLine, positioned: .above, relativeTo: nil)
    }

    /// A click on the block handle (no drag): Turn into task, Add line below, Delete line for the caret's line (the web's block
    /// menu, audit #31).
    private func blockClicked() {
        blockFrom = nil
        blockHandle.alphaValue = 1
        guard let box = editing, writeHost != nil else { return }
        // The menu acts on the caret's line: the caret goes to the line the handle is beside.
        if let h = blockHover {
            box.placeCaret(offset: h)
            blockHover = nil
        }
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.addItem(SurfaceMenuItem("Turn into task") { [weak box] in _ = box?.sendKey("Mod+Enter") })
        menu.addItem(SurfaceMenuItem("Add line below") { [weak box] in box?.addLineBelow() })
        menu.addItem(.separator())
        menu.addItem(SurfaceMenuItem("Delete line") { [weak box] in box?.deleteCaretLine() })
        menu.popUp(positioning: nil, at: CGPoint(x: 0, y: blockHandle.bounds.maxY + 2), in: blockHandle)
        updateBlockHandle()
    }

    private func blockEnded(at p: CGPoint) {
        if let box = editing, let from = blockFrom {
            let target = boxUnder(p) ?? box
            if target === box, !PagePicks.active(box), let lt = box.lineDropTarget(from: from, at: surface.convert(p, to: box)) {
                if box.lineDrop(lt) {
                    PageHistory.shared.refresh()
                    notify?("Block moved")
                }
            } else {
                let t = blockTarget(target, surface.convert(p, to: target))
                dropBlock(from: box, at: from, onto: target, t.offset, t.after)
            }
        }
        blockFrom = nil
        blockHandle.alphaValue = 1
        dropLine.isHidden = true
        hideLineDropExtras()
        updateBlockHandle()
    }

    /// The line drag's indicator (the web's .line-drop-indicator): a 2 pt accent line from where the line's text will start to the
    /// box's right edge, a ring at its start, and the hint ("Subtask of …", "Under …") above its right end.
    private func showLineDrop(_ box: MacBoxView, _ t: LineDropTarget) {
        let r = surface.convert(box.boxRect, from: box)
        let start = surface.convert(CGPoint(x: t.x, y: t.y), from: box)
        dropLine.layer?.backgroundColor = palette.accent.cgColor
        dropLine.layer?.cornerRadius = 1
        dropLine.frame = CGRect(x: start.x, y: start.y - 1, width: max(24, r.maxX - start.x), height: 2)
        dropLine.isHidden = false
        surface.addSubview(dropLine, positioned: .above, relativeTo: nil)
        dropRing.wantsLayer = true
        dropRing.layer?.cornerRadius = 4
        dropRing.layer?.borderWidth = 2
        dropRing.layer?.borderColor = palette.accent.cgColor
        dropRing.layer?.backgroundColor = palette.bgElevated.cgColor
        dropRing.frame = CGRect(x: start.x - 4, y: start.y - 4, width: 8, height: 8)
        dropRing.isHidden = false
        surface.addSubview(dropRing, positioned: .above, relativeTo: nil)
        guard let hint = t.hint else {
            dropHint.isHidden = true
            return
        }
        dropHint.stringValue = hint
        dropHint.font = .systemFont(ofSize: 12)
        dropHint.textColor = .white
        dropHint.alignment = .center
        dropHint.lineBreakMode = .byTruncatingTail
        dropHint.drawsBackground = false
        dropHint.wantsLayer = true
        dropHint.layer?.backgroundColor = palette.accent.cgColor
        dropHint.layer?.cornerRadius = 9
        let w = min(dropHint.intrinsicContentSize.width + 14, max(60, dropLine.frame.width))
        dropHint.frame = CGRect(x: dropLine.frame.maxX - w, y: start.y - 1 - 5 - 18, width: w, height: 18)
        dropHint.isHidden = false
        surface.addSubview(dropHint, positioned: .above, relativeTo: nil)
    }

    private func hideLineDropExtras() {
        dropRing.isHidden = true
        dropHint.isHidden = true
    }

    /// Drop the block the handle holds (or the picked lines, while any are picked) before or after the block at `to` of `target`.
    /// In the same box that is one move; into another box it is a take here (from every box that has picks) and an insert there,
    /// linked into one page-undo step, and a refused insert undoes the takes.
    private func dropBlock(from source: MacBoxView, at from: Int, onto target: MacBoxView, _ to: Int, _ after: Bool) {
        let picked = PagePicks.active(source)
        let fromOthers = picked && PagePicks.picked(source, besides: target)
        if !fromOthers && (target === source || picked && target.pickSession.map({ $0.pickCount() > 0 }) == true) {
            // Everything picked is in the target box (or the block is the handle's, in the same box): one move there.
            var moved = false
            if picked {
                moved = target.pickRun(edits: true) { s in s.pickMoveTo(to: UInt32(to), after: after) }
            } else {
                moved = source.moveBlock(from: from, to: to, after: after)
            }
            if moved {
                PageHistory.shared.refresh()
                notify?("Block moved")
            }
            return
        }
        var taken: [PickBox] = []
        let slice: BlockSlice
        if picked {
            guard let t = PagePicks.takeAll(source, except: target) else { return }
            taken = t.boxes
            slice = t.slice
        } else {
            guard let one = source.takeBlock(at: from) else { return }
            taken = [source]
            slice = one
        }
        openForEdit(target) { [weak self, taken] opened in
            if let opened, opened.insertBlock(slice, at: to, after: after) {
                PagePicks.linkMove(self?.host, from: taken, into: opened)
                self?.notify?("Block moved")
            } else {
                for b in taken.reversed() { b.undoEdit() }
                self?.notify?("Couldn’t move the block")
            }
            PageHistory.shared.refresh()
        }
    }

    /// A box with its engine session (opened now when it hasn't been edited yet); nil when it can't be opened.
    private func openForEdit(_ box: MacBoxView, _ done: @escaping (MacBoxView?) -> Void) {
        if box.editor != nil {
            done(box)
            return
        }
        guard let host = writeHost else {
            done(nil)
            return
        }
        let id = box.boxId
        BoxEditor.open(boxId: id, host: host) { [weak self, weak box] result in
            guard let self, let box, self.boxViews[id] === box, case let .success(editor) = result else {
                done(nil)
                return
            }
            self.editors[id] = editor
            box.attach(editor)
            done(box)
        }
    }

    /// Where a block dropped at `p` (box coordinates) lands: the line there, before or after it.
    private func blockTarget(_ box: MacBoxView, _ p: CGPoint) -> (offset: Int, rect: CGRect, after: Bool) {
        let y = min(max(p.y, MacBoxView.gutterTop + 1), max(box.bounds.height - 1, 1))
        let offset = box.offset(at: CGPoint(x: max(p.x, MacBoxView.gutterLeft + 4), y: y))
        let rect = box.lineRect(at: offset)
        return (offset, rect, y > rect.midY)
    }

    private func keepCaretVisible(_ box: MacBoxView) {
        guard box.isEditable, !dragging else { return }
        _ = box.scrollToVisible(box.caretNow.insetBy(dx: -20, dy: -40))
    }

    // MARK: Popups

    private func popupHost(_ existing: NSHostingView<AnyView>?, _ root: AnyView) -> NSHostingView<AnyView> {
        if let existing {
            existing.rootView = root
            return existing
        }
        let h = NSHostingView(rootView: root)
        h.isHidden = true
        addSubview(h)
        // The boxes' cursor rects and pointer tracking leave it alone while it shows.
        CanvasCover.add(h)
        return h
    }

    /// The area the popups stay inside (this view's coordinates).
    private var popupArea: CGRect { bounds }

    // Floating toolbar

    private func hideToolbar() {
        toolbarHost?.isHidden = true
        swatchKind = nil
    }

    /// Show the toolbar over the selected text of the box being edited, or hide it.
    private func updateToolbar() {
        updateBlockHandle()
        guard let box = editing, !dragging, !linkEditorShown, menuHost?.isHidden ?? true, box.toolbarAllowed, let rect = box.selectionBounds else {
            hideToolbar()
            return
        }
        showToolbar(over: convert(rect, from: box))
    }

    private func showToolbar(over selection: CGRect) {
        let root = AnyView(MacFormatToolbar(
            palette: palette, swatch: swatchKind,
            run: { [weak self] name, args in
                EditorFocus.shared.run(name, args)
                self?.updateToolbar()
            },
            onLink: { [weak self] in self?.showLinkEditor() },
            onComment: { [weak self] in self?.startComment() },
            onSwatch: { [weak self] kind in
                guard let self else { return }
                self.swatchKind = self.swatchKind == kind ? nil : kind
                self.updateToolbar()
            }))
        let host = popupHost(toolbarHost, root)
        toolbarHost = host
        host.layoutSubtreeIfNeeded()
        let size = host.fittingSize
        let visible = popupArea
        var x = selection.midX - size.width / 2
        x = min(max(x, visible.minX + 8), max(visible.maxX - size.width - 8, visible.minX + 8))
        let barHeight: CGFloat = 36
        var y = selection.minY - 8 - barHeight
        if y < visible.minY + 8 { y = selection.maxY + 10 }
        host.frame = CGRect(x: x, y: y, width: size.width, height: size.height)
        host.isHidden = false
    }

    // `/`, `[[` and `@` menu

    private func hideMenu() { menuHost?.isHidden = true }

    private func showMenu(_ box: MacBoxView, _ content: MenuContent?) {
        if content != nil { hideToolbar() }
        guard let content else {
            if menuOwner === box || menuOwner == nil { hideMenu() }
            return
        }
        menuOwner = box
        let root = AnyView(MacSuggestionMenu(content: content, palette: palette, onPick: { [weak box] i in box?.pickMenuRow(i) }))
        let host = popupHost(menuHost, root)
        menuHost = host
        let m = MacSuggestionMenu.metrics(content)
        let anchor = convert(content.anchor, from: box)
        let visible = popupArea
        var x = anchor.minX
        x = min(x, visible.maxX - m.width - 8)
        x = max(x, visible.minX + 8)
        var y = anchor.maxY + 6
        if y + m.total > visible.maxY - 8 { y = max(visible.minY + 8, anchor.minY - 6 - m.total) }
        host.frame = CGRect(x: x, y: y, width: m.width, height: m.total)
        host.isHidden = false
    }

    // Link editor

    private var linkEditorShown: Bool { !(linkHost?.isHidden ?? true) }

    /// Show the link editor under the selection or caret of the box being edited (the toolbar and ribbon Link buttons,
    /// Cmd+K): prefilled when the selection is in a link.
    private func showLinkEditor() {
        guard let box = editing, box.editor != nil, let ctx = box.prepareLink() else { return }
        hideToolbar()
        hideMenu()
        let width = max(min(bounds.width - 16, 360), 200)
        let root = AnyView(MacLinkEditor(
            palette: palette, text: ctx.text, address: ctx.href, width: width,
            onApply: { [weak self] text, address in self?.applyLink(text: text, address: address) },
            onRemove: { [weak self] in self?.removeLink() },
            onOpen: { href in if let url = LinkURL.openable(href) { NSWorkspace.shared.open(url) } },
            onCancel: { [weak self] in self?.hideLinkEditor(refocus: true) })
            .id(UUID()))
        let host = popupHost(linkHost, root)
        linkHost = host
        let anchor = convert(ctx.rect, from: box)
        let visible = popupArea
        let size = CGSize(width: width, height: MacLinkEditor.height)
        let x = min(max(anchor.minX, visible.minX + 8), max(visible.maxX - size.width - 8, visible.minX + 8))
        var y = anchor.maxY + 8
        if y + size.height > visible.maxY - 8 { y = max(anchor.minY - 8 - size.height, visible.minY + 8) }
        host.frame = CGRect(origin: CGPoint(x: x, y: y), size: size)
        host.isHidden = false
    }

    private func hideLinkEditor(refocus: Bool) {
        guard linkEditorShown else { return }
        linkHost?.isHidden = true
        linkHost?.rootView = AnyView(EmptyView())
        if refocus, let box = editing { box.refocus() }
        updateToolbar()
    }

    private func applyLink(text: String, address: String) {
        guard let box = editing else { return }
        hideLinkEditor(refocus: false)
        box.refocus()
        EditorFocus.shared.run("editLink", ["text": text, "href": address])
        updateToolbar()
    }

    private func removeLink() {
        guard let box = editing else { return }
        hideLinkEditor(refocus: false)
        box.refocus()
        EditorFocus.shared.run("unsetLink")
        updateToolbar()
    }
}

extension MacCanvasView: NSTextFieldDelegate {
    func controlTextDidChange(_ obj: Notification) { layoutHeader() }

    func controlTextDidEndEditing(_ obj: Notification) {
        guard (obj.object as? NSTextField) === titleField else { return }
        titleEnded()
    }

    func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
        guard control === titleField else { return false }
        if selector == #selector(NSResponder.insertNewline(_:)) || selector == #selector(NSResponder.moveDown(_:)) {
            titleReturned()
            return true
        }
        return false
    }
}

// MARK: Print and Save as PDF

extension MacCanvasView {
    /// The canvas on screen now (the page being shown), for Print and Save as PDF.
    static weak var current: MacCanvasView?

    /// Print the page, or (with `url`) save it there as a PDF with no print panel. The page's surface (title, boxes, ink) is the
    /// printed view: fitted to the paper's width and cut into pages. White paper; with the page colour (or in the dark theme,
    /// so the text can be read) on its colour.
    /// `body` once every PDF printout page has its picture (they load lazily, near the visible area only), so Print and Save as
    /// PDF show all of them; at once on a page without printouts.
    /// The boxes' pictures are waited for too (an unseen page has not fetched them yet).
    func withPrintoutsLoaded(_ body: @escaping () -> Void) {
        printoutLayer.loadAll(images: boxViews.values.flatMap(\.imageSources)) { [weak self] in
            self?.layoutSubtreeIfNeeded()
            body()
        }
    }

    /// The box selected as a whole (its outline), for "Print the selected box".
    var selectedBoxId: String? { selected }

    fileprivate func printPage(title: String, colour: Bool, saveTo url: URL?) {
        stopEditing()
        window?.makeFirstResponder(nil)
        let info = (NSPrintInfo.shared.copy() as? NSPrintInfo) ?? NSPrintInfo()
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        info.leftMargin = 36
        info.rightMargin = 36
        info.topMargin = 36
        info.bottomMargin = 36
        if let url {
            info.jobDisposition = .save
            info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = url
        }
        surface.printFill = (colour || palette.isDark) ? palette.bg : nil
        defer { surface.printFill = nil }
        let operation = NSPrintOperation(view: surface, printInfo: info)
        operation.jobTitle = title.isEmpty ? "Untitled" : title
        if url != nil {
            operation.showsPrintPanel = false
            operation.showsProgressPanel = false
        }
        operation.run()
    }
}

/// Print and Save as PDF of the page on screen (the page menu and the ribbon).
enum PagePrinter {
    /// The box selected as a whole on the page on screen.
    static var selectedBox: String? { MacCanvasView.current?.selectedBoxId }

    @discardableResult
    static func print(title: String, colour: Bool) -> Bool {
        guard let canvas = MacCanvasView.current else { return false }
        canvas.withPrintoutsLoaded { canvas.printPage(title: title, colour: colour, saveTo: nil) }
        return true
    }

    /// The print panel for the selection only ("Print selection"): the page's title, then the selected content, as text on white.
    @discardableResult
    static func printSelection(title: String, html: String, text: String) -> Bool {
        guard let data = SelectionMarkup.page(title: title, html: html, text: text).data(using: .utf8),
              let attributed = NSAttributedString(html: data, documentAttributes: nil) else { return false }
        let info = (NSPrintInfo.shared.copy() as? NSPrintInfo) ?? NSPrintInfo()
        info.leftMargin = 54
        info.rightMargin = 54
        info.topMargin = 54
        info.bottomMargin = 54
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        let width = info.paperSize.width - info.leftMargin - info.rightMargin
        let view = NSTextView(frame: NSRect(x: 0, y: 0, width: width, height: 100))
        view.textContainerInset = .zero
        view.isVerticallyResizable = true
        view.textContainer?.containerSize = NSSize(width: width, height: .greatestFiniteMagnitude)
        view.textContainer?.widthTracksTextView = true
        view.textStorage?.setAttributedString(attributed)
        view.sizeToFit()
        let operation = NSPrintOperation(view: view, printInfo: info)
        operation.jobTitle = title.isEmpty ? "Untitled" : title
        operation.run()
        return true
    }

    /// The print panel for a PDF made here.
    @discardableResult
    static func printPDF(_ data: Data, title: String) -> Bool {
        guard let document = PDFDocument(data: data),
              let operation = document.printOperation(for: .shared, scalingMode: .pageScaleToFit, autoRotate: true) else { return false }
        operation.jobTitle = title.isEmpty ? "Untitled" : title
        operation.run()
        return true
    }

    /// A page that isn't on screen as a PDF, for printing a section or notebook: an unseen canvas, read-only, on white paper,
    /// saved by the print system with no panel.
    /// `done` gets it once its PDF printout pages have loaded.
    static func pdf(of page: PageSnapshot, done: @escaping (Data?) -> Void) {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(UUID().uuidString).pdf")
        let shown = MacCanvasView.current
        let view = MacCanvasView(frame: CGRect(x: 0, y: 0, width: 820, height: 1000))
        view.setHeader(title: page.title.isEmpty ? "Untitled" : page.title, subline: "", palette: .light, icon: nil, canEditIcon: false, showAddIcon: false)
        view.show(page, host: nil)
        view.layoutSubtreeIfNeeded()
        MacCanvasView.current = shown
        view.withPrintoutsLoaded {
            let current = MacCanvasView.current
            view.printPage(title: page.title, colour: false, saveTo: url)
            MacCanvasView.current = current
            let data = try? Data(contentsOf: url)
            try? FileManager.default.removeItem(at: url)
            done(data)
        }
    }

    /// The save panel, then the page as a PDF there.
    @discardableResult
    static func savePDF(title: String, colour: Bool) -> Bool {
        guard let canvas = MacCanvasView.current else { return false }
        let panel = NSSavePanel()
        panel.nameFieldStringValue = FileExport.fileName(title, ext: "pdf")
        panel.allowedContentTypes = [.pdf]
        panel.canCreateDirectories = true
        panel.begin { response in
            guard response == .OK, let url = panel.url else { return }
            canvas.withPrintoutsLoaded { canvas.printPage(title: title, colour: colour, saveTo: url) }
        }
        return true
    }
}

/// The ⋮⋮ block handle: it takes its own presses (the page and the box under it don't see them) and reports the drag in surface points.
final class MacBlockHandle: NSView {
    var image: NSImage? { didSet { needsDisplay = true } }
    var onBegan: (() -> Void)?
    var onMoved: ((CGPoint) -> Void)?
    var onEnded: ((CGPoint) -> Void)?
    /// A click without a drag: the block menu (audit #31).
    var onClick: (() -> Void)?
    private var dragged = false

    override var isFlipped: Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }

    override func draw(_ dirtyRect: NSRect) {
        guard let image else { return }
        let s = image.size
        image.draw(in: CGRect(x: (bounds.width - s.width) / 2, y: (bounds.height - s.height) / 2, width: s.width, height: s.height))
    }

    /// The open hand (the web's `.block-handle-grip { cursor: grab }`), the closed hand while held (`grabbing`).
    override func resetCursorRects() { addCursorRect(bounds, cursor: grabbedIn == nil ? .openHand : .closedHand) }

    /// Its own tracking, as the boxes': the pointer gets the hand on every move over the handle and the moment it shows
    /// under a still pointer (the box under it leaves the pointer to the handle, `MacBoxView.covered`). Leaving it, the
    /// box's tracking puts the I-beam back.
    private var tracking: NSTrackingArea?

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let tracking { removeTrackingArea(tracking) }
        let area = NSTrackingArea(rect: .zero, options: [.mouseMoved, .cursorUpdate, .mouseEnteredAndExited, .activeInActiveApp, .inVisibleRect],
                                  owner: self, userInfo: nil)
        addTrackingArea(area)
        tracking = area
    }

    private var handCursor: NSCursor { grabbedIn == nil ? .openHand : .closedHand }
    override func cursorUpdate(with event: NSEvent) { handCursor.set() }
    override func mouseMoved(with event: NSEvent) { handCursor.set() }
    override func mouseEntered(with event: NSEvent) { handCursor.set() }

    override func addCursorRect(_ rect: NSRect, cursor: NSCursor) {
        for r in CanvasCover.uncovered(rect, in: self) { super.addCursorRect(r, cursor: cursor) }
    }

    private func point(_ e: NSEvent) -> CGPoint { superview?.convert(e.locationInWindow, from: nil) ?? .zero }

    /// The open hand over the handle, the closed hand while the row is held and dragged (the web's `grab` / `grabbing`):
    /// the window's cursor rects are off until the button comes up, so the boxes passed over don't put the I-beam back.
    private func grab(_ on: Bool) {
        if on, let window {
            grabbedIn = window
            window.disableCursorRects()
            NSCursor.closedHand.set()
        } else if !on, let window = grabbedIn {
            grabbedIn = nil
            window.enableCursorRects()
            window.resetCursorRects()
        }
    }
    private weak var grabbedIn: NSWindow?

    override func mouseDown(with event: NSEvent) { dragged = false; grab(true); onBegan?() }
    override func mouseDragged(with event: NSEvent) { dragged = true; NSCursor.closedHand.set(); onMoved?(point(event)) }
    override func mouseUp(with event: NSEvent) {
        grab(false)
        if dragged { onEnded?(point(event)) } else { onClick?() }
    }
}

/// A menu item that runs a closure (the canvas's right-click menu).
private final class SurfaceMenuItem: NSMenuItem {
    private let run: () -> Void
    init(_ title: String, _ run: @escaping () -> Void) {
        self.run = run
        super.init(title: title, action: #selector(fire), keyEquivalent: "")
        target = self
    }
    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("not used") }
    @objc private func fire() { run() }
}

// MARK: Find in page

extension MacCanvasView {
    /// Every match of `query` (case and diacritics ignored) in the boxes, in reading order; each box draws its own.
    func findAll(_ query: String) -> [PageFind.Match] {
        var out: [PageFind.Match] = []
        for id in readingOrder {
            guard let view = boxViews[id] else { continue }
            let ranges = FindRules.ranges(of: query, in: view.findableText)
            view.findMatches = ranges
            view.findCurrent = nil
            out += ranges.map { PageFind.Match(box: id, range: $0) }
        }
        return out
    }

    /// Mark `match` as the current one and scroll it into view.
    func showFind(_ match: PageFind.Match?) {
        for (id, view) in boxViews { view.findCurrent = id == match?.box ? match?.range : nil }
        guard let match else { return }
        reveal(boxId: match.box, offset: match.range.location, caret: false, onlyIfHidden: true)
    }

    /// The find bar closed: no highlights left.
    func clearFind() {
        for view in boxViews.values {
            view.findMatches = []
            view.findCurrent = nil
        }
    }
}

// MARK: Pictures (docs/design/images.md phase B)

extension MacCanvasView {
    /// Read the page's picture boxes (core's `pictureBoxIds()`) and lay the boxes out again when they changed. After each
    /// `show` and each picture move; only the latest read counts.
    private func refreshPictureBoxes() {
        guard let live = host as? LivePageModel else {
            if !pictureIds.isEmpty {
                pictureIds = []
                relayout()
            }
            return
        }
        pictureReads += 1
        let read = pictureReads, page = shownID
        live.readPictureBoxIds { [weak self] ids in
            guard let self, self.pictureReads == read, self.shownID == page, ids != self.pictureIds else { return }
            self.pictureIds = ids
            self.relayout()
        }
    }

    /// A picture box's frame (surface coordinates, gutters included): its picture's top-left at `origin` (the box's x, y),
    /// as wide and tall as the picture (empty lines after it are not shown). Nil for any other box.
    private func pictureFrame(_ view: MacBoxView, at origin: CGPoint) -> CGRect? {
        guard pictureIds.contains(view.boxId), let pic = view.pictureRect else { return nil }
        return CGRect(x: origin.x - pic.minX, y: origin.y - pic.minY,
                      width: pic.maxX + MacBoxView.padX + MacBoxView.gutterRight, height: pic.maxY + MacBoxView.padY)
    }

    /// A picture box's picture (a right-click anywhere in it is on its picture).
    private func pictureOf(_ box: MacBoxView) -> BoxMedia? {
        guard pictureIds.contains(box.boxId), let r = box.pictureRect else { return nil }
        return box.mediaItem(at: CGPoint(x: r.midX, y: r.midY))
    }

    /// The picture's menu items: "Float on Page" for a picture in a box's text, "Put Back in Text" for a picture box's.
    private func pictureMenuItems(_ box: MacBoxView, _ m: BoxMedia) -> [NSMenuItem] {
        guard writeHost != nil, ImageBeside.isTopLevelImage(m) else { return [] }
        if pictureIds.contains(box.boxId) {
            let item = SurfaceMenuItem("Put Back in Text") { [weak self, weak box] in
                guard let self, let box else { return }
                self.putBackPicture(box, m)
            }
            item.setAccessibilityIdentifier("image-put-back")
            return [item]
        }
        let item = SurfaceMenuItem("Float on Page") { [weak self, weak box] in
            guard let self, let box else { return }
            self.floatPicture(box, m)
        }
        item.setAccessibilityIdentifier("image-float")
        return [item]
    }

    /// "Float on Page": the picture leaves the text for a picture box of its own, where it is drawn now.
    private func floatPicture(_ box: MacBoxView, _ m: BoxMedia) {
        guard let r = box.mediaRect(m) else { return }
        let picture = surface.convert(r, from: box)
        let target = PictureMoves.canvasTarget(picture, origin: CGPoint(x: Self.originX, y: originYNow))
        stopEditing(drop: false)
        pictureIndex(box, m) { [weak self] index in
            guard let self else { return }
            guard let index else {
                self.notify?("Couldn\u{2019}t move the picture")
                return
            }
            self.runPictureMove(from: box.boxId, index: index, to: target)
        }
    }

    /// "Put Back in Text": the picture goes into the topmost other box under its top-left (else the page's wide box, else
    /// the nearest), before the first line below the picture's top; its picture box goes.
    private func putBackPicture(_ box: MacBoxView, _ m: BoxMedia) {
        guard let r = box.mediaRect(m) else { return }
        let topLeft = surface.convert(r, from: box).origin
        let candidates: [PictureMoves.Candidate] = boxes.compactMap { b in
            guard b.id != box.boxId, let view = boxViews[b.id], view.superview != nil else { return nil }
            return PictureMoves.Candidate(id: b.id, rect: view.boxFrame, z: b.z, wide: b.wide)
        }
        guard let id = PictureMoves.putBackTarget(topLeft, among: candidates), let target = boxViews[id] else {
            notify?("There is no text to put the picture back in")
            return
        }
        let boxId = box.boxId
        stopEditing(drop: false)
        pictureIndex(box, m) { [weak self] from in
            guard let self else { return }
            guard let from else {
                self.notify?("Couldn\u{2019}t move the picture")
                return
            }
            self.openForEdit(target) { [weak self] opened in
                guard let self else { return }
                guard let opened else {
                    self.notify?("Couldn\u{2019}t move the picture")
                    return
                }
                // The line at the picture's top: before it when the picture's top is above that line, else after it.
                let p = self.surface.convert(topLeft, to: opened)
                let y = min(max(p.y, MacBoxView.gutterTop + 1), max(opened.bounds.height - 1, 1))
                let offset = opened.offset(at: CGPoint(x: max(p.x, MacBoxView.gutterLeft + 4), y: y))
                let after = p.y >= opened.lineRect(at: offset).minY
                guard let index = PictureMoves.blockIndex(opened.editor, offset: offset, after: after) else {
                    self.notify?("Couldn\u{2019}t move the picture")
                    return
                }
                self.runPictureMove(from: boxId, index: from, to: .inBox(boxId: id, index: index))
            }
        }
    }

    /// The top-level block index of picture `m` in `box` (opening the box's session when it has none).
    private func pictureIndex(_ box: MacBoxView, _ m: BoxMedia, _ done: @escaping (UInt32?) -> Void) {
        openForEdit(box) { opened in
            done(opened.flatMap { PictureMoves.blockIndex($0.editor, offset: m.offset, after: false) })
        }
    }

    /// Core's `moveImage` (one page-undo step), then the page as it is now: the open boxes' text, the picture boxes and the
    /// undo buttons.
    private func runPictureMove(from id: String, index: UInt32, to target: ImageTarget) {
        guard let host = writeHost else { return }
        PictureMoves.move(host, from: id, index: index, to: target) { [weak self] problem in
            guard let self else { return }
            if let problem { self.notify?(problem) }
            self.remoteChanged()
            self.refreshPictureBoxes()
            PageHistory.shared.refresh()
        }
    }

    /// A picture box whose picture was deleted (Delete on the selected picture) goes too: nothing is left in it.
    private func pictureBoxEmptied(_ box: MacBoxView) {
        guard pictureIds.contains(box.boxId), box === editing, box.editor != nil,
              box.shownText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        DispatchQueue.main.async { [weak self, weak box] in
            guard let self, let box, box === self.editing,
                  box.shownText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
            self.pictureIds.remove(box.boxId)
            self.stopEditing()
        }
    }

    /// Whether `p` (surface coordinates) is over the blank part of a text box: more than `ImageBeside.gap` right of the
    /// drawn text on the rows at and around it. A picture let go there floats on the canvas instead of going into the text.
    func overBlankOfText(_ view: MacBoxView, _ p: CGPoint) -> Bool {
        let local = surface.convert(p, to: view)
        guard let end = view.textEndX(near: local) else { return false }
        return local.x > end + ImageBeside.gap
    }

    /// A plain press on a top-level picture (its resize handles had their turn): past `PictureMoves.dragSlop` it is a drag.
    /// A picture box moves with the pointer; a picture in a box's text follows it as a ghost, with the drop line over the
    /// text under the pointer. Released over a box's text the picture goes in there (`.inBox`), on empty canvas it floats
    /// there (`.canvas`; a picture box just stays where it was dropped). Esc cancels. Without a move the picture is selected.
    /// True when it took the press.
    private func pictureDragged(_ box: MacBoxView, _ event: NSEvent) -> Bool {
        guard writeHost != nil, !InkTool.shared.inking, event.clickCount == 1,
              event.modifierFlags.intersection([.shift, .command, .option, .control]).isEmpty,
              !(MediaHub.shared.pageId.map { NoteTasks.shared.selectMode(on: $0) } ?? false),
              let window else { return false }
        let local = box.convert(event.locationInWindow, from: nil)
        guard let m = box.mediaItem(at: local), ImageBeside.isTopLevelImage(m), let picLocal = box.mediaRect(m) else { return false }
        let start = surface.convert(event.locationInWindow, from: nil)
        let picStart = surface.convert(picLocal, from: box)
        let isBox = pictureIds.contains(box.boxId)
        let stored = boxes.first { $0.id == box.boxId }
        let fromX: Double = stored?.x ?? 0
        let fromY: Double = Double(drawnY[box.boxId] ?? CGFloat(stored?.y ?? 0))
        var moved = false
        var cancelled = false
        var ghost: NSImageView?
        var target: (view: MacBoxView, offset: Int, after: Bool)?
        while let e = window.nextEvent(matching: [.leftMouseDragged, .leftMouseUp, .keyDown]) {
            if e.type == .keyDown {
                if e.keyCode == 53 { // Esc
                    cancelled = true
                    break
                }
                continue
            }
            let p = surface.convert(e.locationInWindow, from: nil)
            if e.type == .leftMouseUp { break }
            if !moved {
                guard hypot(p.x - start.x, p.y - start.y) > PictureMoves.dragSlop else { continue }
                moved = true
                dragging = true
                hideToolbar()
                if isBox {
                    bringToFront(box.boxId)
                } else {
                    ghost = pictureGhost(box, picLocal, at: picStart)
                }
            }
            let dx = p.x - start.x, dy = p.y - start.y
            if isBox, stored != nil {
                geometry.moveBox(box.boxId, x: max(fromX + Double(dx), 0), y: max(fromY + Double(dy), 0))
                boxes = geometry.apply(to: pageBoxes)
                relayout()
            }
            ghost?.frame = picStart.offsetBy(dx: dx, dy: dy)
            // The text under the pointer (not a picture box, not the one being dragged): the drop line there. The blank part of
            // a text box (well right of its text, e.g. the page's wide box) is canvas: the picture floats there (it used to
            // drop into the box's text at the left margin wherever it was let go).
            let under = surface.subviews.reversed().compactMap { $0 as? MacBoxView }.first { ($0 !== box || !isBox) && $0.frame.contains(p) }
            if let under, !pictureIds.contains(under.boxId), !overBlankOfText(under, p) {
                let t = blockTarget(under, surface.convert(p, to: under))
                target = (under, t.offset, t.after)
                let y = surface.convert(CGPoint(x: 0, y: t.after ? t.rect.maxY : t.rect.minY), from: under).y
                let r = surface.convert(under.boxRect, from: under)
                dropLine.layer?.backgroundColor = palette.accent.cgColor
                dropLine.frame = CGRect(x: r.minX, y: y - 1, width: r.width, height: 2)
                dropLine.isHidden = false
                surface.addSubview(dropLine, positioned: .above, relativeTo: nil)
            } else {
                target = nil
                dropLine.isHidden = true
            }
        }
        let ghostFrame = ghost?.frame ?? picStart
        ghost?.removeFromSuperview()
        dropLine.isHidden = true
        guard moved else {
            if cancelled { return true }
            // A press without a move: the picture is selected (in its box, edited).
            if selected != nil { select(nil) }
            if box === editing {
                box.selectMedia(m)
            } else {
                beginEditing(box, at: local) { [weak box] in box?.selectMedia(m) }
            }
            return true
        }
        dragging = false
        // The picture box back where it was (cancelled, or its picture goes into text and core removes the box).
        if isBox, let stored, cancelled || target != nil {
            geometry.moveBox(box.boxId, x: stored.x, y: stored.y)
            boxes = geometry.apply(to: pageBoxes)
            relayout()
        }
        if cancelled { return true }
        let boxId = box.boxId
        if let target {
            stopEditing(drop: false)
            pictureIndex(box, m) { [weak self] index in
                guard let self else { return }
                guard let index else {
                    self.notify?("Couldn\u{2019}t move the picture")
                    return
                }
                self.openForEdit(target.view) { [weak self] opened in
                    guard let self else { return }
                    guard let opened, let at = PictureMoves.blockIndex(opened.editor, offset: target.offset, after: target.after) else {
                        self.notify?("Couldn\u{2019}t move the picture")
                        return
                    }
                    // Dropped just before or after itself: nothing moves.
                    if opened.boxId == boxId, at == index || at == index + 1 { return }
                    self.runPictureMove(from: boxId, index: index, to: .inBox(boxId: opened.boxId, index: at))
                }
            }
            return true
        }
        if isBox {
            // Empty canvas: the picture box stays where it was dropped.
            geometry.commit(boxId)
            return true
        }
        let to = PictureMoves.canvasTarget(ghostFrame, origin: CGPoint(x: Self.originX, y: originYNow))
        stopEditing(drop: false)
        pictureIndex(box, m) { [weak self] index in
            guard let self else { return }
            guard let index else {
                self.notify?("Couldn\u{2019}t move the picture")
                return
            }
            self.runPictureMove(from: boxId, index: index, to: to)
        }
        return true
    }

    /// The picture as it is drawn, half see-through, at `frame` (surface coordinates): what follows the pointer in a drag.
    private func pictureGhost(_ box: MacBoxView, _ rect: CGRect, at frame: CGRect) -> NSImageView? {
        guard let rep = box.bitmapImageRepForCachingDisplay(in: rect) else { return nil }
        box.cacheDisplay(in: rect, to: rep)
        let image = NSImage(size: rect.size)
        image.addRepresentation(rep)
        let view = NSImageView(frame: frame)
        view.image = image
        view.imageScaling = .scaleAxesIndependently
        view.alphaValue = 0.7
        surface.addSubview(view, positioned: .above, relativeTo: nil)
        return view
    }
}

// MARK: Paste with nothing focused

extension MacCanvasView {
    private static var pasteMonitor: Any?

    /// ⌘V with nothing focused (no box, field or box selection has the keyboard) pastes on the page, as the web's canvas does
    /// (audit #28): copied boxes, or text and pictures as a new box, near the top left of what is in view.
    static func installPasteMonitor() {
        guard pasteMonitor == nil else { return }
        pasteMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command, event.charactersIgnoringModifiers == "v",
                  let canvas = MacCanvasView.current, canvas.pasteWithNothingFocused(event) else { return event }
            return nil
        }
    }

    private func pasteWithNothingFocused(_ event: NSEvent) -> Bool {
        guard writeHost != nil, let window, event.window === window, !isHiddenOrHasHiddenAncestor,
              !(ShellBridge.shared.shell?.hasOverlay ?? false) else { return false }
        let responder = window.firstResponder
        // A text field, a box or the canvas itself (a selected box) has the keyboard: their own paste.
        if responder is NSText || responder is NSTextField || responder is MacBoxView || responder === self { return false }
        let board = NSPasteboard.general
        let hasText = board.string(forType: .string)?.isEmpty == false || board.string(forType: .html)?.isEmpty == false
        guard BoxClipboard.canPaste || hasText || PlatformMedia.hasMedia(board) else { return false }
        let visible = scroll.contentView.bounds
        pasteOnCanvas(at: CGPoint(x: Self.originX + 20, y: max(visible.minY + 40, originYNow + 20)))
        return true
    }
}
