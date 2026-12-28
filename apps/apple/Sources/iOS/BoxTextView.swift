import NotiveloCore
import UIKit
import UIKit.UIGestureRecognizerSubclass

/// A position in a box's view text: a UTF-16 offset (EDITOR.md 10.1).
final class BoxTextPosition: UITextPosition {
    let offset: Int
    init(_ offset: Int) { self.offset = offset }
}

final class BoxTextRange: UITextRange {
    let lo: Int
    let hi: Int
    init(_ a: Int, _ b: Int) {
        lo = min(a, b)
        hi = max(a, b)
    }
    override var start: UITextPosition { BoxTextPosition(lo) }
    override var end: UITextPosition { BoxTextPosition(hi) }
    override var isEmpty: Bool { lo == hi }
}

final class BoxSelectionRect: UITextSelectionRect {
    private let r: CGRect
    private let first: Bool
    private let last: Bool
    init(_ rect: CGRect, first: Bool, last: Bool) {
        r = rect
        self.first = first
        self.last = last
    }
    override var rect: CGRect { r }
    override var writingDirection: NSWritingDirection { .natural }
    override var containsStart: Bool { first }
    override var containsEnd: Bool { last }
    override var isVertical: Bool { false }
}

/// One text box of the page canvas: TextKit 2 layout of the box's text (an
/// `NSTextLayoutManager` and `NSTextContentStorage` it owns), drawn by the view itself.
///
/// Read-only until an editor is attached (`attach(_:)`): then the view draws the session's state
/// and adopts `UITextInput` by EDITOR.md 10.3. Offsets are UTF-16 units of the session's
/// `textForView()`; the drawn string has the same characters at the same offsets (BoxText.swift),
/// so TextKit 2 answers every geometry question and the engine owns text, selection, composition.
final class BoxTextView: UIView, UITextInput {
    let boxId: String
    /// A box's border + padding (1 + 6 top/bottom, 1 + 10 sides): text at x = 11 lines up with the title.
    static let pad = UIEdgeInsets(top: 7, left: 11, bottom: 7, right: 11)
    /// Where the text starts: the padding plus the first block's own top margin.
    private var inset: UIEdgeInsets {
        UIEdgeInsets(top: Self.pad.top + rendering.topMargin, left: Self.pad.left, bottom: Self.pad.bottom + rendering.bottomMargin, right: Self.pad.right)
    }

    var tasks: [String: TaskLine] = [:]
    var pageTitles: [String: String] = [:]
    var decor: [String: TaskDecor] = [:]
    /// The page has rule lines or a grid on: the text is set on their 28 pt unit (`BoxTextRenderer.ruled`).
    var ruled = false {
        didSet { if ruled != oldValue { rerender() } }
    }
    /// The page's palette (Hybrid: the light one); text, markers and chrome use it.
    var palette: Palette = .light {
        didSet { tintColor = palette.text }
    }
    /// The box is selected as a whole (not edited): an accent outline; Delete, copy and cut act on it.
    var selectedBox = false {
        didSet { if selectedBox != oldValue { setNeedsDisplay() } }
    }
    /// The box is being edited: opaque `--bg`, `--border-strong` border, move bar and width handle.
    var chrome = false {
        didSet {
            guard chrome != oldValue else { return }
            updateChrome()
        }
    }
    private let moveBar = CALayer()
    private let widthHandle = CALayer()
    /// The bottom-right corner grip (resizes the width too: a text box's height follows its text).
    private let cornerGrip = CAShapeLayer()
    /// Cmd+K was pressed (the canvas shows the link editor).
    var onLinkKey: (() -> Void)?
    /// The height changed (the box grows with its text).
    var onHeightChange: ((BoxTextView) -> Void)?
    /// Escape (a hardware keyboard) with no menu open: the canvas selects the box.
    var onEscape: ((BoxTextView) -> Void)?
    /// The canvas's actions for the selected picture's edit menu ("Float on Page", "Put Back in Text"; images phase B).
    var onPictureMenu: ((BoxTextView, BoxMedia) -> [UIMenuElement])?
    /// The caret moved or the text changed while editing (the canvas keeps the caret in view).
    var onCaretChange: ((BoxTextView) -> Void)?
    private(set) var contentHeight: CGFloat = 28

    private let contentStorage = NSTextContentStorage()
    private let layoutManager = NSTextLayoutManager()
    private let container = NSTextContainer(size: CGSize(width: 600, height: CGFloat.greatestFiniteMagnitude))
    private var rendering = BoxRendering.empty
    private var shownContent: [ContentNode]?
    private var shownDocJSON: String?
    private var layoutWidth: CGFloat = 0

    // Editing
    private(set) var editor: BoxEditor?
    /// The view's text (what UITextInput reads), the session's `textForView()`.
    private var text: NSString = ""
    private var sel = (lo: 0, hi: 0)
    /// The misspelled words of the box while it is edited (`BoxSpeller`), and the one a tap asked the edit menu to correct.
    private var spellIssues: [SpellIssue] = []
    private var spellMenuIssue: SpellIssue?
    /// A table column being dragged: the column and the width the finger is at.
    private var columnPreview: (col: Int, width: CGFloat)?
    private var marked: (lo: Int, hi: Int)?
    private var suggestion: EditorSuggestion?
    private var interaction: UITextInteraction?
    /// UIKit is setting the selection (`selectedTextRange`): see `selectByPlatform`.
    private var platformSelecting = false
    /// The keyboard's undo (shake, three-finger swipe, the shortcut bar) is the page's one undo (`PageUndoManager`).
    private let pageUndoManager = PageUndoManager()
    /// Presses this view handled itself (their ends don't go to super either).
    private var handledPresses = Set<UIPress>()

    weak var inputDelegate: UITextInputDelegate?
    lazy var tokenizer: UITextInputTokenizer = {
        guard BoxTextView.traceOn else { return UITextInputStringTokenizer(textInput: self) }
        let t = TracingTokenizer(textInput: self)
        t.log = { [weak self] in self?.trace($0) }
        return t
    }()
    var markedTextStyle: [NSAttributedString.Key: Any]?

    init(boxId: String) {
        self.boxId = boxId
        super.init(frame: .zero)
        backgroundColor = .clear
        isOpaque = false
        contentMode = .redraw
        accessibilityIdentifier = "box:\(boxId)"
        // iPad pointer: a task's circle (and, while selecting, a whole task line) is a button: the pointer takes its shape.
        addInteraction(UIPointerInteraction(delegate: self))
        // A box is one element for VoiceOver (and UI tests: TemplateOverlayTests taps it): "Text box", its text as the value.
        isAccessibilityElement = true
        accessibilityLabel = "Text box"
        container.lineFragmentPadding = 0
        layoutManager.textContainer = container
        contentStorage.addTextLayoutManager(layoutManager)
        if contentStorage.textStorage == nil { contentStorage.textStorage = NSTextStorage() }
        tintColor = palette.text
        moveBar.cornerRadius = 6
        moveBar.maskedCorners = [.layerMinXMinYCorner, .layerMaxXMinYCorner]
        widthHandle.cornerRadius = 2.5
        moveBar.isHidden = true
        widthHandle.isHidden = true
        cornerGrip.isHidden = true
        cornerGrip.fillColor = nil
        cornerGrip.lineWidth = 1.5
        cornerGrip.lineCap = .round
        layer.addSublayer(moveBar)
        layer.addSublayer(widthHandle)
        layer.addSublayer(cornerGrip)
        addGestureRecognizer(titleTap)
        let mediaTap = UITapGestureRecognizer(target: self, action: #selector(mediaTapped(_:)))
        mediaTap.cancelsTouchesInView = false
        mediaTap.delegate = self
        addGestureRecognizer(mediaTap)
        let mediaDouble = UITapGestureRecognizer(target: self, action: #selector(mediaDoubleTapped(_:)))
        mediaDouble.numberOfTapsRequired = 2
        mediaDouble.cancelsTouchesInView = false
        mediaDouble.delegate = self
        addGestureRecognizer(mediaDouble)
        let spellTap = UITapGestureRecognizer(target: self, action: #selector(spellTapped(_:)))
        spellTap.cancelsTouchesInView = false
        spellTap.delaysTouchesEnded = false
        spellTap.delegate = self
        addGestureRecognizer(spellTap)
        touchProbe.onTouch = { [weak self] t, phase, many in self?.noteTouch(t, phase, many) }
        addGestureRecognizer(touchProbe)
        NotificationCenter.default.addObserver(self, selector: #selector(mediaLoaded(_:)), name: MediaCache.loaded, object: nil)
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        moveBar.frame = CGRect(x: -1, y: -9, width: bounds.width + 2, height: 12)
        widthHandle.frame = CGRect(x: bounds.width - 2.5, y: bounds.height / 2 - 16, width: 5, height: 32)
        let grip = UIBezierPath()
        let w = bounds.width, h = bounds.height
        grip.move(to: CGPoint(x: w - 4, y: h - 11))
        grip.addLine(to: CGPoint(x: w - 11, y: h - 4))
        grip.move(to: CGPoint(x: w - 4, y: h - 6.5))
        grip.addLine(to: CGPoint(x: w - 6.5, y: h - 4))
        cornerGrip.frame = bounds
        cornerGrip.path = grip.cgPath
        CATransaction.commit()
    }

    private func updateChrome() {
        moveBar.backgroundColor = palette.bgPressed.cgColor
        widthHandle.backgroundColor = palette.borderStrong.cgColor
        cornerGrip.strokeColor = palette.textMuted.cgColor
        moveBar.isHidden = !chrome
        widthHandle.isHidden = !chrome
        cornerGrip.isHidden = !chrome
        setNeedsDisplay()
    }

    /// The plain text drawn (to find a box by its words, CI).
    var shownText: String { rendering.string.string }

    override var accessibilityValue: String? {
        get { shownText }
        set {}
    }

    override var accessibilityLabel: String? {
        get { Self.traceOn ? "Text box TRACE " + tapTrace.joined(separator: " | ") : "Text box" }
        set {}
    }

    // MARK: Taps on the text (UITextInteraction)

    /// `-traceTaps YES` (TapLineEndTests): the tap path's calls and answers, read back as the box's accessibility label.
    static let traceOn = UserDefaults.standard.bool(forKey: "traceTaps")
    private var tapTrace: [String] = []

    fileprivate func trace(_ s: @autoclosure () -> String) {
        guard Self.traceOn else { return }
        tapTrace.append(s())
        if tapTrace.count > 80 { tapTrace.removeFirst(tapTrace.count - 80) }
    }

    /// The finger on the text: where it went down (view coordinates), when, when it lifted, and whether it moved (or
    /// another finger joined). From `touchProbe`, which sees every touch whichever recognizer takes it.
    private var touch: (point: CGPoint, began: TimeInterval, ended: TimeInterval?, moved: Bool)?
    private let touchProbe = TouchProbe(target: nil, action: nil)

    private func noteTouch(_ t: UITouch, _ phase: UITouch.Phase, _ many: Bool) {
        let p = t.location(in: self)
        switch phase {
        case .began:
            if Self.traceOn { tapTrace.removeAll() }
            touch = (p, t.timestamp, nil, many)
            trace("down \(Int(p.x)),\(Int(p.y)) sel \(sel.lo)-\(sel.hi)")
        case .moved:
            if let d = touch, many || hypot(p.x - d.point.x, p.y - d.point.y) > 10 { touch?.moved = true }
        default:
            touch?.ended = t.timestamp
            trace("up \(Int(p.x)),\(Int(p.y))")
        }
    }

    /// Where a caret UIKit sets (`selectedTextRange`) right after a tap goes: `o` kept on the row under the finger, and right
    /// of that row's end, the row's end. UITextInteraction places a tap's caret itself (its own hit test and word snapping,
    /// not only `closestPosition(to:)`), and right of a line's end it gave the offset after the break: the caret went to the
    /// start of the NEXT line. Anything but a fresh, still tap (a drag, the loupe, a second finger) is left as UIKit set it.
    private func tapCaret(_ o: Int) -> Int {
        guard let t = touch, !t.moved else { return o }
        let now = ProcessInfo.processInfo.systemUptime
        guard now - t.began < 2, now - (t.ended ?? now) < 0.6 else { return o }
        let local = CGPoint(x: t.point.x - inset.left, y: t.point.y - inset.top)
        guard local.y >= 0, let row = LineHit.row(at: local, layout: layoutManager, storage: contentStorage, text: text) else { return o }
        return local.x >= row.endX ? row.end : LineHit.clamp(o, to: row)
    }

    func tableState() -> TableState? { editor?.session.tableState() }
    func codeLanguage() -> String? { editor?.session.codeLanguage() }
    func codeLanguages() -> [CodeLanguage] { editor?.session.codeLanguages() ?? [] }
    func columnWidths() -> [Double]? { editor?.session.columnWidths() }
    func activeState() -> ViewActive? { editor?.session.viewRender().active }

    /// An engine command (`EditorSession.command`) from the ribbon or a menu, sent like any edit.
    @discardableResult
    func command(_ name: String, _ argsJSON: String) -> Bool {
        guard editor != nil else { return false }
        return engine(fromProtocol: false) { s in Self.run(name, argsJSON, s) } ?? false
    }

    func typeText(_ s: String) {
        guard editor != nil else { return }
        _ = engine(fromProtocol: false) { session in session.insertText(text: s) }
    }

    func backspaceKey() {
        guard editor != nil else { return }
        _ = engine(fromProtocol: false) { session in session.key(chord: "Backspace") }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    private var renderer: BoxTextRenderer {
        BoxTextRenderer(tasks: tasks, pageTitles: pageTitles, width: layoutWidth, palette: palette, decor: decor, ruled: ruled)
    }

    // MARK: Content

    /// The box's width in page units; lays the text out again when it changes.
    func setWidth(_ width: CGFloat) {
        let w = max(width - Self.pad.left - Self.pad.right, 20)
        guard w != layoutWidth else { return }
        layoutWidth = w
        container.size = CGSize(width: w, height: .greatestFiniteMagnitude)
        rerender()
    }

    /// Read-only content (the core's typed box content). Ignored once an editor is attached.
    func show(content: [ContentNode]) {
        guard editor == nil, content != shownContent else { return }
        shownContent = content
        apply(renderer.render(BoxNode.document(content: content)))
    }

    /// Draw again (task titles or page titles changed, or the width).
    func rerender() {
        if editor != nil {
            shownDocJSON = nil
            reloadFromEngine(notify: isFirstResponder)
        } else if let content = shownContent {
            apply(renderer.render(BoxNode.document(content: content)))
        }
    }

    private func apply(_ r: BoxRendering) {
        rendering = r
        // A box not open in the engine is hit-tested against this text (`closestOffset`, `linkTarget`): left empty, every tap
        // read offset 0 and a link in it never opened (Devon: links don't open on iPhone, only with Cmd on the Mac).
        if editor == nil { text = r.string.string as NSString }
        contentStorage.performEditingTransaction {
            contentStorage.textStorage?.setAttributedString(r.string)
        }
        layoutManager.ensureLayout(for: layoutManager.documentRange)
        syncFolds()
        setNeedsDisplay()
        let used = layoutManager.usageBoundsForTextContainer.height
        // The editor keeps an empty paragraph after a last block that isn't one (a task line, an image …): about a line on phones.
        let trailing: CGFloat = BoxTextRenderer.phoneChips && r.string.string.hasSuffix(BoxTextRenderer.object) ? 25 : 0
        var h = max(ceil(used) + inset.top + inset.bottom + trailing, 41.2)
        // Phones: an empty box is one placeholder line ("Type '/' for commands…"), shorter than a box with text.
        if emptyOnPhone(r) { h = 35 }
        if h != contentHeight {
            contentHeight = h
            onHeightChange?(self)
        }
    }

    // MARK: Drawing

    /// An empty box on a phone: the web shows "Type '/' for commands…" in it.
    private func emptyOnPhone(_ r: BoxRendering) -> Bool {
        BoxTextRenderer.phoneChips && !chrome && r.blank
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        let inset = self.inset
        let p = palette
        // Drawing mode keeps the page clean: no "Type '/' for commands…".
        let drawing = InkTool.shared.barOpen
        if emptyOnPhone(rendering), !drawing {
            let f = renderer.font(16.5)
            NSAttributedString(string: "Type '/' for commands…", attributes: [.font: f, .foregroundColor: p.textPlaceholder])
                .draw(at: CGPoint(x: Self.pad.left, y: Self.pad.top + (28 - f.lineHeight) / 2))
        } else if rendering.blank, !drawing, let line = lineBox(0) {
            // iPad boxes, and a box being edited: the lone empty line shows it too (LOOK.md 2.3), on the line's baseline.
            let f = renderer.font(renderer.bodySize)
            NSAttributedString(string: "Type '/' for commands…", attributes: [.font: f, .foregroundColor: p.textPlaceholder])
                .draw(at: CGPoint(x: inset.left, y: line.baseline - f.ascender))
        }
        if chrome {
            let box = UIBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), cornerRadius: 6)
            p.bg.setFill()
            box.fill()
            p.borderStrong.setStroke()
            box.lineWidth = 1
            box.stroke()
        }
        for d in rendering.decorations { drawDecoration(d, inset: inset) }
        if selectedBox {
            let outline = UIBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), cornerRadius: 6)
            p.accent.withAlphaComponent(0.08).setFill()
            outline.fill()
            p.accent.setStroke()
            outline.lineWidth = 2
            outline.stroke()
        }
        // Look mode (CI): the simulator shows no UIKit selection without a keyboard, so draw the
        // engine's selection as the web does (accent, soft).
        if LookData.state != nil, editor != nil, sel.hi > sel.lo {
            p.accent.withAlphaComponent(0.16).setFill()
            for r in selectionRects(for: BoxTextRange(sel.lo, sel.hi)).map(\.rect) { UIRectFill(r) }
        }
        drawPicks()
        drawRemoteTint()
        drawFindMatches()
        layoutManager.enumerateTextLayoutFragments(from: layoutManager.documentRange.location, options: [.ensuresLayout]) { fragment in
            let frame = fragment.layoutFragmentFrame.offsetBy(dx: inset.left, dy: inset.top)
            if frame.intersects(rect.insetBy(dx: -20, dy: -20)) {
                fragment.draw(at: frame.origin, in: ctx)
            }
            return true
        }
        drawSpelling(in: ctx)
        for marker in rendering.markers {
            guard let line = lineBox(marker.offset) else { continue }
            let x = inset.left + marker.x
            switch marker.kind {
            case let .text(text):
                let font = text.attribute(.font, at: 0, effectiveRange: nil) as? UIFont ?? .systemFont(ofSize: 16)
                let w = text.size().width
                text.draw(at: CGPoint(x: max(x - w - 5, 0), y: line.baseline - font.ascender))
            case let .checkbox(checked):
                let r = CGRect(x: x - 8 - 15, y: line.top + (line.height - 15) / 2, width: 15, height: 15)
                let path = UIBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), cornerRadius: 2.5)
                if checked {
                    p.accent.setFill()
                    path.fill()
                    UIImage.lucide("check", size: 11, color: .white)?.draw(at: CGPoint(x: r.minX + 2, y: r.minY + 2))
                } else {
                    p.bg.setFill()
                    path.fill()
                    p.textMuted.setStroke()
                    path.lineWidth = 1
                    path.stroke()
                }
            case let .bullet(depth):
                let cx = x - 12.5, cy = line.baseline - 4.6
                let r = CGRect(x: cx - 2.75, y: cy - 2.75, width: 5.5, height: 5.5)
                p.text.setFill()
                p.text.setStroke()
                switch depth {
                case 0: UIBezierPath(ovalIn: r).fill()
                case 1:
                    let c = UIBezierPath(ovalIn: r.insetBy(dx: 0.5, dy: 0.5))
                    c.lineWidth = 1
                    c.stroke()
                default: UIRectFill(r.insetBy(dx: 0.25, dy: 0.25))
                }
            case .fold:
                break // drawn by `syncFolds` (outside the view's bounds)
            case let .toggle(open):
                let cy = line.top + line.height / 2
                let tri = UIBezierPath()
                if open {
                    tri.move(to: CGPoint(x: x - 19.5, y: cy - 1.5))
                    tri.addLine(to: CGPoint(x: x - 10.5, y: cy - 1.5))
                    tri.addLine(to: CGPoint(x: x - 15, y: cy + 4.5))
                } else {
                    tri.move(to: CGPoint(x: x - 17, y: cy - 4.5))
                    tri.addLine(to: CGPoint(x: x - 17, y: cy + 4.5))
                    tri.addLine(to: CGPoint(x: x - 11, y: cy))
                }
                tri.close()
                p.textMuted.setFill()
                tri.fill()
            }
        }
        if chrome, let m = selectedMedia, let r = mediaRect(m) { BoxPainter(palette: p).mediaSelection(m, rect: r) }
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
        return CGRect(x: inset.left + m.x, y: line.top, width: m.size.width, height: m.size.height)
    }

    /// The image or file card selected as a node (a tap on it).
    var selectedMedia: BoxMedia? {
        guard editor != nil, sel.hi == sel.lo + 1 else { return nil }
        return rendering.media.first { $0.offset == sel.lo }
    }

    /// The handle of the selected image at `p` (view coordinates), with the picture's rect.
    func imageHandle(at p: CGPoint) -> (handle: ImageHandle, rect: CGRect, aspect: CGFloat, maxWidth: CGFloat)? {
        guard chrome, let m = selectedMedia, m.kind == .image, let r = mediaRect(m), m.size.width > 0,
              let h = ImageHandle.at(p, in: r, pad: 14) else { return nil }
        return (h, r, m.size.height / m.size.width, max(layoutWidth - m.x, 80))
    }

    /// The picture (view coordinates) of a top-level image whose blank band beside it holds `p` (`ImageBeside`), if any.
    func pictureBeside(_ p: CGPoint) -> CGRect? {
        for m in rendering.media where ImageBeside.isTopLevelImage(m) {
            if let r = mediaRect(m), ImageBeside.inBand(picture: r, right: bounds.maxX, point: p) { return r }
        }
        return nil
    }

    /// The column edge of the caret's table under `p` (view coordinates): the column left of it and its width. A drag of it sets the
    /// column's width (the web's resizable table).
    func tableEdge(at p: CGPoint) -> (col: Int, width: CGFloat)? {
        guard chrome, editor != nil, tableState() != nil else { return nil }
        return TableColumns.hit(rendering.decorations, caret: sel.lo, point: p, insetLeft: inset.left, layoutWidth: layoutWidth,
                                lineTop: { [self] in lineBox($0)?.top }, slop: 14)
    }

    /// While a column edge is dragged: the table is drawn with the column at `width`; nil ends the preview.
    func previewColumn(_ col: Int, width: CGFloat?) {
        columnPreview = width.map { (col, $0) }
        setNeedsDisplay()
    }

    /// The drag ended: the width goes to the engine (one undo step).
    func commitColumn(_ col: Int, width: CGFloat, from start: CGFloat) {
        columnPreview = nil
        guard abs(width - start) >= 1 else { setNeedsDisplay(); return }
        runCommand("setColumnWidth", ["col": col, "width": Double(max(width, TableColumns.minWidth).rounded())])
        setNeedsDisplay()
    }

    /// Resize the selected image (the web's resize handles): the width, and the height that keeps its shape.
    /// `more` is a later width of the same drag: the engine keeps the whole drag as one undo step.
    func resizeImage(width: CGFloat, aspect: CGFloat, more: Bool) {
        let w = max(width, 80).rounded()
        runCommand("setImageWidth", ["width": w, "height": (w * aspect).rounded(), "more": more])
    }

    private func selectMedia(_ m: BoxMedia) {
        guard editor != nil else { return }
        selectByPlatform(BoxTextRange(m.offset, m.offset + 1), notify: true)
    }

    @objc private func mediaTapped(_ tap: UITapGestureRecognizer) {
        guard let m = mediaItem(at: tap.location(in: self)) else { return }
        if m.kind == .file { MediaHub.shared.openFile(url: m.src, name: m.name) }
        // After the text interaction's own tap (it puts the caret next to the line): select the node.
        DispatchQueue.main.async { [weak self] in self?.selectMedia(m) }
    }

    @objc private func mediaDoubleTapped(_ tap: UITapGestureRecognizer) {
        guard let m = mediaItem(at: tap.location(in: self)), m.kind == .image else { return }
        MediaHub.shared.openImage(src: m.src, name: m.name)
    }

    /// The pictures in the box (their sources), for printing.
    var imageSources: [String] { rendering.media.filter { $0.kind == .image }.map(\.src) }

    /// A picture arrived (or failed): draw again if this box shows it.
    @objc private func mediaLoaded(_ note: Notification) {
        guard let src = note.userInfo?["src"] as? String, rendering.media.contains(where: { $0.src == src }) else { return }
        rerender()
    }

    /// The line that starts at `offset`: its top, height and baseline in view coordinates.
    private func lineBox(_ offset: Int) -> (top: CGFloat, height: CGFloat, baseline: CGFloat)? {
        guard let loc = location(offset), let fragment = layoutManager.textLayoutFragment(for: loc),
              let line = fragment.textLineFragments.first else { return nil }
        let frame = fragment.layoutFragmentFrame
        let bounds = line.typographicBounds
        let top = inset.top + frame.minY + bounds.minY
        return (top, bounds.height, inset.top + frame.minY + bounds.minY + line.glyphOrigin.y)
    }

    /// The bottom of the line holding the character before `offset`, in view coordinates.
    private func lineBottom(_ offset: Int) -> CGFloat? {
        guard let loc = location(max(offset - 1, 0)), let fragment = layoutManager.textLayoutFragment(for: loc),
              let line = fragment.textLineFragments.last else { return nil }
        return inset.top + fragment.layoutFragmentFrame.minY + line.typographicBounds.maxY
    }

    private func drawDecoration(_ d: BoxDecoration, inset: UIEdgeInsets) {
        guard d.to > d.from, let first = lineBox(d.from), let bottom = lineBottom(d.to) else { return }
        let p = palette
        let left = inset.left + d.left
        let right = inset.left + layoutWidth - d.right
        switch d.kind {
        case let .callout(emoji):
            let r = CGRect(x: left, y: first.top - d.topPad, width: right - left, height: bottom - first.top + d.topPad + d.bottomPad)
            let path = UIBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), cornerRadius: 8)
            p.bgSubtle.setFill()
            path.fill()
            p.border.setStroke()
            path.lineWidth = 1
            path.stroke()
            let e = NSAttributedString(string: emoji, attributes: [.font: UIFont.systemFont(ofSize: 19)])
            let s = e.size()
            e.draw(at: CGPoint(x: left + 13 + (28 - s.width) / 2, y: r.minY + 13 + (28 - s.height) / 2))
        case let .code(language):
            let r = CGRect(x: left, y: first.top - d.topPad, width: right - left, height: bottom - first.top + d.topPad + d.bottomPad)
            let path = UIBezierPath(roundedRect: r.insetBy(dx: 0.5, dy: 0.5), cornerRadius: 8)
            p.bgSubtle.setFill()
            path.fill()
            p.border.setStroke()
            path.lineWidth = 1
            path.stroke()
            let label = BoxPainter.codeLabel(language)
            let attrs: [NSAttributedString.Key: Any] = [.font: WebType.ui(12), .foregroundColor: p.text2]
            NSAttributedString(string: label, attributes: attrs).draw(at: CGPoint(x: left + 14, y: r.minY + 9))
            let copy = NSAttributedString(string: "Copy", attributes: attrs)
            copy.draw(at: CGPoint(x: right - 14 - copy.size().width, y: r.minY + 9))
        case .quote:
            p.borderStrong.setFill()
            UIRectFill(CGRect(x: left, y: first.top - d.topPad, width: 3, height: bottom - first.top + d.topPad + d.bottomPad))
        case let .guide(done):
            let path = UIBezierPath()
            path.move(to: CGPoint(x: left + 1, y: first.top - 4))
            path.addLine(to: CGPoint(x: left + 1, y: bottom + 4))
            path.lineWidth = 2
            if done { path.setLineDash([4, 3], count: 2, phase: 0) }
            p.border.setStroke()
            path.stroke()
        case let .table(rows, heights, fixed):
            let top = first.top - d.topPad
            let width = right - left
            let cols = max(rows.map(\.count).max() ?? 1, 1)
            let colWs = TableColumns.widths(total: width, cols: cols, fixed: TableColumns.previewed(fixed, columnPreview))
            let xs = TableColumns.edges(colWs, left: left)
            var y = top
            var ys: [CGFloat] = [top]
            for (i, row) in rows.enumerated() {
                let h = heights.indices.contains(i) ? heights[i] : 40.2
                for (j, cell) in row.enumerated() {
                    let colW = colWs[min(j, cols - 1)]
                    let r = CGRect(x: xs[min(j, cols - 1)], y: y, width: colW, height: h)
                    if cell.1 {
                        p.bgSubtle.setFill()
                        UIRectFill(r)
                    }
                    let text = BoxTextRenderer.cellText(cell.0, header: cell.1, color: p.text)
                    let textTop = BoxTextRenderer.cellTextTop(header: cell.1, ruled: d.ruled)
                    text.draw(with: CGRect(x: r.minX + 10, y: r.minY + textTop, width: colW - 20, height: h), options: .usesLineFragmentOrigin, context: nil)
                }
                y += h
                ys.append(y)
            }
            p.border.setFill()
            // On rule lines the borders take no room: each row's is its own last point (the web's inset shadow).
            for yy in ys { UIRectFill(CGRect(x: left, y: d.ruled ? max(yy - 1, top) : yy, width: xs[cols] - left, height: 1)) }
            for j in 0...cols { UIRectFill(CGRect(x: min(xs[j], right - 1), y: top, width: 1, height: y - top + (d.ruled ? 0 : 1))) }
        }
    }

    // MARK: Task titles

    private var titleField: TaskTitleField?
    private var titleTask: String?
    private lazy var titleTap: UITapGestureRecognizer = {
        let t = UITapGestureRecognizer(target: self, action: #selector(titleTapped(_:)))
        t.cancelsTouchesInView = false
        t.delegate = self
        return t
    }()

    /// The task whose title is under `p` (view coordinates).
    func titleHit(at p: CGPoint) -> String? {
        for t in rendering.taskTitles {
            guard let line = lineBox(t.offset) else { continue }
            if CGRect(x: inset.left + t.x, y: line.top + 11, width: max(t.width, 30), height: 34).contains(p) { return t.id }
        }
        return nil
    }

    /// The chip (flag, due date, assignee, Add checklist, checklist count, open) under `p` (view coordinates), and its task:
    /// the row is one picture, so its chips are found here (BoxRender records where it drew them). Each chip answers taps
    /// in at least 44 x 44 pt around where it is drawn (Apple's touch minimum); where two targets overlap the nearer chip wins.
    func taskChip(at p: CGPoint) -> (id: String, kind: BoxTaskChip.Kind, rect: CGRect)? {
        var best: (id: String, kind: BoxTaskChip.Kind, rect: CGRect, distance: CGFloat)?
        for t in rendering.taskTitles {
            guard !t.chips.isEmpty, let line = lineBox(t.offset) else { continue }
            let left = inset.left + t.x - 26
            for c in t.chips {
                let r = CGRect(x: left + c.x, y: line.top + 11, width: c.width, height: 34)
                let target = r.insetBy(dx: -max(2, (44 - r.width) / 2), dy: -max(0, (44 - r.height) / 2))
                guard target.contains(p) else { continue }
                let d = abs(p.x - r.midX) + abs(p.y - r.midY)
                if best == nil || d < best!.distance { best = (t.id, c.kind, r, d) }
            }
        }
        return best.map { ($0.id, $0.kind, $0.rect) }
    }

    /// The checklist item whose box is under `p` (view coordinates): its line's offset in the view text (for
    /// `EditorSession.toggleChecked`). The box is drawn, not a control (`draw`), so it is found here. It answers taps a
    /// little wider than drawn and 44 pt tall (Apple's touch minimum), stopping short of the text 8 pt to its right.
    func checkbox(at p: CGPoint) -> Int? {
        // Items sit closer than 44 pt, so the targets overlap: the nearest box answers.
        var best: (offset: Int, dy: CGFloat)?
        for m in rendering.markers {
            guard case .checkbox = m.kind, let line = lineBox(m.offset), line.height > 1 else { continue }
            let r = CGRect(x: inset.left + m.x - 8 - 15, y: line.top + (line.height - 15) / 2, width: 15, height: 15)
            let target = CGRect(x: r.minX - 12, y: r.midY - 22, width: r.width + 12 + 5, height: 44)
            let dy = abs(p.y - r.midY)
            if target.contains(p), dy < (best?.dy ?? .greatestFiniteMagnitude) { best = (m.offset, dy) }
        }
        return best?.offset
    }

    /// A tap on a task chip is the page's, never the text's: while the box is edited the text view's own recognizers
    /// (caret placement, selection) took the touch and the chip did nothing. Touches on a chip pass through to the canvas,
    /// whose tap handles chips (PageCanvasView.tapped); everything else is the text's as before.
    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        if event?.type == .touches, isUserInteractionEnabled, !isHidden, taskChip(at: point) != nil { return nil }
        // So is a checklist item's box: the canvas's tap ticks it (the text would only place the caret beside it).
        if event?.type == .touches, isUserInteractionEnabled, !isHidden, checkbox(at: point) != nil { return nil }
        // A link (address or page pill) is the page's too: a tap shows its Open / Copy link / Edit link bubble and a long press
        // the same as a menu, instead of placing the caret in it. A tap beside the glyphs still reaches the text.
        if event?.type == .touches, isUserInteractionEnabled, !isHidden, linkTarget(at: point) != nil { return nil }
        // And the blank band well right of a picture: the canvas's tap starts a new box there (ImageBeside, images phase A).
        if event?.type == .touches, isUserInteractionEnabled, !isHidden, pictureBeside(point) != nil { return nil }
        // An iPad pointer (trackpad, mouse) over a drawn control (task circle, fold arrow, chip, checklist box, picture or file
        // card) isn't over text: it passes to the canvas, which shows the system pointer, not the text interaction's I-beam.
        if event?.type == .hover, isUserInteractionEnabled, !isHidden, overControl(point) { return nil }
        return super.hitTest(point, with: event)
    }

    /// Is `p` (view coordinates) over one of the controls drawn into the text (task circle, fold arrow, chip, checklist box,
    /// picture or file card)? Their clicks are buttons (the canvas's), never a caret.
    private func overControl(_ p: CGPoint) -> Bool {
        if taskCircle(at: p) != nil || foldTask(at: p) != nil || mediaItem(at: p) != nil { return true }
        for t in rendering.taskTitles {
            guard !t.chips.isEmpty, let line = lineBox(t.offset) else { continue }
            let left = inset.left + t.x - 26
            if t.chips.contains(where: { CGRect(x: left + $0.x, y: line.top + 11, width: $0.width, height: 34).insetBy(dx: -2, dy: 0).contains(p) }) { return true }
        }
        for m in rendering.markers {
            guard case .checkbox = m.kind, let line = lineBox(m.offset), line.height > 1 else { continue }
            if CGRect(x: inset.left + m.x - 8 - 15, y: line.top + (line.height - 15) / 2, width: 15, height: 15).insetBy(dx: -3, dy: -3).contains(p) { return true }
        }
        return false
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

    func taskCircle(at p: CGPoint) -> String? { taskCircleHit(at: p)?.id }

    /// The task circle at `p` (view coordinates): its task and its hit rect.
    private func taskCircleHit(at p: CGPoint) -> (id: String, rect: CGRect)? {
        for t in rendering.taskTitles {
            guard let line = lineBox(t.offset) else { continue }
            let r = CGRect(x: inset.left + t.x - 26, y: line.top + 11, width: 24, height: 34)
            if r.contains(p) { return (t.id, r) }
        }
        return nil
    }

    /// The task line's row at `p` (view coordinates), as `taskLine(at:)` finds it.
    private func taskLineRect(at p: CGPoint) -> (id: String, rect: CGRect)? {
        for t in rendering.taskTitles {
            guard let line = lineBox(t.offset) else { continue }
            let r = CGRect(x: 0, y: line.top + 11, width: bounds.width, height: 34)
            if r.contains(p) { return (t.id, r) }
        }
        return nil
    }

    @objc private func titleTapped(_ tap: UITapGestureRecognizer) {
        _ = beginTitleEdit(at: tap.location(in: self))
    }

    /// A tap on a task line's title edits the title (its own field, as on the web). Not in selection mode (a tap picks the line).
    @discardableResult
    func beginTitleEdit(at p: CGPoint) -> Bool {
        if let page = MediaHub.shared.pageId, NoteTasks.shared.selectMode(on: page) { return false }
        guard editor != nil, let id = titleHit(at: p) else { return false }
        // The caret goes where the title was tapped (`updateTitleField`), in this one tap.
        titleTapX = p.x
        runCommand("focusTitle", ["id": id])
        titleTapX = nil
        return true
    }

    /// While a tap on a title focuses it: the tap's x (view coordinates), where the field's caret goes.
    private var titleTapX: CGFloat?

    /// The task whose title field has the keyboard (the canvas follows it: `CaretFollow.Mark`).
    var focusedTitleId: String? { titleTask }

    /// Show the title field over the focused task's title (the engine's focus), or take it away.
    private func updateTitleField(_ id: String?) {
        // Selection mode: titles can't be edited (a field taking first responder would select its whole title).
        let selecting = MediaHub.shared.pageId.map { NoteTasks.shared.selectMode(on: $0) } ?? false
        guard let id, !selecting, let t = rendering.taskTitles.first(where: { $0.id == id }), let line = lineBox(t.offset), editor != nil else {
            removeTitleField()
            return
        }
        let field: TaskTitleField
        if let f = titleField {
            field = f
        } else {
            field = TaskTitleField()
            field.titleUndo.isEditing = { [weak field] in field?.isFirstResponder == true }
            field.titleUndo.onChange = { [weak self, weak field] in
                guard let self, let field else { return }
                self.titleChanged(field)
            }
            field.borderStyle = .none
            field.autocorrectionType = .default
            field.returnKeyType = .next
            field.addTarget(self, action: #selector(titleChanged(_:)), for: .editingChanged)
            field.delegate = self
            field.onEmptyBackspace = { [weak self] in
                guard let self, let id = self.titleTask else { return }
                self.flushTitle()
                self.titleKey("Backspace", id)
            }
            field.onBackspaceAtStart = { [weak self] in
                guard let self, let id = self.titleTask else { return }
                self.flushTitle()
                self.titleKey("BackspaceAtStart", id)
            }
            // Tab / Shift+Tab (a hardware keyboard): a subtask of the task above, or a task of its own again.
            field.onTab = { [weak self] outdent in
                guard let self, let id = self.titleTask else { return }
                self.flushTitle()
                self.titleKey(outdent ? "Shift+Tab" : "Tab", id)
            }
            addSubview(field)
            titleField = field
        }
        field.font = WebType.ui(16)
        field.textColor = palette.text
        field.tintColor = palette.accent
        field.backgroundColor = palette.bg
        field.attributedPlaceholder = NSAttributedString(string: "Task", attributes: [.foregroundColor: palette.textPlaceholder, .font: WebType.ui(16)])
        field.frame = CGRect(x: inset.left + t.x, y: line.top + 16, width: max(t.width, 60), height: 24)
        // A cut line is faded until pasted: its title field too.
        field.alpha = decor[id]?.cut == true ? 0.45 : 1
        if titleTask != id {
            titleTask = id
            field.text = editor?.tasks?.title(id: id) ?? ""
            // Another task's title: the typing history was the last one's.
            field.titleUndo.removeAllActions()
        }
        // Cmd+Z, shake and the three-finger swipe take this title's typing first while it is edited (EditorFocus).
        EditorFocus.shared.titleUndo = field.titleUndo
        let focusing = !field.isFirstResponder
        if focusing { field.becomeFirstResponder() }
        // The caret goes where the title was tapped (one tap, as in the box's text), else at the title's end.
        if focusing || titleTapX != nil {
            let length = ((field.text ?? "") as NSString).length
            let at = titleTapX.map { TitleCaret.offset(in: field.text ?? "", attributes: [.font: WebType.ui(16)], x: $0 - (inset.left + t.x), shown: t.width) } ?? length
            if let p = field.position(from: field.beginningOfDocument, offset: min(at, length)) {
                field.selectedTextRange = field.textRange(from: p, to: p)
            }
        }
    }

    private func removeTitleField() {
        guard let f = titleField else { return }
        titleField = nil
        titleTask = nil
        f.delegate = nil
        if EditorFocus.shared.titleUndo === f.titleUndo { EditorFocus.shared.titleUndo = nil }
        f.titleUndo.removeAllActions()
        if f.isFirstResponder { f.resignFirstResponder() }
        f.removeFromSuperview()
    }

    func titleReturn() {
        flushTitle()
        if let id = titleTask { titleKey("Enter", id) }
    }

    func titleDidEnd() { flushTitle() }

    /// Send a pending title change to the server now.
    private func flushTitle() { editor?.tasks?.flush() }

    /// Stop editing a task title (a tap elsewhere ends the page's editing).
    func endTitleEdit() {
        flushTitle()
        removeTitleField()
    }

    @objc private func titleChanged(_ f: UITextField) {
        guard let id = titleTask else { return }
        editor?.tasks?.editTitle(id: id, title: f.text ?? "")
    }

    /// A key in the focused title (Enter: the next task or a note line; Backspace in an empty title: a plain line).
    fileprivate func titleKey(_ chord: String, _ id: String) {
        guard let editor else { return }
        // Enter adds the new task after a folded task's subtree, or as the first subtask of an open one: the engine
        // needs to know which task lines are folded (that is kept on this device, not in the page).
        if chord == "Enter", let ids = try? JSONSerialization.data(withJSONObject: ["ids": Array(BoxTextRenderer.collapsedTasks)]),
           let json = String(data: ids, encoding: .utf8) {
            _ = try? editor.session.command(name: "setFoldedTasks", argsJson: json)
        }
        if chord == "BackspaceAtStart" {
            // A nested task goes one level out; a top-level one stays as it is (never deleted).
            _ = engine(fromProtocol: false, edits: false) { (try? $0.command(name: "titleBackspaceAtStart", argsJson: "")) ?? false }
        } else {
            _ = engine(fromProtocol: false, edits: false) { Self.key(chord, $0) }
        }
        editor.edited()
        if editor.session.state().focusTaskId == nil {
            _ = becomeFirstResponder()
        }
    }

    // MARK: Fold arrows

    private var foldLayers: [CALayer] = []
    private var foldHits: [(rect: CGRect, id: String)] = []

    /// The fold arrows left of task lines with notes sit in the page's gutter, outside this view's
    /// drawing: they are layers (a view's layers aren't clipped to its bounds).
    private func syncFolds() {
        foldLayers.forEach { $0.removeFromSuperlayer() }
        foldLayers = []
        foldHits = []
        for m in rendering.markers {
            guard case let .fold(collapsed, id) = m.kind, let line = lineBox(m.offset) else { continue }
            let x = inset.left + m.x - 21
            let l = CALayer()
            l.contentsScale = UIScreen.main.scale
            l.contents = UIImage.lucide(collapsed ? "chevron-right" : "chevron-down", size: 14, color: palette.textMuted)?.cgImage
            l.frame = CGRect(x: x, y: line.top + 21, width: 14, height: 14)
            layer.addSublayer(l)
            foldLayers.append(l)
            foldHits.append((CGRect(x: x - 6, y: line.top + 11, width: 20, height: 34), id))
        }
    }

    /// The task whose fold arrow is at `p` (view coordinates).
    func foldTask(at p: CGPoint) -> String? { foldHits.first { $0.rect.contains(p) }?.id }

    // MARK: Editing

    /// Make the box editable through `editor` (it stays attached and keeps drawing the
    /// session's state after editing ends).
    func attach(_ editor: BoxEditor) {
        self.editor = editor
        shownDocJSON = nil
        reloadFromEngine(notify: false)
    }

    override var canBecomeFirstResponder: Bool { editor != nil }

    /// Look mode (CI screenshots): an empty input view instead of the software keyboard.
    private lazy var lookInputView: UIView? = LookData.state == nil ? nil : UIView(frame: .zero)
    override var inputView: UIView? { lookInputView }

    override func becomeFirstResponder() -> Bool {
        guard editor != nil else { return false }
        if LookData.state != nil {
            inputAssistantItem.leadingBarButtonGroups = []
            inputAssistantItem.trailingBarButtonGroups = []
        }
        if interaction == nil {
            let i = UITextInteraction(for: .editable)
            i.textInput = self
            addInteraction(i)
            interaction = i
        }
        let became = super.becomeFirstResponder()
        if became { refreshSpelling() }
        return became
    }

    override func resignFirstResponder() -> Bool {
        let resigned = super.resignFirstResponder()
        if resigned {
            refreshSpelling()
            // Losing focus ends an open composition (EDITOR.md 10.2).
            if marked != nil { engine(fromProtocol: false) { $0.finishComposition() } }
            if let i = interaction {
                removeInteraction(i)
                interaction = nil
            }
            hideMenu()
        }
        return resigned
    }

    override var undoManager: UndoManager? { editor == nil ? super.undoManager : pageUndoManager }

    /// Put the caret at `point` (view coordinates), as a tap does.
    func placeCaret(at point: CGPoint) {
        guard editor != nil else { return }
        if let m = mediaItem(at: point) {
            selectMedia(m)
            return
        }
        guard let p = closestPosition(to: point) as? BoxTextPosition else { return }
        selectByPlatform(BoxTextRange(p.offset, p.offset), notify: true)
    }

    /// The keyboard is this box's: its text or a task title field in it is being typed in.
    var holdsKeyboard: Bool { isFirstResponder || titleField?.isFirstResponder == true }

    /// Select the word at `point` (view coordinates) and show the edit menu: a long press on a box that wasn't being edited
    /// (the canvas's text press). Between words: the caret there.
    func selectWord(at point: CGPoint) {
        guard editor != nil, let p = closestPosition(to: point) as? BoxTextPosition else { return }
        selectWord(around: p)
    }

    private func selectWord(around p: BoxTextPosition) {
        let forward = UITextDirection(rawValue: UITextStorageDirection.forward.rawValue)
        let backward = UITextDirection(rawValue: UITextStorageDirection.backward.rawValue)
        let word = (tokenizer.rangeEnclosingPosition(p, with: .word, inDirection: forward)
            ?? tokenizer.rangeEnclosingPosition(p, with: .word, inDirection: backward)) as? BoxTextRange
        selectByPlatform(word ?? BoxTextRange(p.offset, p.offset), notify: true)
        showEditMenu()
    }

    /// The system edit menu (Cut, Copy, Paste, Select All, …: whatever `canPerformAction` allows) over the selection or caret.
    private lazy var editMenu: UIEditMenuInteraction = {
        let i = UIEditMenuInteraction(delegate: self)
        addInteraction(i)
        return i
    }()

    private func showEditMenu(over word: CGRect? = nil) {
        guard isFirstResponder else { return }
        let r = word ?? selectionBounds ?? caretRect(for: BoxTextPosition(sel.hi))
        editMenu.presentEditMenu(with: UIEditMenuConfiguration(identifier: nil, sourcePoint: CGPoint(x: r.midX, y: r.minY)))
    }

    // MARK: Moving blocks

    /// The line the caret is on (box coordinates), where the block handle sits.
    var caretLineRect: CGRect? { editor == nil ? nil : caretRect(for: BoxTextPosition(sel.hi)) }
    /// Where the caret is, as a view offset: any offset in the block names the block.
    var caretOffset: Int { sel.hi }
    /// The view offset closest to `point` (box coordinates).
    func offset(at point: CGPoint) -> Int { (closestPosition(to: point) as? BoxTextPosition)?.offset ?? 0 }
    /// The line at a view offset (box coordinates).
    func lineRect(at offset: Int) -> CGRect { caretRect(for: BoxTextPosition(offset)) }

    /// The right end of the drawn text near `p` (box coordinates): the furthest row end on the rows at `p.y` and 14 pt
    /// above and below it. Nil when no row is there (above the text, between paragraphs, below the last line).
    func textEndX(near p: CGPoint) -> CGFloat? {
        let inset = self.inset
        var end: CGFloat?
        for dy: CGFloat in [-14, 0, 14] {
            let q = CGPoint(x: p.x - inset.left, y: p.y + dy - inset.top)
            guard q.y >= 0, let row = LineHit.row(at: q, layout: layoutManager, storage: contentStorage, text: text) else { continue }
            end = max(end ?? 0, row.endX + inset.left)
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
        engine(fromProtocol: false) { $0.lineDrop(from: UInt32(t.from), above: t.above, below: t.below, spot: t.spot) } ?? false
    }

    /// Move the block at `from` before or after the block at `to` (`EditorSession.moveBlock`); one undo step. False: nothing moved.
    func moveBlock(from: Int, to: Int, after: Bool) -> Bool {
        engine(fromProtocol: false) { $0.moveBlock(from: UInt32(from), to: UInt32(to), after: after) } ?? false
    }

    /// The block at `offset` taken out of this box with its nested lines (`EditorSession.takeBlock`); one undo step. Nil: nothing taken.
    func takeBlock(at offset: Int) -> BlockSlice? {
        engine(fromProtocol: false) { $0.takeBlock(offset: UInt32(offset)) } ?? nil
    }

    /// Put a slice before or after the block at `offset` (`EditorSession.insertBlockAt`); one undo step. False: refused.
    func insertBlock(_ slice: BlockSlice, at offset: Int, after: Bool) -> Bool {
        engine(fromProtocol: false) { (try? $0.insertBlockAt(offset: UInt32(offset), slice: slice, after: after)) ?? false } ?? false
    }

    /// The blocks of the picked lines taken out of this box (`EditorSession.takePicks`); one undo step. Nil: nothing picked.
    func takePicks() -> BlockSlice? {
        engine(fromProtocol: false) { $0.takePicks() } ?? nil
    }

    /// Undo this box's newest change: a block taken for a drop that was then refused.
    func undoEdit() {
        _ = engine(fromProtocol: false, edits: false) { $0.undo() }
    }

    // MARK: Line picks (Picks.swift)

    var pickSession: EditorSession? { editor?.session }

    /// The view text, for finding the word around an offset.
    var pickText: NSString { text }

    var pickPeers: [PickBox] {
        let boxes = (superview?.subviews ?? []).compactMap { $0 as? BoxTextView }.filter { $0.editor != nil }
        return boxes.sorted { ($0.frame.minY, $0.frame.minX) < ($1.frame.minY, $1.frame.minX) }
    }

    @discardableResult
    func pickRun(edits: Bool, _ work: (EditorSession) -> Bool) -> Bool {
        let done = engine(fromProtocol: false, edits: edits, work) ?? false
        setNeedsDisplay()
        return done
    }

    /// The picked lines tinted like a selection (the web's `.is-range-picked`: the accent at 28 %).
    private func drawPicks() {
        let ranges = PagePicks.ranges(self)
        if ranges.isEmpty { return }
        palette.accent.withAlphaComponent(0.28).setFill()
        for r in ranges {
            for rect in selectionRects(for: BoxTextRange(r.lo, r.hi)).map(\.rect) { UIRectFill(rect) }
        }
    }

    /// Put the caret at a view offset of the text (the outline's "go to this heading").
    func placeCaret(offset: Int) {
        guard editor != nil else { return }
        let o = min(max(offset, 0), text.length)
        selectByPlatform(BoxTextRange(o, o), notify: true)
    }

    /// Put the caret at the end of the box.
    func placeCaretAtEnd() {
        selectByPlatform(BoxTextRange(text.length, text.length), notify: true)
    }

    /// Someone else changed the page: the session already merged it; draw and tell the keyboard.
    func remoteChanged() {
        reloadFromEngine(notify: isFirstResponder)
    }

    /// Run an engine call. Calls made by UIKit through UITextInput (`fromProtocol`) don't notify
    /// `inputDelegate`; everything else (hardware keys the engine took, menu commands, undo,
    /// remote changes) does (EDITOR.md 10.2).
    @discardableResult
    private func engine<T>(fromProtocol: Bool, edits: Bool = true, _ work: (EditorSession) -> T) -> T? {
        guard let editor else { return nil }
        let notify = !fromProtocol && isFirstResponder
        if notify {
            inputDelegate?.selectionWillChange(self)
            inputDelegate?.textWillChange(self)
        }
        let result = work(editor.session)
        if edits { editor.edited() }
        reloadFromEngine(notify: false)
        if notify {
            inputDelegate?.textDidChange(self)
            inputDelegate?.selectionDidChange(self)
        }
        return result
    }

    /// Read the session's state: text, selection, composition; draw again if the tree changed.
    private func reloadFromEngine(notify: Bool) {
        guard let editor else { return }
        if notify {
            inputDelegate?.selectionWillChange(self)
            inputDelegate?.textWillChange(self)
        }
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
                    r = BoxRendering(string: NSAttributedString(string: text as String + "\u{200B}", attributes: [.font: UIFont.systemFont(ofSize: 16)]), markers: [], decorations: [], length: len, topMargin: 0)
                }
                if let m = marked, m.hi > m.lo, m.hi <= r.string.length {
                    let u = NSMutableAttributedString(attributedString: r.string)
                    u.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: NSRange(location: m.lo, length: m.hi - m.lo))
                    u.addAttribute(.underlineColor, value: UIColor.tintColor, range: NSRange(location: m.lo, length: m.hi - m.lo))
                    r = BoxRendering(string: u, markers: r.markers, decorations: r.decorations, length: r.length, topMargin: r.topMargin)
                }
                apply(r)
            }
        }
        if chrome { updateTitleField(state.focusTaskId) }
        updateSuggestion()
        if notify {
            inputDelegate?.textDidChange(self)
            inputDelegate?.selectionDidChange(self)
        }
        if !platformSelecting { interaction?.textInput = self }
        if LookData.state != nil { setNeedsDisplay() }
        refreshSpelling()
        onCaretChange?(self)
    }

    // MARK: Suggestion menus (`/`, `[[`, `@`)

    /// People the `@` menu offers, and pages the `[[` menu offers (set by the canvas).
    var people: [PageMember] = []
    var pageChoices: [PageChoice] = []
    /// A menu opened, changed or closed (nil): the canvas shows the popover.
    var onMenu: ((BoxTextView, MenuContent?) -> Void)?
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
        isFirstResponder && suggestion != nil && menuKind != .slash && !menuRows.isEmpty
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
        return hits.prefix(8).map { MenuRow(id: $0.id, title: $0.name, detail: $0.email, icon: nil, dot: UIColor(css: $0.color)) }
    }

    /// The engine's open suggestion menu: slash rows from the engine (it owns the highlight), pages
    /// and people from the app (this view owns their highlight).
    private func updateSuggestion() {
        guard isFirstResponder, editor != nil, let s = suggestion else {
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
        let anchor = caretRect(for: BoxTextPosition(min(Int(s.viewFrom), text.length)))
        onMenu?(self, MenuContent(kind: kind, rows: rows, highlighted: highlighted, anchor: anchor, emptyText: empty))
    }

    /// Run row `i` of the open menu.
    func pickMenuRow(_ i: Int) {
        guard menuRows.indices.contains(i) else { return }
        let r = menuRows[i]
        switch menuKind {
        case .slash:
            runCommand("pickSlash", ["title": r.id])
            // The engine only removes the typed "/image"; the pickers are the view's.
            if r.id == "Image" { MediaHub.shared.pick(.image, into: self) }
            if r.id == "File attachment" { MediaHub.shared.pick(.file, into: self) }
            // Link: the app's link editor at the caret (the web's editLink; Mac audit #23).
            if r.id == "Link" { DispatchQueue.main.async { EditorFocus.shared.openLinkEditor() } }
        case .page: runCommand("pickPage", ["pageId": r.id])
        case .mention: runCommand("pickMention", ["id": r.id, "label": r.title])
        }
    }

    private func runCommand(_ name: String, _ args: [String: Any]) {
        let json = (try? JSONSerialization.data(withJSONObject: args)).flatMap { String(data: $0, encoding: .utf8) } ?? ""
        command(name, json)
    }

    /// Hardware keys while a menu is open: Up/Down move the highlight, Enter/Tab pick, Escape closes.
    /// (The engine takes Enter, Tab and Escape for the slash menu itself.) True when handled.
    private func menuKeyPressed(_ key: UIKey) -> Bool {
        guard isFirstResponder, suggestion != nil, !menuRows.isEmpty, key.modifierFlags.intersection([.command, .control, .alternate, .shift]).isEmpty else { return false }
        let up = key.keyCode == .keyboardUpArrow, down = key.keyCode == .keyboardDownArrow
        if up || down {
            if menuKind == .slash {
                return sendKey(up ? "ArrowUp" : "ArrowDown")
            }
            menuHighlight = (menuHighlight + (down ? 1 : menuRows.count - 1)) % menuRows.count
            updateSuggestion()
            return true
        }
        guard menuKind != .slash else { return false }
        switch key.keyCode {
        case .keyboardReturnOrEnter, .keypadEnter, .keyboardTab:
            pickMenuRow(menuHighlight)
            return true
        case .keyboardEscape:
            runCommand("dismissSuggestion", [:])
            return true
        default:
            return false
        }
    }
    /// The platform set the selection (taps, handles, arrows, the IME).
    private func selectByPlatform(_ r: BoxTextRange, notify: Bool) {
        // UIKit's own selection (long press, double and triple tap, the handles) must not re-set the interaction's text input
        // mid-gesture: that restarted the interaction and the word selection collapsed.
        platformSelecting = !notify
        defer { platformSelecting = false }
        let len = text.length
        let lo = min(max(r.lo, 0), len), hi = min(max(r.hi, 0), len)
        engine(fromProtocol: !notify, edits: false) { s in
            if hi == lo + 1, isObjectLine(lo) {
                s.selectNode(pos: s.viewOffsetToPos(offset: UInt32(lo)))
            } else {
                s.setSelection(anchor: s.viewOffsetToPos(offset: UInt32(lo)), head: s.viewOffsetToPos(offset: UInt32(hi)))
            }
        }
    }

    /// While a task's title field has the keyboard, a platform selection on that task's own line (its U+FFFC, or a caret
    /// either side of it) belongs to the title: the text interaction's half of the tap on the title.
    private func titleOwnsLine(_ r: BoxTextRange) -> Bool {
        guard titleField?.isFirstResponder == true, let id = titleTask,
              let t = rendering.taskTitles.first(where: { $0.id == id }) else { return false }
        return r.lo >= t.offset && r.hi <= t.offset + 1
    }

    /// One object line's U+FFFC (a task line, a rule, an image): selecting it selects the node.
    private func isObjectLine(_ o: Int) -> Bool {
        guard o < text.length, text.character(at: o) == 0xFFFC else { return false }
        let before = o == 0 || text.character(at: o - 1) == 0x0A
        let after = o + 1 == text.length || text.character(at: o + 1) == 0x0A
        return before && after
    }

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
        if chord == "Mod+z" {
            BddTrace.note("boxKey")
            EditorFocus.shared.undo()
            return true
        }
        if chord == "Mod+Shift+z" || chord == "Mod+y" { EditorFocus.shared.redo(); return true }
        if PagePicks.handle(chord, in: self) { return true }
        guard editor != nil else { return false }
        let handled = engine(fromProtocol: false, edits: false) { Self.key(chord, $0) } ?? false
        if handled { PageHistory.shared.refresh() }
        return handled
    }

    // MARK: UIKeyInput

    var hasText: Bool { text.length > 0 }

    func insertText(_ s: String) {
        LockIdleWatch.note()   // typing keeps unlocked locked pages unlocked (the screen keyboard's touches are not in our windows)
        // Return or Tab on the software keyboard picks the row of an open `[[` or `@` menu.
        if (s == "\n" || s == "\t") && ownMenuOpen && marked == nil {
            pickMenuRow(menuHighlight)
            return
        }
        // Return or Tab on a slash row the view finishes (Image, File, Link): picked as a tap does (Mac audit #23).
        if s == "\n" || s == "\t", marked == nil, menuKind == .slash, let sug = suggestion, sug.trigger == .slash,
           let h = sug.highlighted.map({ Int($0) }), menuRows.indices.contains(h), ["Image", "File attachment", "Link"].contains(menuRows[h].id) {
            pickMenuRow(h)
            return
        }
        if s == "\t", marked == nil, PagePicks.handle("Tab", in: self) { return }
        trace("insert \(s.debugDescription) at \(sel.lo)-\(sel.hi)")
        engine(fromProtocol: true) { session in
            if s == "\n" {
                // The Return key is a key in disguise: lists, tasks and tables apply.
                if marked != nil { session.finishComposition() }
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

    func deleteBackward() {
        LockIdleWatch.note()
        if PagePicks.handle("Backspace", in: self) { return }
        engine(fromProtocol: true) { _ = $0.key(chord: "Backspace") }
    }

    // MARK: UITextInput: text

    func text(in range: UITextRange) -> String? {
        guard let r = range as? BoxTextRange else { return nil }
        let len = text.length
        let lo = min(max(r.lo, 0), len), hi = min(max(r.hi, 0), len)
        return text.substring(with: NSRange(location: lo, length: hi - lo))
    }

    func replace(_ range: UITextRange, withText replacement: String) {
        guard let r = range as? BoxTextRange else { return }
        engine(fromProtocol: true) { s in
            let from = s.viewOffsetToPos(offset: UInt32(r.lo)), to = s.viewOffsetToPos(offset: UInt32(r.hi))
            if !s.replaceRange(from: from, to: to, text: replacement) {
                // Refused (the range isn't in text): type it over the range instead.
                s.setSelection(anchor: from, head: to)
                if replacement.isEmpty { _ = s.key(chord: "Backspace") } else { s.insertText(text: replacement) }
            }
        }
    }

    var selectedTextRange: UITextRange? {
        get { BoxTextRange(sel.lo, sel.hi) }
        set {
            guard var r = newValue as? BoxTextRange else { return }
            // A tap on a task's title is two taps at once: the title's own (`titleTapped`, which gives the title field the
            // keyboard and the caret) and the text interaction's, which set a caret or node selection on the task's line and
            // took the field away again: the line was left selected with no caret (Devon: a second tap was needed).
            if titleOwnsLine(r) { return }
            var moved = false
            if r.isEmpty {
                let o = tapCaret(r.lo)
                trace("set \(r.lo) -> \(o)")
                moved = o != r.lo
                r = BoxTextRange(o, o)
            } else {
                trace("set \(r.lo)-\(r.hi)")
            }
            if r.lo != sel.lo || r.hi != sel.hi {
                selectByPlatform(r, notify: false)
                trace("sel \(sel.lo)-\(sel.hi)")
            }
            // UIKit set another caret than the one kept: once its tap is done, it reads the selection again (and draws it).
            if moved {
                DispatchQueue.main.async { [weak self] in
                    guard let self, self.isFirstResponder else { return }
                    self.inputDelegate?.selectionWillChange(self)
                    self.inputDelegate?.selectionDidChange(self)
                }
            }
        }
    }

    var markedTextRange: UITextRange? {
        guard let m = marked else { return nil }
        return BoxTextRange(m.lo, m.hi)
    }

    func setMarkedText(_ markedText: String?, selectedRange: NSRange) {
        let t = markedText ?? ""
        let start = UInt32(max(selectedRange.location, 0))
        let end = UInt32(max(selectedRange.location + selectedRange.length, 0))
        engine(fromProtocol: true, edits: false) { $0.setComposition(text: t, selStart: start, selEnd: end) }
    }

    func unmarkText() {
        guard marked != nil else { return }
        engine(fromProtocol: true) { $0.finishComposition() }
    }

    // MARK: UITextInput: positions

    var beginningOfDocument: UITextPosition { BoxTextPosition(0) }
    var endOfDocument: UITextPosition { BoxTextPosition(text.length) }

    func textRange(from fromPosition: UITextPosition, to toPosition: UITextPosition) -> UITextRange? {
        guard let a = fromPosition as? BoxTextPosition, let b = toPosition as? BoxTextPosition else { return nil }
        return BoxTextRange(a.offset, b.offset)
    }

    func position(from position: UITextPosition, offset: Int) -> UITextPosition? {
        guard let p = position as? BoxTextPosition else { return nil }
        let o = p.offset + offset
        // Out of range is nil, as UIKit's own text views answer (the tokenizer relies on it).
        guard o >= 0, o <= text.length else { return nil }
        return BoxTextPosition(o)
    }

    func position(from position: UITextPosition, in direction: UITextLayoutDirection, offset: Int) -> UITextPosition? {
        guard let p = position as? BoxTextPosition else { return nil }
        switch direction {
        case .left: return self.position(from: p, offset: -offset)
        case .right: return self.position(from: p, offset: offset)
        case .up, .down:
            // Up and down ask the layout: the point a line above or below the caret.
            let caret = caretRect(for: p)
            let lineHeight = max(caret.height, 1)
            let lines = CGFloat(max(offset, 1) - 1)
            let y = direction == .up
                ? caret.minY - lineHeight * lines - lineHeight / 2
                : caret.maxY + lineHeight * lines + lineHeight / 2
            if y < inset.top { return BoxTextPosition(0) }
            if y > bounds.height - inset.bottom { return BoxTextPosition(text.length) }
            return closestPosition(to: CGPoint(x: caret.midX, y: y))
        @unknown default: return nil
        }
    }

    func compare(_ position: UITextPosition, to other: UITextPosition) -> ComparisonResult {
        guard let a = position as? BoxTextPosition, let b = other as? BoxTextPosition else { return .orderedSame }
        return a.offset < b.offset ? .orderedAscending : a.offset > b.offset ? .orderedDescending : .orderedSame
    }

    func offset(from: UITextPosition, to toPosition: UITextPosition) -> Int {
        guard let a = from as? BoxTextPosition, let b = toPosition as? BoxTextPosition else { return 0 }
        return b.offset - a.offset
    }

    func position(within range: UITextRange, farthestIn direction: UITextLayoutDirection) -> UITextPosition? {
        guard let r = range as? BoxTextRange else { return nil }
        switch direction {
        case .left, .up: return BoxTextPosition(r.lo)
        default: return BoxTextPosition(r.hi)
        }
    }

    func characterRange(byExtending position: UITextPosition, in direction: UITextLayoutDirection) -> UITextRange? {
        guard let p = position as? BoxTextPosition else { return nil }
        switch direction {
        case .left, .up: return BoxTextRange(max(p.offset - 1, 0), p.offset)
        default: return BoxTextRange(p.offset, min(p.offset + 1, text.length))
        }
    }

    func baseWritingDirection(for position: UITextPosition, in direction: UITextStorageDirection) -> NSWritingDirection {
        .natural
    }

    func setBaseWritingDirection(_ writingDirection: NSWritingDirection, for range: UITextRange) {
        // The schema has no direction attribute yet.
    }

    // MARK: UITextInput: geometry (TextKit 2, never the engine)

    private func location(_ offset: Int) -> NSTextLocation? {
        contentStorage.location(contentStorage.documentRange.location, offsetBy: min(max(offset, 0), rendering.string.length))
    }

    private func segments(_ lo: Int, _ hi: Int, type: NSTextLayoutManager.SegmentType) -> [CGRect] {
        guard let a = location(lo), let b = location(hi), let range = NSTextRange(location: a, end: b) else { return [] }
        var rects: [CGRect] = []
        layoutManager.enumerateTextSegments(in: range, type: type, options: [.rangeNotRequired]) { _, frame, _, _ in
            rects.append(frame.offsetBy(dx: inset.left, dy: inset.top))
            return true
        }
        return rects
    }

    func caretRect(for position: UITextPosition) -> CGRect {
        guard let p = position as? BoxTextPosition else { return .zero }
        let rects = segments(p.offset, p.offset, type: .standard)
        guard let r = rects.first else {
            return CGRect(x: inset.left, y: inset.top, width: 2, height: 20)
        }
        return CGRect(x: r.minX, y: r.minY, width: 2, height: max(r.height, 16))
    }

    // MARK: Other people's carets

    /// The carets and selections of other people in this box (UTF-16 offsets in the box's text, from `LivePage.remoteCursors()`).
    var remoteCursors: [BoxCursor] = [] {
        didSet { if remoteCursors != oldValue { setNeedsDisplay() } }
    }

    /// Find in page (PageFind.swift): this box's matches (UTF-16 ranges in its text as drawn), and the current one, drawn under
    /// the text as on the Mac (MacBoxView).
    var findMatches: [NSRange] = [] {
        didSet { if findMatches != oldValue { setNeedsDisplay() } }
    }
    var findCurrent: NSRange? {
        didSet { if findCurrent != oldValue { setNeedsDisplay() } }
    }

    private func drawFindMatches() {
        guard !findMatches.isEmpty else { return }
        for m in findMatches {
            let current = m == findCurrent
            UIColor.systemYellow.withAlphaComponent(current ? 0.85 : 0.35).setFill()
            for r in segments(m.location, m.location + m.length, type: .highlight) { UIRectFill(r) }
        }
    }

    private func drawRemoteTint() {
        for c in remoteCursors where c.anchor != c.head {
            RemoteCursorPaint.tint(c.color, rects: segments(Int(min(c.anchor, c.head)), Int(max(c.anchor, c.head)), type: .selection))
        }
    }

    private func drawRemoteCarets() {
        for c in remoteCursors {
            RemoteCursorPaint.caret(name: c.name, color: c.color, caret: caretRect(for: BoxTextPosition(Int(c.head))), bounds: bounds)
        }
    }

    /// Our own selection as the engine has it (anchor and head, view offsets), for the others' screens; nil without an editor.
    var viewSelectionNow: (anchor: UInt32, head: UInt32)? {
        guard let editor else { return nil }
        let r = editor.session.viewSelection()
        return (r.anchor, r.head)
    }

    func firstRect(for range: UITextRange) -> CGRect {
        guard let r = range as? BoxTextRange else { return .zero }
        if r.isEmpty { return caretRect(for: BoxTextPosition(r.lo)) }
        let rects = segments(r.lo, r.hi, type: .standard)
        guard let first = rects.first else { return caretRect(for: BoxTextPosition(r.lo)) }
        // The first line's segments, joined.
        return rects.filter { abs($0.minY - first.minY) < 1 }.reduce(first) { $0.union($1) }
    }

    /// Look mode (CI): select from `lo` to the end of the text through the engine, telling UIKit.
    func lookSelect(from lo: Int) {
        selectByPlatform(BoxTextRange(lo, text.length), notify: true)
    }

    /// What the link editor opens on: the selection, or the whole link around the caret (which is
    /// then selected in the engine, as the web's `extendMarkRange` does). Nil when not editing.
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
                selectByPlatform(BoxTextRange(lo, hi), notify: true)
            }
        } else if let h = hrefAt(lo, &run) {
            href = h
        }
        let shown = hi > lo ? text.substring(with: NSRange(location: lo, length: hi - lo)) : ""
        let rect = hi > lo ? (selectionBounds ?? firstRect(for: BoxTextRange(lo, hi))) : caretRect(for: BoxTextPosition(lo))
        return (shown, href, rect)
    }

    /// Is the caret in a link (for Cmd+K)?
    private var caretInLink: Bool {
        let n = rendering.length
        return [sel.lo - 1, sel.lo].contains { $0 >= 0 && $0 < n && rendering.string.attribute(.nvHref, at: $0, effectiveRange: nil) != nil }
    }

    /// The link (address or page-link pill) under `point` (this view's coordinates) and the rect of the glyph hit.
    func linkTarget(at point: CGPoint) -> (target: LinkTarget, rect: CGRect)? {
        guard rendering.length > 0, let p = closestPosition(to: point) as? BoxTextPosition else { return nil }
        // The glyph must really be under the finger: closestPosition snaps to the nearest edge (a tap beside it places the caret).
        for i in [p.offset, p.offset - 1] {
            guard let target = LinkTarget.at(i, in: rendering.string) else { continue }
            if let r = segments(i, i + 1, type: .standard).first(where: { $0.insetBy(dx: -2, dy: -2).contains(point) }) { return (target, r) }
        }
        return nil
    }

    /// The selected text (the quote of a new comment); "" for a caret.
    var selectedQuote: String {
        guard editor != nil, sel.hi > sel.lo, sel.hi <= text.length else { return "" }
        return text.substring(with: NSRange(location: sel.lo, length: sel.hi - sel.lo)).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The comment thread whose mark is under `point` (this view's coordinates), if any.
    func commentThread(at point: CGPoint) -> String? {
        guard rendering.length > 0, let p = closestPosition(to: point) as? BoxTextPosition else { return nil }
        let str = rendering.string
        for i in [p.offset, p.offset - 1] where i >= 0 && i < rendering.length {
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

    /// The selected text's bounds in this view's coordinates; nil for a caret (the floating toolbar).
    var selectionBounds: CGRect? {
        guard editor != nil, marked == nil, sel.hi > sel.lo else { return nil }
        let rects = selectionRects(for: BoxTextRange(sel.lo, sel.hi)).map(\.rect)
        guard let first = rects.first else { return firstRect(for: BoxTextRange(sel.lo, sel.hi)) }
        return rects.reduce(first) { $0.union($1) }
    }

    func selectionRects(for range: UITextRange) -> [UITextSelectionRect] {
        guard let r = range as? BoxTextRange, !r.isEmpty else { return [] }
        let rects = segments(r.lo, r.hi, type: .selection)
        return rects.enumerated().map { i, rect in
            BoxSelectionRect(rect, first: i == 0, last: i == rects.count - 1)
        }
    }

    func closestPosition(to point: CGPoint) -> UITextPosition? {
        let p = CGPoint(x: point.x - inset.left, y: point.y - inset.top)
        let len = text.length
        if p.y < 0 { return BoxTextPosition(0) }
        if p.y > layoutManager.usageBoundsForTextContainer.maxY { return BoxTextPosition(len) }
        // TextKit's hit test, kept on the tapped row (right of its end: that end), never the next line's start.
        let selections = layoutManager.textSelectionNavigation.textSelections(
            interactingAt: p, inContainerAt: layoutManager.documentRange.location,
            anchors: [], modifiers: [], selecting: false, bounds: .zero)
        let hit = selections.first?.textRanges.first.map { contentStorage.offset(from: contentStorage.documentRange.location, to: $0.location) }
        let o = LineHit.offset(at: p, hit: hit, layout: layoutManager, storage: contentStorage, text: text)
        if Self.traceOn {
            let row = LineHit.row(at: p, layout: layoutManager, storage: contentStorage, text: text)
            let h: String = hit.map { String($0) } ?? "nil"
            let rs: String = row.map { r in "\(r.lo)-\(r.end)@\(Int(r.endX))" } ?? "nil"
            trace("closest \(Int(point.x)),\(Int(point.y)) hit \(h) row \(rs) = \(o)")
        }
        return BoxTextPosition(o)
    }

    func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? {
        guard let r = range as? BoxTextRange, let p = closestPosition(to: point) as? BoxTextPosition else { return nil }
        trace("within \(r.lo)-\(r.hi)")
        return BoxTextPosition(min(max(p.offset, r.lo), r.hi))
    }

    func characterRange(at point: CGPoint) -> UITextRange? {
        guard let p = closestPosition(to: point) as? BoxTextPosition else { return nil }
        // At a row's end (a tap right of it or over its last glyph): the row's last character (its trailing edge is the
        // row end), not the break or wrap after it (whose trailing edge is the next line's start).
        let local = CGPoint(x: point.x - inset.left, y: point.y - inset.top)
        if p.offset > 0, let row = LineHit.row(at: local, layout: layoutManager, storage: contentStorage, text: text),
           p.offset == row.end, row.end > row.lo {
            let r = text.rangeOfComposedCharacterSequence(at: p.offset - 1)
            trace("charRange \(r.location)")
            return BoxTextRange(r.location, NSMaxRange(r))
        }
        let o = min(p.offset, max(text.length - 1, 0))
        trace("charRange \(o)")
        return BoxTextRange(o, min(o + 1, text.length))
    }

    // MARK: Hardware keyboard (EDITOR.md 10.2)

    /// Cmd chords go to the engine, ahead of the system's menu commands (Cmd+Z must not also
    /// reach the undo manager).
    override var keyCommands: [UIKeyCommand]? {
        guard editor != nil, isFirstResponder else { return nil }
        let chords: [(String, UIKeyModifierFlags)] = [
            ("b", .command), ("i", .command), ("u", .command), ("e", .command),
            ("s", [.command, .shift]), ("b", [.command, .shift]), ("h", [.command, .shift]), ("9", [.command, .shift]),
            ("z", .command), ("z", [.command, .shift]), ("y", .command),
            (".", .command), ("8", [.command, .shift]), ("7", [.command, .shift]),
            ("0", [.command, .alternate]), ("1", [.command, .alternate]), ("2", [.command, .alternate]), ("3", [.command, .alternate]),
            ("c", [.command, .alternate]), ("1", .command), ("\r", .command), ("a", .command),
        ]
        let link = UIKeyCommand(input: "k", modifierFlags: .command, action: #selector(linkKeyCommand))
        link.wantsPriorityOverSystemBehavior = true
        let plainPaste = UIKeyCommand(input: "v", modifierFlags: [.command, .shift], action: #selector(plainPasteKeyCommand))
        plainPaste.wantsPriorityOverSystemBehavior = true
        return chords.map { input, flags in
            let c = UIKeyCommand(input: input, modifierFlags: flags, action: #selector(engineKeyCommand(_:)))
            c.wantsPriorityOverSystemBehavior = true
            return c
        } + [link, plainPaste]
    }

    /// Shift+Cmd+V: the clipboard's text without its formatting, as on the web and the Mac.
    @objc private func plainPasteKeyCommand() {
        let plain = UIPasteboard.general.string ?? ""
        guard !plain.isEmpty else { return }
        engine(fromProtocol: false) { _ = $0.paste(html: "", text: plain) }
    }

    /// Cmd+K: the link editor on the selected text or the link at the caret; with only a caret the search
    /// palette opens, as the web's (`LinkKey`).
    @objc private func linkKeyCommand() {
        guard LinkKey.editsLink(hasSelection: sel.hi > sel.lo, caretInLink: caretInLink) else {
            ShellBridge.shared.search()
            return
        }
        onLinkKey?()
    }

    @objc private func engineKeyCommand(_ command: UIKeyCommand) {
        guard let input = command.input else { return }
        let key = input == "\r" ? "Enter" : input
        sendKey(Self.chord(key, command.modifierFlags))
    }

    static func chord(_ key: String, _ flags: UIKeyModifierFlags) -> String {
        var parts: [String] = []
        if flags.contains(.command) { parts.append("Mod") }
        if flags.contains(.alternate) { parts.append("Alt") }
        if flags.contains(.shift) { parts.append("Shift") }
        parts.append(key)
        return parts.joined(separator: "+")
    }

    /// Keys that aren't text and aren't Cmd chords: Shift+Enter, Shift+Tab, Delete, Escape and
    /// Alt chords go to `key()`; what the engine doesn't take goes on to UIKit (arrows move the
    /// caret there). Plain Return, Tab and Backspace come through `insertText` / `deleteBackward`.
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        LockIdleWatch.note()
        guard editor != nil, isFirstResponder, marked == nil else {
            super.pressesBegan(presses, with: event)
            return
        }
        var rest = Set<UIPress>()
        for press in presses {
            if let key = press.key, menuKeyPressed(key) {
                handledPresses.insert(press)
            } else if let key = press.key, let chord = Self.engineChord(key), sendKey(chord) {
                handledPresses.insert(press)
            } else if let key = press.key, key.keyCode == .keyboardEscape, key.modifierFlags.intersection([.shift, .alternate, .command, .control]).isEmpty,
                      let onEscape {
                // Escape with no menu open leaves the text and selects the box (the web's `LeaveBoxOnEscape`).
                handledPresses.insert(press)
                onEscape(self)
            } else {
                rest.insert(press)
            }
        }
        if !rest.isEmpty { super.pressesBegan(rest, with: event) }
    }

    override func pressesEnded(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = presses.subtracting(handledPresses)
        handledPresses.subtract(presses)
        if !rest.isEmpty { super.pressesEnded(rest, with: event) }
    }

    override func pressesCancelled(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        let rest = presses.subtracting(handledPresses)
        handledPresses.subtract(presses)
        if !rest.isEmpty { super.pressesCancelled(rest, with: event) }
    }

    private static func engineChord(_ key: UIKey) -> String? {
        let flags = key.modifierFlags
        if flags.contains(.command) || flags.contains(.control) { return nil } // key commands, or UIKit's (Ctrl+A …)
        let name: String
        switch key.keyCode {
        case .keyboardReturnOrEnter, .keypadEnter: name = "Enter"
        case .keyboardTab: name = "Tab"
        case .keyboardDeleteOrBackspace: name = "Backspace"
        case .keyboardDeleteForward: name = "Delete"
        case .keyboardEscape: name = "Escape"
        case .keyboardUpArrow: name = "ArrowUp"
        case .keyboardDownArrow: name = "ArrowDown"
        case .keyboardLeftArrow: name = "ArrowLeft"
        case .keyboardRightArrow: name = "ArrowRight"
        default:
            // Alt+letter types accents and symbols on Apple keyboards: that's text.
            return nil
        }
        let alt = flags.contains(.alternate), shift = flags.contains(.shift)
        switch name {
        case "Delete", "Escape": return chord(name, flags)
        case "Enter", "Tab": return shift || alt ? chord(name, flags) : nil
        case "Backspace": return alt ? chord(name, flags) : nil
        default: return alt ? chord(name, flags) : nil // Alt+Shift+ArrowUp moves a block; plain arrows are UIKit's
        }
    }

    // MARK: Edit menu and clipboard

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        guard editor != nil else { return super.canPerformAction(action, withSender: sender) }
        switch action {
        case #selector(UIResponderStandardEditActions.copy(_:)), #selector(UIResponderStandardEditActions.cut(_:)):
            return sel.hi > sel.lo || PagePicks.active(self)
        case #selector(UIResponderStandardEditActions.paste(_:)):
            let board = UIPasteboard.general
            return board.hasStrings || board.hasImages || board.contains(pasteboardTypes: ["public.html", "public.file-url"])
        case #selector(UIResponderStandardEditActions.select(_:)):
            // "Select" picks the word at the caret (UITextView's), so the edit menu doesn't offer only Select All.
            return sel.hi == sel.lo && text.length > 0
        case #selector(UIResponderStandardEditActions.selectAll(_:)), #selector(UIResponderStandardEditActions.toggleBoldface(_:)), #selector(UIResponderStandardEditActions.toggleItalics(_:)), #selector(UIResponderStandardEditActions.toggleUnderline(_:)):
            return true
        default:
            return super.canPerformAction(action, withSender: sender)
        }
    }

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
        if pasteTaskClip() { return }
        let board = UIPasteboard.general
        let html = board.data(forPasteboardType: "public.html").flatMap { String(data: $0, encoding: .utf8) } ?? ""
        let plain = board.string ?? ""
        // A picture or a file with plain text beside it (Safari's Copy on a picture puts its address there; a file's name):
        // the picture is pasted, as on the web and the Mac. Rich text keeps winning over a rendered picture of itself.
        let media = board.itemProviders.filter(PlatformMedia.isPictureOrFile)
        let rich = board.contains(pasteboardTypes: ["public.rtf", "com.apple.flat-rtfd"])
        if PasteChoice.takesMedia(hasMedia: !media.isEmpty, html: html, hasRichText: rich) {
            PlatformMedia.load(media) { [weak self] items in
                guard let self else { return }
                MediaHub.shared.upload(items, into: self)
            }
            return
        }
        guard !html.isEmpty || !plain.isEmpty else {
            // No text: a picture or a file is uploaded and inserted.
            let providers = board.itemProviders.filter(PlatformMedia.wants)
            guard !providers.isEmpty else { return }
            PlatformMedia.load(providers) { [weak self] items in
                guard let self else { return }
                MediaHub.shared.upload(items, into: self)
            }
            return
        }
        engine(fromProtocol: false) { _ = $0.paste(html: html, text: plain) }
    }

    override func select(_ sender: Any?) { selectWord(around: BoxTextPosition(sel.hi)) }
    override func selectAll(_ sender: Any?) { sendKey("Mod+a") }
    override func toggleBoldface(_ sender: Any?) { sendKey("Mod+b") }
    override func toggleItalics(_ sender: Any?) { sendKey("Mod+i") }
    override func toggleUnderline(_ sender: Any?) { sendKey("Mod+u") }

    static func put(_ c: ClipboardData) {
        var item: [String: Any] = ["public.utf8-plain-text": c.text]
        if !c.html.isEmpty { item["public.html"] = c.html }
        UIPasteboard.general.items = [item]
    }
}

/// A task line's title field: Backspace in an empty one is the engine's (it turns the line plain).
final class TaskTitleField: UITextField {
    var onEmptyBackspace: (() -> Void)?
    /// Tab (false) or Shift+Tab (true) from a hardware keyboard.
    var onTab: ((Bool) -> Void)?
    /// The title's own typing history: titles live in the task store, not in the page, so the page's undo (the box view's
    /// `undoManager`, which this field would otherwise inherit) never held them.
    let titleUndo = TitleUndo()

    override var undoManager: UndoManager? { titleUndo }

    override var keyCommands: [UIKeyCommand]? {
        let tab = UIKeyCommand(input: "\t", modifierFlags: [], action: #selector(tabKey))
        let back = UIKeyCommand(input: "\t", modifierFlags: .shift, action: #selector(backtabKey))
        // Cmd+Z / Shift+Cmd+Z here, ahead of the canvas's (the page's alone): the title's typing first (EditorFocus).
        let undo = UIKeyCommand(input: "z", modifierFlags: .command, action: #selector(undoKey))
        let redo = UIKeyCommand(input: "z", modifierFlags: [.command, .shift], action: #selector(redoKey))
        for c in [tab, back, undo, redo] { c.wantsPriorityOverSystemBehavior = true }
        return [tab, back, undo, redo] + (super.keyCommands ?? [])
    }

    @objc private func tabKey() { onTab?(false) }
    @objc private func backtabKey() { onTab?(true) }
    @objc private func undoKey() { EditorFocus.shared.undo() }
    @objc private func redoKey() { EditorFocus.shared.redo() }

    /// Backspace with the caret at the start of a named title (a nested task goes one level out).
    var onBackspaceAtStart: (() -> Void)?

    override func deleteBackward() {
        if (text ?? "").isEmpty {
            onEmptyBackspace?()
        } else if let r = selectedTextRange, r.isEmpty, offset(from: beginningOfDocument, to: r.start) == 0 {
            onBackspaceAtStart?()
        } else {
            super.deleteBackward()
        }
    }
}

extension BoxTextView: UIGestureRecognizerDelegate, UITextFieldDelegate {
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }

    func textFieldShouldReturn(_ f: UITextField) -> Bool {
        titleReturn()
        return false
    }

    func textFieldDidEndEditing(_ f: UITextField) { titleDidEnd() }
}

/// Sees every touch on the box (never recognizes, never delays or cancels anything): the finger's path for `tapCaret`.
final class TouchProbe: UIGestureRecognizer {
    var onTouch: ((UITouch, UITouch.Phase, Bool) -> Void)?

    override init(target: Any? = nil, action: Selector? = nil) {
        super.init(target: target, action: action)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        if let t = touches.first { onTouch?(t, .began, (event.allTouches?.count ?? 1) > 1) }
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        if let t = touches.first { onTouch?(t, .moved, (event.allTouches?.count ?? 1) > 1) }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        if let t = touches.first { onTouch?(t, .ended, false) }
        state = .failed
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        if let t = touches.first { onTouch?(t, .moved, true) }
        state = .failed
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool { false }
    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool { false }
}

/// UIKit's word and line boundaries, logged (`-traceTaps`): which of them a tap's caret placement asks.
final class TracingTokenizer: UITextInputStringTokenizer {
    var log: ((String) -> Void)?

    private func o(_ p: UITextPosition?) -> String { (p as? BoxTextPosition).map { String($0.offset) } ?? "nil" }
    private func o(_ r: UITextRange?) -> String { (r as? BoxTextRange).map { "\($0.lo)-\($0.hi)" } ?? "nil" }

    override func position(from position: UITextPosition, toBoundary granularity: UITextGranularity, inDirection direction: UITextDirection) -> UITextPosition? {
        let r = super.position(from: position, toBoundary: granularity, inDirection: direction)
        log?("tok.to(\(o(position)) g\(granularity.rawValue) d\(direction.rawValue))=\(o(r))")
        return r
    }

    override func isPosition(_ position: UITextPosition, atBoundary granularity: UITextGranularity, inDirection direction: UITextDirection) -> Bool {
        let r = super.isPosition(position, atBoundary: granularity, inDirection: direction)
        log?("tok.at(\(o(position)) g\(granularity.rawValue) d\(direction.rawValue))=\(r)")
        return r
    }

    override func isPosition(_ position: UITextPosition, withinTextUnit granularity: UITextGranularity, inDirection direction: UITextDirection) -> Bool {
        let r = super.isPosition(position, withinTextUnit: granularity, inDirection: direction)
        log?("tok.in(\(o(position)) g\(granularity.rawValue) d\(direction.rawValue))=\(r)")
        return r
    }

    override func rangeEnclosingPosition(_ position: UITextPosition, with granularity: UITextGranularity, inDirection direction: UITextDirection) -> UITextRange? {
        let r = super.rangeEnclosingPosition(position, with: granularity, inDirection: direction)
        log?("tok.enc(\(o(position)) g\(granularity.rawValue) d\(direction.rawValue))=\(o(r))")
        return r
    }
}


// MARK: Alt text

extension BoxTextView: UIEditMenuInteractionDelegate {
    /// With a picture selected, the edit menu offers its description (alt text), as the web's image bar.
    func editMenuInteraction(_ interaction: UIEditMenuInteraction, menuFor configuration: UIEditMenuConfiguration,
                             suggestedActions: [UIMenuElement]) -> UIMenu? {
        if editor != nil, let issue = spellIssueForMenu() {
            return UIMenu(children: spellActions(issue) + suggestedActions)
        }
        guard editor != nil, let m = selectedMedia, m.kind == .image else { return UIMenu(children: suggestedActions) }
        let alt = UIAction(title: L10n.imageAltMenu) { [weak self] _ in self?.editAlt(m) }
        return UIMenu(children: [alt] + (onPictureMenu?(self, m) ?? []) + suggestedActions)
    }

    /// Select picture `m` and show its edit menu (Alt Text, Float on Page or Put Back in Text): a long press on it that didn't
    /// become a drag (the canvas's `picturePressed`).
    func selectPicture(_ m: BoxMedia) {
        selectMedia(m)
        showEditMenu()
    }

    /// The box's first picture, where it is drawn (this view's coordinates): a picture box is placed and sized by it.
    var pictureRect: CGRect? {
        rendering.media.first { $0.kind == .image }.flatMap { mediaRect($0) }
    }

    private func editAlt(_ m: BoxMedia) {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        var top = window?.rootViewController ?? scenes.first?.windows.first?.rootViewController
        while let next = top?.presentedViewController { top = next }
        guard let top else { return }
        let alert = UIAlertController(title: L10n.imageAltTitle, message: L10n.imageAltHint, preferredStyle: .alert)
        alert.addTextField { f in
            f.text = m.name
            f.placeholder = L10n.imageAltPlaceholder
        }
        let offset = m.offset
        alert.addAction(UIAlertAction(title: L10n.commonCancel, style: .cancel))
        alert.addAction(UIAlertAction(title: L10n.commonSave, style: .default) { [weak self, weak alert] _ in
            guard let self, let text = alert?.textFields?.first?.text else { return }
            if let again = self.rendering.media.first(where: { $0.offset == offset && $0.kind == .image }) { self.selectMedia(again) }
            self.runCommand("setImageAlt", ["alt": text])
        })
        top.present(alert, animated: true)
    }
}

/// The iPad pointer over a box: over a task's circle (a button that ticks on the click) it becomes a highlight round the
/// circle, as over any iPad button; while selecting (the Task menu's "Select tasks") over a whole task line. Elsewhere no
/// region, so the text's own I-beam (UITextInteraction) stays.
extension BoxTextView: UIPointerInteractionDelegate {
    func pointerInteraction(_ interaction: UIPointerInteraction, regionFor request: UIPointerRegionRequest,
                            defaultRegion: UIPointerRegion) -> UIPointerRegion? {
        let selecting = MediaHub.shared.pageId.map { NoteTasks.shared.selectMode(on: $0) } ?? false
        if selecting, let hit = taskLineRect(at: request.location) {
            return UIPointerRegion(rect: hit.rect, identifier: "line:\(hit.id)" as NSString)
        }
        if let hit = taskCircleHit(at: request.location) {
            return UIPointerRegion(rect: hit.rect, identifier: "circle:\(hit.id)" as NSString)
        }
        return nil
    }

    func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
        let r = region.rect
        if (region.identifier as? String)?.hasPrefix("line:") == true {
            return UIPointerStyle(shape: .roundedRect(r.insetBy(dx: 2, dy: 1), radius: 8))
        }
        let side: CGFloat = 26
        let circle = CGRect(x: r.midX - side / 2, y: r.midY - side / 2, width: side, height: side)
        return UIPointerStyle(shape: .roundedRect(circle, radius: side / 2))
    }
}

// MARK: Spelling

extension BoxTextView {
    /// Check the box again (after every change of text or selection) and draw if the marks changed. Only the box being edited is
    /// checked, as a browser checks only the focused field; a word under composition is left alone.
    fileprivate func refreshSpelling() {
        var next: [SpellIssue] = []
        if editor != nil, isFirstResponder, marked == nil {
            next = BoxSpeller.shared.issues(text: text, attributed: rendering.string)
        }
        if next != spellIssues {
            spellIssues = next
            setNeedsDisplay()
        } else if !next.isEmpty {
            setNeedsDisplay() // the caret moved: the word it touches is shown or hidden
        }
    }

    /// The red dotted underline the system draws under a misspelled word (not under the word being typed).
    fileprivate func drawSpelling(in ctx: CGContext) {
        guard !spellIssues.isEmpty else { return }
        ctx.saveGState()
        ctx.setStrokeColor(UIColor.systemRed.cgColor)
        ctx.setLineWidth(1.6)
        ctx.setLineCap(.round)
        ctx.setLineDash(phase: 0, lengths: [0.1, 3.2])
        for issue in spellIssues {
            let r = issue.range
            if sel.lo == sel.hi, sel.hi >= r.location, sel.hi <= r.location + r.length { continue }
            let rects = segments(r.location, r.location + r.length, type: .standard)
            guard rects.count == 1, let rect = rects.first, let line = lineBox(r.location) else { continue }
            let y = line.baseline + 2.5
            ctx.move(to: CGPoint(x: rect.minX, y: y))
            ctx.addLine(to: CGPoint(x: rect.maxX, y: y))
            ctx.strokePath()
        }
        ctx.restoreGState()
    }

    /// A tap that lands on a misspelled word: the edit menu opens over it with the corrections.
    @objc fileprivate func spellTapped(_ tap: UITapGestureRecognizer) {
        guard tap.state == .ended, editor != nil, isFirstResponder, marked == nil, !spellIssues.isEmpty else { return }
        let p = tap.location(in: self)
        for issue in spellIssues {
            let rects = segments(issue.range.location, issue.range.location + issue.range.length, type: .standard)
            guard let hit = rects.first(where: { $0.insetBy(dx: -2, dy: -2).contains(p) }) else { continue }
            spellMenuIssue = issue
            // After the text interaction's own tap has put the caret in the word.
            DispatchQueue.main.async { [weak self] in
                guard let self, self.isFirstResponder else { return }
                self.showEditMenu(over: hit)
            }
            return
        }
    }

    /// The word the edit menu corrects: the one tapped, else the one the (empty) selection touches.
    fileprivate func spellIssueForMenu() -> SpellIssue? {
        defer { spellMenuIssue = nil }
        if let i = spellMenuIssue, spellIssues.contains(i) { return i }
        guard sel.lo == sel.hi else { return nil }
        return spellIssues.first { sel.hi >= $0.range.location && sel.hi <= $0.range.location + $0.range.length }
    }

    fileprivate func spellActions(_ issue: SpellIssue) -> [UIMenuElement] {
        let speller = BoxSpeller.shared
        var rows: [UIMenuElement] = speller.suggestions(for: issue.word).map { s in
            UIAction(title: s) { [weak self] _ in self?.correct(issue, to: s) }
        }
        rows.append(UIAction(title: L10n.spellIgnore) { [weak self] _ in
            speller.ignore(issue.word)
            self?.refreshSpelling()
        })
        rows.append(UIAction(title: L10n.spellLearn) { [weak self] _ in
            speller.learn(issue.word)
            self?.refreshSpelling()
        })
        return rows
    }

    /// Replace the word by the suggestion: one step of the page's undo, the caret after it (as the keyboard's own correction).
    private func correct(_ issue: SpellIssue, to word: String) {
        let lo = issue.range.location, hi = lo + issue.range.length
        guard hi <= text.length else { return }
        engine(fromProtocol: false) { s in
            let from = s.viewOffsetToPos(offset: UInt32(lo)), to = s.viewOffsetToPos(offset: UInt32(hi))
            if s.replaceRange(from: from, to: to, text: word) {
                let end = s.viewOffsetToPos(offset: UInt32(lo + (word as NSString).length))
                s.setSelection(anchor: end, head: end)
            } else {
                s.setSelection(anchor: from, head: to)
                s.insertText(text: word)
            }
        }
    }
}
