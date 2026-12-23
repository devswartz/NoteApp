import AppKit
import NotiveloCore

/// A page's ink on the Mac canvas. Strokes are the core's: the outline from `inkOutlineOps` is filled in the stroke's colour
/// (nonzero rule), in page points from the page origin, in the same flipped space as the surface so they scroll and zoom with
/// the boxes. Two of these sit in the surface: highlighters behind the boxes and pens in front of them (the web's
/// `InkRenderer` layers). It never takes a click (`MacInkInput` does, while a pen tool is chosen).
final class MacInkView: NSView {
    private struct Item {
        let id: String
        let path: CGPath
        let color: UInt32
    }

    /// Highlighters (behind the boxes) or pens (in front).
    let under: Bool
    private var items: [Item] = []
    private var cache: [String: CGPath] = [:]
    /// Where the page's origin is on the surface.
    var origin = CGPoint.zero {
        didSet { if origin != oldValue { needsDisplay = true } }
    }
    /// The dark theme draws near-black ink near-white.
    var dark = false {
        didSet { if dark != oldValue { needsDisplay = true } }
    }
    /// Strokes the whole-stroke eraser would take (drawn faint), and the strokes the lasso drags with the offset so far.
    var dimmed: Set<String> = [] {
        didSet { if dimmed != oldValue { needsDisplay = true } }
    }
    /// Strokes the partial eraser is cutting (their pieces are drawn by `MacInkInput` meanwhile).
    var cutting: Set<String> = [] {
        didSet { if cutting != oldValue { needsDisplay = true } }
    }
    var moving: Set<String> = [] {
        didSet { if moving != oldValue { needsDisplay = true } }
    }
    var xform = CGAffineTransform.identity {
        didSet { if xform != oldValue { needsDisplay = true } }
    }
    /// Where the view sorts among the surface's subviews (the boxes sort by z; these go to the ends).
    var sortKey: Double { under ? -Double.infinity : Double.greatestFiniteMagnitude }

    init(under: Bool) {
        self.under = under
        super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override var mouseDownCanMoveWindow: Bool { false }

    var isEmpty: Bool { items.isEmpty }

    func set(_ strokes: [InkStrokeInfo]) {
        var next: [Item] = []
        var kept: [String: CGPath] = [:]
        for s in strokes where s.readable && s.bounds != nil && (s.tool == 1) == under {
            let path: CGPath
            if let known = cache[s.id] {
                path = known
            } else {
                let ops = inkOutlineOps(data: s.data)
                guard !ops.isEmpty else { continue }
                path = InkGeometry.path(ops)
            }
            kept[s.id] = path
            next.append(Item(id: s.id, path: path, color: s.color))
        }
        cache = kept
        items = next
        needsDisplay = true
    }

    func clear() { set([]) }
    /// Look mode (CI): outlines the stroke builder drew (no corpus page has ink this build can read), to show the drawing.
    func setDemo(_ list: [(ops: [Float], color: UInt32, highlighter: Bool)]) {
        items = list.enumerated().filter { $0.element.highlighter == under }
            .map { Item(id: "demo\($0.offset)", path: InkGeometry.path($0.element.ops), color: $0.element.color) }
        needsDisplay = true
    }


    override func draw(_ dirtyRect: NSRect) {
        guard !items.isEmpty, let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.saveGState()
        ctx.translateBy(x: origin.x, y: origin.y)
        for item in items where !cutting.contains(item.id) {
            ctx.saveGState()
            if moving.contains(item.id) { ctx.concatenate(xform) }
            let color = InkGeometry.color(item.color, dark: dark)
            ctx.addPath(item.path)
            ctx.setFillColor(dimmed.contains(item.id) ? (color.copy(alpha: color.alpha * 0.25) ?? color) : color)
            ctx.fillPath(using: .winding)
            ctx.restoreGState()
        }
        ctx.restoreGState()
    }
}

/// The layer over the page that takes the mouse or trackpad while a pen tool is chosen (the web routes a mouse to the ink
/// layer too, `routePointer` in src/editor/canvasGeom.ts), and draws what is under way: the live stroke, the eraser's disc or
/// the lasso's loop, and the frame round the selection. Otherwise it is not there for clicks. Two-finger scrolls and pinches
/// are not its: they go on to the scroll view.
final class MacInkInput: NSView {
    var onDown: ((CGPoint, Double) -> Void)?
    var onDrag: ((CGPoint, Double) -> Void)?
    var onUp: (() -> Void)?
    /// Where the page's origin is on the surface.
    var origin = CGPoint.zero {
        didSet { if origin != oldValue { needsDisplay = true } }
    }
    var accent = NSColor.systemBlue {
        didSet { needsDisplay = true }
    }
    var dark = false
    /// A pen tool is chosen and the page takes ink: the mouse draws.
    var active = false {
        didSet {
            guard active != oldValue else { return }
            window?.invalidateCursorRects(for: self)
        }
    }
    var live: (path: CGPath, color: CGColor)? {
        didSet { needsDisplay = true }
    }
    var guide: CGPath? {
        didSet { needsDisplay = true }
    }
    var handles: [CGPoint] = [] {
        didSet { needsDisplay = true }
    }
    /// Handle dot radius (page points): constant on screen at any zoom.
    var handleRadius: CGFloat = 5 {
        didSet { if handleRadius != oldValue { needsDisplay = true } }
    }
    /// The selection's outline (the lasso's loop as drawn).
    var selection: CGPath? {
        didSet { needsDisplay = true }
    }
    /// The partial eraser's pieces while it moves (outline, colour).
    var pieces: [(path: CGPath, color: CGColor)] = [] {
        didSet { needsDisplay = true }
    }
    var xform = CGAffineTransform.identity {
        didSet { if xform != oldValue { needsDisplay = true } }
    }
    var sortKey: Double { .infinity }

    override var isFlipped: Bool { true }
    override var mouseDownCanMoveWindow: Bool { false }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? { active && frame.contains(point) ? self : nil }

    override func resetCursorRects() {
        if active { addCursorRect(bounds, cursor: .crosshair) }
    }

    override func addCursorRect(_ rect: NSRect, cursor: NSCursor) {
        for r in CanvasCover.uncovered(rect, in: self) { super.addCursorRect(r, cursor: cursor) }
    }

    private func page(_ event: NSEvent) -> CGPoint {
        let p = convert(event.locationInWindow, from: nil)
        return CGPoint(x: p.x - origin.x, y: p.y - origin.y)
    }

    override func mouseDown(with event: NSEvent) { onDown?(page(event), event.timestamp * 1000) }
    override func mouseDragged(with event: NSEvent) { onDrag?(page(event), event.timestamp * 1000) }
    override func mouseUp(with event: NSEvent) { onUp?() }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext else { return }
        ctx.saveGState()
        ctx.translateBy(x: origin.x, y: origin.y)
        let c = accent.cgColor
        if let selection {
            ctx.saveGState()
            ctx.concatenate(xform)
            ctx.addPath(selection)
            ctx.setFillColor(c.copy(alpha: 0.08) ?? c)
            ctx.fillPath(using: .evenOdd)
            ctx.addPath(selection)
            ctx.setLineJoin(.round)
            ctx.setStrokeColor(c)
            ctx.setLineWidth(1.5)
            ctx.setLineDash(phase: 0, lengths: [5, 4])
            ctx.strokePath()
            ctx.setLineDash(phase: 0, lengths: [])
            for h in handles {
                let dot = CGRect(x: h.x - handleRadius, y: h.y - handleRadius, width: handleRadius * 2, height: handleRadius * 2)
                ctx.setFillColor(CGColor(gray: 1, alpha: 1))
                ctx.fillEllipse(in: dot)
                ctx.setStrokeColor(c)
                ctx.strokeEllipse(in: dot)
            }
            ctx.restoreGState()
        }
        for piece in pieces {
            ctx.addPath(piece.path)
            ctx.setFillColor(piece.color)
            ctx.fillPath(using: .winding)
        }
        if let live {
            ctx.addPath(live.path)
            ctx.setFillColor(live.color)
            ctx.fillPath(using: .winding)
        }
        if let guide {
            ctx.addPath(guide)
            ctx.setStrokeColor(c)
            ctx.setLineWidth(1.5)
            ctx.setLineDash(phase: 0, lengths: [4, 4])
            ctx.setLineJoin(.round)
            ctx.strokePath()
        }
        ctx.restoreGState()
    }
}

/// Ink drawing on the Mac: the mouse or trackpad draws with the pen, highlighter, both erasers and the lasso (move, delete),
/// as the iPad's Pencil does. The drawing is the shared `InkSession` (core's stroke builder and ink calls, undo); this owns
/// the two stroke views and the input layer and draws what the session reports.
final class MacInkController: NSObject, InkSessionView {
    let under = MacInkView(under: true)
    let over = MacInkView(under: false)
    let input = MacInkInput()
    let session = InkSession()
    private let tool = InkTool.shared
    private var token: NSObjectProtocol?
    /// The page's zoom (1 = actual size), for the selection handles' size; the canvas sets it.
    var zoom: () -> CGFloat = { 1 }
    /// A pen tool was chosen: no box is being edited then.
    var onInking: (() -> Void)?

    /// False on a page that can only be viewed: it takes no ink.
    var drawingAllowed = true {
        didSet { if drawingAllowed != oldValue { session.drawingAllowed = drawingAllowed; updateMode() } }
    }

    weak var host: PageEditHost? {
        didSet {
            session.host = host
            updateMode()
        }
    }
    var notify: ((String) -> Void)? {
        didSet { session.notify = notify }
    }

    override init() {
        super.init()
        session.view = self
        session.zoom = { [weak self] in self?.zoom() ?? 1 }
        input.onDown = { [weak self] p, ms in self?.session.begin(p, samples: InkSession.sample(p, ms: ms), pen: false) }
        input.onDrag = { [weak self] p, ms in self?.session.move([p], samples: InkSession.sample(p, ms: ms)) }
        input.onUp = { [weak self] in self?.session.end([], samples: []) }
        token = NotificationCenter.default.addObserver(forName: InkTool.changed, object: nil, queue: .main) { [weak self] _ in
            self?.toolChanged()
        }
        updateMode()
    }

    deinit {
        if let token { NotificationCenter.default.removeObserver(token) }
    }

    /// The views fill the surface; the page's origin, the theme and the accent.
    func layout(in bounds: CGRect, origin: CGPoint, dark: Bool, accent: NSColor) {
        for v in [under, over, input] where v.frame != bounds { v.frame = bounds }
        for v in [under, over] {
            v.origin = origin
            v.dark = dark
        }
        input.origin = origin
        input.dark = dark
        input.accent = accent
    }

    func reload() { session.reload() }

    func reset() {
        session.reset()
        under.clear()
        over.clear()
    }

    private func toolChanged() {
        session.toolChanged()
        updateMode()
        if tool.inking && session.canDraw { onInking?() }
    }

    /// The mouse draws while a pen tool is chosen and the page takes ink (not a read-only page).
    func updateMode() {
        let on = tool.inking && session.canDraw
        input.active = on
        if !on {
            session.clearSelection()
            input.live = nil
            input.guide = nil
        }
    }

    // MARK: InkSessionView

    func inkStrokes(_ list: [InkStrokeInfo]) {
        under.set(list)
        over.set(list)
    }

    func inkLive(_ path: CGPath?, color: UInt32) {
        if let path { input.live = (path, InkGeometry.color(color, dark: input.dark)) } else { input.live = nil }
    }

    func inkGuide(_ path: CGPath?) { input.guide = path }

    func inkSelection(_ outline: CGPath?, handles: [CGPoint]) {
        input.handleRadius = 5 / max(zoom(), 0.05)
        input.handles = outline == nil ? [] : handles
        input.selection = outline
        input.xform = .identity
        under.xform = .identity
        over.xform = .identity
    }

    func inkDim(_ ids: Set<String>) {
        under.dimmed = ids
        over.dimmed = ids
    }

    func inkTransform(_ ids: Set<String>, _ t: CGAffineTransform) {
        under.moving = ids
        over.moving = ids
        under.xform = t
        over.xform = t
        input.xform = ids.isEmpty ? .identity : t
    }

    func inkErasePreview(hidden: Set<String>, pieces: [InkDrawItem]) {
        under.cutting = hidden
        over.cutting = hidden
        input.pieces = pieces.map { (InkGeometry.path($0.ops), InkGeometry.color($0.color, dark: input.dark)) }
    }

    func inkShapeSnapped() {
        NSHapticFeedbackManager.defaultPerformer.perform(.alignment, performanceTime: .now)
    }

    // MARK: The lasso's menu

    private var menuActions: [InkMenuAction] = []

    func inkMenu(_ menu: InkMenu, at p: CGPoint) {
        menuActions = []
        let m = NSMenu()
        m.autoenablesItems = false
        func item(_ title: String, _ a: InkMenuAction, into menu: NSMenu? = nil, image: NSImage? = nil) {
            let it = NSMenuItem(title: title, action: #selector(menuChose(_:)), keyEquivalent: "")
            it.target = self
            it.tag = menuActions.count
            it.image = image
            menuActions.append(a)
            (menu ?? m).addItem(it)
        }
        switch menu {
        case let .selection(hl, canPaste):
            let style = NSMenu()
            for swatch in hl ? InkTool.highlighterColors : InkTool.penColors {
                item(swatch.name, .color(InkTool.pack(swatch.hex, hl ? InkTool.highlighterAlpha : 1)), into: style, image: Self.swatch(swatch.hex))
            }
            style.addItem(.separator())
            for (i, w) in (hl ? InkTool.highlighterWidths : InkTool.penWidths).enumerated() {
                item(InkTool.widthNames[i], .width(w), into: style)
            }
            let styleItem = NSMenuItem(title: "Style", action: nil, keyEquivalent: "")
            styleItem.submenu = style
            m.addItem(styleItem)
            item("Duplicate", .duplicate)
            item("Cut", .cut)
            item("Copy", .copy)
            if canPaste { item("Paste", .paste) }
            let arrange = NSMenu()
            item("Bring to Front", .bringToFront, into: arrange)
            item("Send to Back", .sendToBack, into: arrange)
            let arrangeItem = NSMenuItem(title: "Arrange", action: nil, keyEquivalent: "")
            arrangeItem.submenu = arrange
            m.addItem(arrangeItem)
            m.addItem(.separator())
            item("Delete", .delete)
        case let .blank(ink, image):
            if ink { item("Paste", .paste) }
            if image { item("Paste Image", .pasteImage) }
        }
        guard !m.items.isEmpty else { return }
        m.popUp(positioning: nil, at: CGPoint(x: p.x + input.origin.x, y: p.y + input.origin.y), in: input)
    }

    @objc private func menuChose(_ sender: NSMenuItem) {
        guard menuActions.indices.contains(sender.tag) else { return }
        session.perform(menuActions[sender.tag])
    }

    private static func swatch(_ hex: UInt32) -> NSImage {
        NSImage(size: NSSize(width: 14, height: 14), flipped: false) { r in
            NSColor(srgbRed: CGFloat((hex >> 16) & 255) / 255, green: CGFloat((hex >> 8) & 255) / 255, blue: CGFloat(hex & 255) / 255, alpha: 1).setFill()
            NSBezierPath(ovalIn: r.insetBy(dx: 1, dy: 1)).fill()
            return true
        }
    }
}
