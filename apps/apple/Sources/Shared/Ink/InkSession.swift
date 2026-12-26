import CoreGraphics
import Foundation
import NotiveloCore
import Observation

/// A box for a value a call on the page's queue fills in.
final class InkSlot<T>: @unchecked Sendable {
    var value: T?
}

/// The page's one undo (docs/rewrite/status/core.md "For apple, windows and android: page undo"): core's `LivePage.undo()` /
/// `redo()` take back this client's newest change on the page, whichever kind it was (text of a box edited live, ink, box
/// geometry). Holds the flags the ribbon's buttons and the shortcuts read (`canUndo()` / `canRedo()`), refreshed after every
/// write: `PageEditHost.boxCall` reports them with each call, typing sets them (`BoxEditor.edited`).
@Observable
final class PageHistory {
    static let shared = PageHistory()
    private var pageCanUndo = false
    private var pageCanRedo = false
    /// The page's steps and the batch task changes (`TaskHistory`) together.
    var canUndo: Bool { pageCanUndo || TaskHistory.shared.can(redo: false) }
    var canRedo: Bool { pageCanRedo || TaskHistory.shared.can(redo: true) }
    /// The page being edited; its calls and flags are the ones that count.
    @ObservationIgnored weak var host: PageEditHost? {
        didSet {
            guard host !== oldValue else { return }
            set(undo: false, redo: false)
            TaskHistory.shared.show(scope)
        }
    }
    /// The canvas: called before a step (stop a pen stroke, note which boxes' text there is); returns what to do once core
    /// has taken the step (draw the strokes, boxes and text again, put the caret back).
    @ObservationIgnored var beginStep: (() -> (() -> Void)?)?
    @ObservationIgnored var notify: ((String) -> Void)?

    func set(undo: Bool, redo: Bool) {
        if pageCanUndo != undo { pageCanUndo = undo }
        if pageCanRedo != redo { pageCanRedo = redo }
    }

    private var scope: ObjectIdentifier? {
        guard let host, host.savesBoxes else { return nil }
        return ObjectIdentifier(host)
    }

    /// Take back the task change on top (its toast's Undo), whatever the page has done since.
    func takeBack(_ task: TaskStep) {
        let tasks = TaskHistory.shared
        guard let scope, let host else {
            tasks.perform(task, redo: false, on: nil)
            return
        }
        host.boxCall({ page in task.stamp = page.markUndoStep(newChange: false) }) { error in
            if error == nil { tasks.perform(task, redo: false, on: scope) }
        }
    }

    /// Put a batch task change on Undo, numbered with the page's steps when a page is shown.
    func record(_ step: TaskStep) {
        let scope = self.scope
        TaskHistory.shared.show(scope)
        guard scope != nil, let host else {
            TaskHistory.shared.record(step, on: nil)
            return
        }
        host.boxCall({ page in step.stamp = page.markUndoStep(newChange: true) }) { error in
            // The toast's Undo may have taken it back already: then it is not a step to undo again.
            if error == nil, !step.undone { TaskHistory.shared.record(step, on: scope) }
        }
    }

    /// The flags core has now (after a change the flags weren't reported with).
    func refresh() {
        guard let host, host.savesBoxes else { return }
        host.pageFlags { [weak self, weak host] flags in
            guard let self, let host, self.host === host else { return }
            self.set(undo: flags.0, redo: flags.1)
        }
    }

    func undo() { step(redo: false) }
    func redo() { step(redo: true) }

    private func step(redo: Bool) {
        let tasks = TaskHistory.shared
        guard let host, host.savesBoxes else {
            tasks.show(nil)
            if let task = tasks.top(redo: redo, on: nil) {
                tasks.perform(task, redo: redo, on: nil)
            } else {
                BddTrace.note("history:nohost")
            }
            return
        }
        let scope = ObjectIdentifier(host)
        let task = tasks.top(redo: redo, on: scope)
        // Written on the page's queue, read once the call is back.
        var takeTask = false
        var stale = false
        let finish = beginStep?()
        host.boxCall({ page in
            if let task {
                if redo && !page.redoStands(stamp: task.stamp) {
                    stale = true
                } else if page.undoStamp(redo: redo).map({ task.stamp > $0 }) ?? true {
                    // The task change is the newest: it moves to the other stack, with a new number.
                    task.stamp = page.markUndoStep(newChange: false)
                    takeTask = true
                    return
                }
            }
            let did = try (redo ? page.redo() : page.undo())
            BddTrace.note("core:\(redo ? "redo" : "undo")=\(did)")
        }) { [weak self, weak host] error in
            if stale { tasks.clearRedo(on: scope) }
            if takeTask, let task { tasks.perform(task, redo: redo, on: scope) }
            guard let self, let host, self.host === host else { return }
            if let error { self.notify?("Couldn't \(redo ? "redo" : "undo"): \(CoreBridge.message(error))") }
            finish?()
        }
    }
}


/// What a tap with the lasso offers (the platform shows it as a menu at the tap).
enum InkMenu {
    /// A tap on the selection: Style (colours and widths of the highlighter's or the pen's palette), Duplicate, Cut, Copy,
    /// Paste, Delete.
    case selection(highlighter: Bool, canPaste: Bool)
    /// A tap on blank canvas with something to paste: ink (ours) and/or a picture from the system clipboard.
    case blank(ink: Bool, image: Bool)
}

/// A choice from an `InkMenu`.
enum InkMenuAction {
    case color(UInt32), width(Float), duplicate, cut, copy, paste, pasteImage, delete, bringToFront, sendToBack
}

/// What a platform draws for an `InkSession`. All coordinates are page points from the page origin.
protocol InkSessionView: AnyObject {
    /// The page's readable strokes in drawing order (after a read of the page's ink).
    func inkStrokes(_ list: [InkStrokeInfo])
    /// The stroke being drawn (nil clears).
    func inkLive(_ path: CGPath?, color: UInt32)
    /// The eraser's disc or the lasso's loop while it is drawn (nil clears).
    func inkGuide(_ path: CGPath?)
    /// The selection's outline (the lasso's loop as drawn, or a frame round a tapped stroke; nil: none), drawn dashed and
    /// tinted, and where its resize and rotate handles go (page points).
    func inkSelection(_ outline: CGPath?, handles: [CGPoint])
    /// Strokes the whole-stroke eraser would take, drawn faint (empty: all normal).
    func inkDim(_ ids: Set<String>)
    /// While the selection is dragged, resized or turned: the strokes, the outline and its handles follow `t` (page points);
    /// the identity puts them back.
    func inkTransform(_ ids: Set<String>, _ t: CGAffineTransform)
    /// The partial eraser while it moves: `hidden` strokes are not drawn and `pieces` (what is left of them; colours not yet
    /// adjusted for the theme) are drawn in their place. Both empty: back to normal.
    func inkErasePreview(hidden: Set<String>, pieces: [InkDrawItem])
    /// Draw and hold turned the stroke into a shape (a haptic tick where there is one).
    func inkShapeSnapped()
    /// A tap with the lasso: show `menu` at page point `p`; the choice comes back through `InkSession.perform`.
    func inkMenu(_ menu: InkMenu, at p: CGPoint)
}

/// A page's ink drawing, the part that doesn't depend on UIKit or AppKit: the pen (with smoothing and draw-and-hold shapes),
/// the highlighter, the eraser (whole strokes, or partial previewed live) and the lasso (its loop stays as the selection's
/// outline and handle; a tap on it opens its menu, a tap on blank canvas offers Paste), as core calls, one write at the end
/// of each gesture; undo and redo. The iPad's `InkController` (the Pencil, and a finger when finger drawing is on) and the
/// Mac's `MacInkController` (the mouse and trackpad) feed it points and draw what it reports through `InkSessionView`.
final class InkSession {
    private enum Gesture {
        case stroke(builder: InkStrokeBuilder, color: UInt32)
        case erase(track: [Float], hits: Set<String>, partial: Bool, radius: Float)
        case lasso(polygon: [CGPoint], hadSelection: Bool)
        case move(start: CGPoint, dx: CGFloat, dy: CGFloat)
        /// A resize or rotate handle of the selection frame is dragged; `matrix` is core's `inkDragMatrix` (a b c d e f).
        case transform(handle: UInt8, start: CGPoint, frame: InkRect, matrix: [Float])
    }

    /// The page's zoom (1 = actual size): the selection handles keep their size on screen. The canvas sets it.
    var zoom: () -> CGFloat = { 1 }
    /// How near (screen points) a touch must be to grab a handle.
    private static let handleReach: Float = 18
    /// A press on the selection that moves less than this (screen points) is a tap: it opens the menu.
    private static let tapSlop: CGFloat = 4
    /// Draw and hold: how long the pen rests, and how far (screen points) it may wander while resting.
    private static let holdDelay: TimeInterval = 0.5
    private static let holdSlop: CGFloat = 3

    weak var view: InkSessionView?
    weak var host: PageEditHost? {
        didSet {
            if host !== oldValue {
                PageHistory.shared.host = host
                model = nil
            }
        }
    }
    var notify: ((String) -> Void)?
    /// Paste a picture from the system clipboard at a page point (the canvas makes a box there and uploads it).
    var pasteImage: ((CGPoint) -> Void)?
    /// Phones show ink read-only, and so does a page that can only be viewed.
    var drawingAllowed = true
    private let tool = InkTool.shared
    private var strokes: [String: InkStrokeInfo] = [:]
    private var order: [String] = []
    private var selected: Set<String> = []
    /// The selection's outline in page points (the lasso's loop as drawn, moved and turned with the strokes).
    private var outline: CGPath?
    private var gesture: Gesture?
    private var generation = 0
    private var completions: [() -> Void] = []
    /// Where the last menu was opened (paste goes there).
    private var menuPoint = CGPoint.zero
    /// Draw and hold.
    private var holdTimer: Timer?
    private var holdAnchor: CGPoint?
    /// The page's ink model (thread safe; it follows the page), for the partial eraser's live preview.
    private var model: InkPageModel?
    private var modelLoading = false
    private var previewBusy = false
    private var previewAgain = false
    private static let previewQueue = DispatchQueue(label: "ink.erase-preview", qos: .userInteractive)

    /// Whether the page takes ink now (a phone, or a page that isn't saved, doesn't).
    var canDraw: Bool { drawingAllowed && (host?.savesBoxes ?? false) }
    /// A gesture is under way.
    var busy: Bool { gesture != nil }

    /// Page points per screen point.
    private var screen: CGFloat { 1 / max(zoom(), 0.05) }

    // MARK: Samples

    /// Six numbers for the builder: x, y, pressure, altitude, azimuth, time (ms).
    static func sample(_ p: CGPoint, pressure: Double = 0.5, altitude: Double = .pi / 2, azimuth: Double = 0, ms: Double) -> [Double] {
        [Double(p.x), Double(p.y), pressure, altitude, azimuth, ms]
    }

    // MARK: Page

    /// A different page: nothing of the last one stays.
    func reset() {
        stopHold()
        gesture = nil
        generation += 1
        completions = []
        strokes = [:]
        order = []
        model = nil
        setSelection([])
        clearLive()
        view?.inkErasePreview(hidden: [], pieces: [])
        view?.inkStrokes([])
        PageHistory.shared.set(undo: false, redo: false)
    }

    /// Read the page's strokes again (a page opened, someone else changed it, the connection came back, an edit of ours).
    func reload(then: (() -> Void)? = nil) {
        if let then { completions.append(then) }
        guard let host else { runCompletions(); return }
        generation += 1
        let mine = generation
        host.loadInk { [weak self] list in
            guard let self, mine == self.generation else { return }
            if let list { self.apply(list) }
            self.runCompletions()
        }
    }

    private func runCompletions() {
        let list = completions
        completions = []
        for c in list { c() }
    }

    private func apply(_ list: [InkStrokeInfo]) {
        let readable = list.filter { $0.readable && $0.bounds != nil }
        strokes = Dictionary(readable.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        order = readable.map(\.id)
        view?.inkStrokes(readable)
        let kept = selected.filter { strokes[$0] != nil }
        setSelection(kept, outline: kept.count == selected.count ? outline : nil)
    }

    /// The tool, its colour or a width changed.
    func toolChanged() {
        if gesture != nil { cancel() }
        if tool.kind != .lasso { setSelection([]) }
    }

    /// A write to the page's ink on the page's queue (`boxCall` reports the undo flags with it).
    private func write(_ what: String, _ call: @escaping (LivePage) throws -> Void, then: @escaping (Bool) -> Void) {
        guard let host else { then(false); return }
        host.boxCall(call) { [weak self] error in
            guard let self else { return }
            if let error { self.notify?("Couldn't \(what): \(CoreBridge.message(error))") }
            then(error == nil)
        }
    }

    // MARK: Gestures

    /// A press at page point `p` (and the samples so far, for a stroke); `pen`: it has pressure and tilt (the Pencil),
    /// else a finger or a mouse, as the web (flags only for a pen).
    func begin(_ p: CGPoint, samples: [Double], pen: Bool) {
        switch tool.kind {
        case .pen, .highlighter:
            guard let style = tool.strokeStyle else { return }
            let builder = InkStrokeBuilder.withSmoothing(tool: style.tool, color: style.color, width: style.width, pressure: pen,
                                                         tilt: pen, smoothing: UInt8(clamping: tool.smoothing))
            try? builder.pushMany(samples: samples)
            gesture = .stroke(builder: builder, color: style.color)
            armHold(at: p)
            drawLive(builder, predicted: [])
        case .eraser:
            let partial = tool.eraserPartial
            gesture = .erase(track: [Float(p.x), Float(p.y)], hits: [], partial: partial, radius: tool.eraseRadius)
            if partial { loadModel() }
            eraseMoved(to: [p])
        case .lasso:
            if !selected.isEmpty, let frame = selectionFrame(),
               let handle = inkHandleAt(frame: frame, x: Float(p.x), y: Float(p.y), reach: Self.handleReach, zoom: Float(max(zoom(), 0.05))),
               handle <= 8 {
                gesture = .transform(handle: handle, start: p, frame: frame, matrix: [])
            } else if !selected.isEmpty, inSelection(p) {
                gesture = .move(start: p, dx: 0, dy: 0)
            } else {
                let had = !selected.isEmpty
                setSelection([])
                gesture = .lasso(polygon: [p], hadSelection: had)
            }
        case .select:
            break
        }
    }

    /// The pointer moved: the page points since the last call (the Pencil's coalesced touches), their samples, and for a
    /// stroke the predicted points (x, y, pressure each).
    func move(_ points: [CGPoint], samples: [Double], predicted: [Float] = []) {
        guard let g = gesture else { return }
        switch g {
        case let .stroke(builder, _):
            try? builder.pushMany(samples: samples)
            if let p = points.last { armHold(at: p) }
            drawLive(builder, predicted: predicted)
        case .erase:
            eraseMoved(to: points)
        case .lasso(var polygon, let had):
            for pt in points {
                if let last = polygon.last, hypot(pt.x - last.x, pt.y - last.y) < 1.5 { continue }
                polygon.append(pt)
            }
            gesture = .lasso(polygon: polygon, hadSelection: had)
            drawLasso(polygon)
        case let .move(start, _, _):
            guard let p = points.last else { return }
            let dx = p.x - start.x, dy = p.y - start.y
            gesture = .move(start: start, dx: dx, dy: dy)
            view?.inkTransform(selected, CGAffineTransform(translationX: dx, y: dy))
        case let .transform(handle, start, frame, _):
            guard let p = points.last else { return }
            let m = inkDragMatrix(frame: frame, handle: handle, x0: Float(start.x), y0: Float(start.y), x1: Float(p.x), y1: Float(p.y), keepAspect: true)
            guard m.count == 6 else { return }
            gesture = .transform(handle: handle, start: start, frame: frame, matrix: m)
            view?.inkTransform(selected, Self.affine(m))
        }
    }

    /// core's matrix (a b c d e f) as a CGAffineTransform.
    private static func affine(_ m: [Float]) -> CGAffineTransform {
        CGAffineTransform(a: CGFloat(m[0]), b: CGFloat(m[1]), c: CGFloat(m[2]), d: CGFloat(m[3]), tx: CGFloat(m[4]), ty: CGFloat(m[5]))
    }

    /// The pointer lifted: one core call for the whole gesture.
    func end(_ points: [CGPoint], samples: [Double]) {
        guard let g = gesture else { return }
        stopHold()
        gesture = nil
        switch g {
        case let .stroke(builder, _):
            try? builder.pushMany(samples: samples)
            commit(builder)
        case let .erase(track, _, partial, radius):
            var track = track
            for p in points { track += [Float(p.x), Float(p.y)] }
            eraseEnded(track, partial: partial, radius: radius)
        case let .lasso(polygon, had):
            lassoEnded(polygon + points, hadSelection: had)
        case let .move(start, dx, dy):
            if hypot(dx, dy) < Self.tapSlop * screen {
                // A tap on the selection: its menu.
                view?.inkTransform(selected, .identity)
                openMenu(.selection(highlighter: tool.selectionHighlighter, canPaste: InkClipboard.hasInk), at: start)
            } else {
                moveEnded(dx, dy)
            }
        case let .transform(_, _, _, matrix):
            transformEnded(matrix)
        }
    }

    /// The gesture was interrupted (a second finger, a tool change): nothing is written.
    func cancel() {
        stopHold()
        gesture = nil
        clearLive()
        view?.inkDim([])
        view?.inkErasePreview(hidden: [], pieces: [])
        view?.inkTransform(selected, .identity)
    }

    // MARK: Drawing a stroke

    private func drawLive(_ builder: InkStrokeBuilder, predicted: [Float]) {
        guard case let .stroke(_, color)? = gesture else { return }
        view?.inkLive(InkGeometry.path(builder.preview(predicted: predicted)), color: color)
    }

    private func clearLive() {
        view?.inkLive(nil, color: 0)
        view?.inkGuide(nil)
    }

    /// The pen lifted: one `addInkStroke`, then the page's strokes again; the live stroke stays until the stored one is drawn.
    private func commit(_ builder: InkStrokeBuilder) {
        guard builder.pointCount() > 0, host != nil else { clearLive(); return }
        write("save the stroke", { page in _ = try page.addInkStroke(builder: builder) }) { [weak self] _ in
            self?.reload { [weak self] in self?.clearLive() }
        }
    }

    // MARK: Draw and hold

    /// The pen is at `p`: if it has wandered off its resting place, the half-second starts again there.
    private func armHold(at p: CGPoint) {
        guard tool.shapeSnap, case let .stroke(builder, _)? = gesture, builder.heldShape() == nil else { return }
        if let a = holdAnchor, hypot(p.x - a.x, p.y - a.y) <= Self.holdSlop * screen { return }
        holdAnchor = p
        holdTimer?.invalidate()
        // Common modes: it fires while touches are being tracked too.
        let timer = Timer(timeInterval: Self.holdDelay, repeats: false) { [weak self] _ in self?.holdFired() }
        RunLoop.main.add(timer, forMode: .common)
        holdTimer = timer
    }

    private func stopHold() {
        holdTimer?.invalidate()
        holdTimer = nil
        holdAnchor = nil
    }

    /// The pen rested: core recognises the stroke; on a match the live stroke becomes the shape, and moving the pen before
    /// lifting turns and scales it. Nothing matched: the stroke goes on as drawn.
    private func holdFired() {
        holdTimer = nil
        guard case let .stroke(builder, _)? = gesture, builder.heldShape() == nil else { return }
        guard builder.snapShape() != nil else { return }
        view?.inkShapeSnapped()
        drawLive(builder, predicted: [])
    }

    // MARK: Erasing

    private func eraseMoved(to points: [CGPoint]) {
        guard case .erase(var track, var hits, let partial, let radius)? = gesture else { return }
        let r = CGFloat(radius)
        for p in points {
            let last = track.count >= 2 ? CGPoint(x: CGFloat(track[track.count - 2]), y: CGFloat(track[track.count - 1])) : p
            if p != last { track += [Float(p.x), Float(p.y)] }
            if partial { continue }
            for (id, s) in strokes where !hits.contains(id) && Self.touches(s, from: last, to: p, radius: r) { hits.insert(id) }
        }
        gesture = .erase(track: track, hits: hits, partial: partial, radius: radius)
        // The eraser's circle, and what it takes: whole strokes dimmed, or the cut strokes as they will be.
        if let p = points.last {
            view?.inkGuide(CGPath(ellipseIn: CGRect(x: p.x - r, y: p.y - r, width: r * 2, height: r * 2), transform: nil))
        }
        if partial { previewErase() } else { view?.inkDim(hits) }
    }

    /// The page's ink model, fetched once per page for the partial eraser's preview.
    private func loadModel() {
        guard model == nil, !modelLoading, let host else { return }
        modelLoading = true
        let slot = InkSlot<InkPageModel>()
        host.boxCall({ page in slot.value = page.inkModel() }) { [weak self, weak host] _ in
            guard let self else { return }
            self.modelLoading = false
            if let host, self.host === host { self.model = slot.value }
            self.previewErase()
        }
    }

    /// The partial eraser's live result: core's erase along the track so far, not written; one at a time, the newest track
    /// wins. The write happens once, when the pen lifts.
    private func previewErase() {
        guard case let .erase(track, _, true, radius)? = gesture, let model else { return }
        if previewBusy { previewAgain = true; return }
        previewBusy = true
        let mine = generation
        Self.previewQueue.async { [weak self] in
            let edit = try? model.erase(track: track, radius: radius, partial: true)
            let hidden = Set(edit?.removed.map(\.id) ?? [])
            let pieces = edit?.added.compactMap { inkBlobDrawItem(id: $0.id, data: $0.data, dark: false) } ?? []
            DispatchQueue.main.async {
                guard let self else { return }
                self.previewBusy = false
                guard mine == self.generation, case .erase(_, _, true, _)? = self.gesture else { return }
                self.view?.inkErasePreview(hidden: hidden, pieces: pieces)
                if self.previewAgain {
                    self.previewAgain = false
                    self.previewErase()
                }
            }
        }
    }

    /// Whether the disc of `radius`, dragged from `a` to `b`, reaches a stroke's ink (its stored points as a line, with the
    /// stroke's width): what the core's `eraseInk` will do, close enough to show it before the pen lifts.
    private static func touches(_ s: InkStrokeInfo, from a: CGPoint, to b: CGPoint, radius: CGFloat) -> Bool {
        guard let box = s.bounds else { return false }
        let hit = CGRect(x: min(a.x, b.x) - radius, y: min(a.y, b.y) - radius, width: abs(a.x - b.x) + radius * 2, height: abs(a.y - b.y) + radius * 2)
        guard hit.intersects(CGRect(x: CGFloat(box.minX), y: CGFloat(box.minY), width: CGFloat(box.maxX - box.minX), height: CGFloat(box.maxY - box.minY))) else { return false }
        let reach = radius + CGFloat(s.width) * 0.5
        let pts = s.points
        let n = pts.count / 6
        guard n > 0 else { return false }
        func seg(_ i: Int) -> (CGPoint, CGPoint) {
            let p = CGPoint(x: CGFloat(pts[i * 6]), y: CGFloat(pts[i * 6 + 1]))
            let q = i + 1 < n ? CGPoint(x: CGFloat(pts[(i + 1) * 6]), y: CGFloat(pts[(i + 1) * 6 + 1])) : p
            return (p, q)
        }
        for i in 0..<n {
            let (p, q) = seg(i)
            if distance(segment: (a, b), to: (p, q)) <= reach { return true }
        }
        return false
    }

    private static func distance(segment s1: (CGPoint, CGPoint), to s2: (CGPoint, CGPoint)) -> CGFloat {
        // Close enough for a preview: the nearest of the end points and, along s1, a few steps.
        var best = CGFloat.greatestFiniteMagnitude
        let steps = max(2, Int(hypot(s1.1.x - s1.0.x, s1.1.y - s1.0.y) / 3))
        for k in 0...steps {
            let f = CGFloat(k) / CGFloat(steps)
            let p = CGPoint(x: s1.0.x + (s1.1.x - s1.0.x) * f, y: s1.0.y + (s1.1.y - s1.0.y) * f)
            best = min(best, distance(point: p, toSegment: s2))
        }
        return best
    }

    private static func distance(point p: CGPoint, toSegment s: (CGPoint, CGPoint)) -> CGFloat {
        let dx = s.1.x - s.0.x, dy = s.1.y - s.0.y
        let len2 = dx * dx + dy * dy
        let f = len2 > 0 ? min(max(((p.x - s.0.x) * dx + (p.y - s.0.y) * dy) / len2, 0), 1) : 0
        return hypot(p.x - (s.0.x + dx * f), p.y - (s.0.y + dy * f))
    }

    private func eraseEnded(_ track: [Float], partial: Bool, radius: Float) {
        guard host != nil, track.count >= 2 else {
            clearLive()
            view?.inkDim([])
            view?.inkErasePreview(hidden: [], pieces: [])
            return
        }
        write("erase", { page in _ = try page.eraseInk(track: track, radius: radius, partial: partial) }) { [weak self] _ in
            self?.reload { [weak self] in
                self?.clearLive()
                self?.view?.inkDim([])
                self?.view?.inkErasePreview(hidden: [], pieces: [])
            }
        }
    }

    // MARK: Lasso, its menu, the clipboard

    private func drawLasso(_ polygon: [CGPoint]) {
        let p = CGMutablePath()
        if let first = polygon.first {
            p.move(to: first)
            for pt in polygon.dropFirst() { p.addLine(to: pt) }
        }
        view?.inkGuide(p)
    }

    /// The press is on the selection: inside its outline, or on the outline itself.
    private func inSelection(_ p: CGPoint) -> Bool {
        guard let outline else { return selectionRect().insetBy(dx: -12, dy: -12).contains(p) }
        if outline.contains(p, using: .evenOdd) { return true }
        return outline.copy(strokingWithWidth: 24 * screen, lineCap: .round, lineJoin: .round, miterLimit: 1).contains(p)
    }

    private func lassoEnded(_ polygon: [CGPoint], hadSelection: Bool) {
        view?.inkGuide(nil)
        guard let host else { return }
        var minX = CGFloat.infinity, minY = CGFloat.infinity, maxX = -CGFloat.infinity, maxY = -CGFloat.infinity
        for p in polygon {
            minX = min(minX, p.x); maxX = max(maxX, p.x); minY = min(minY, p.y); maxY = max(maxY, p.y)
        }
        let slot = InkSlot<[String]>()
        let tap = polygon.count < 3 || hypot(maxX - minX, maxY - minY) < 6
        let flat = polygon.flatMap { [Float($0.x), Float($0.y)] }
        let at = tap ? (polygon.first ?? .zero) : CGPoint(x: (minX + maxX) / 2, y: (minY + maxY) / 2)
        host.boxCall({ page in
            slot.value = tap
                ? try page.inkHitPoint(x: Float(at.x), y: Float(at.y), radius: 6)
                : try page.inkHitLasso(polygon: flat, minFraction: 0.5)
        }) { [weak self] error in
            guard let self else { return }
            if let error { self.notify?("Couldn't select: \(CoreBridge.message(error))"); return }
            let ids = slot.value ?? []
            if tap {
                // A tap picks the top stroke. On blank canvas it offers Paste when there is something to paste (a tap that
                // only clears a selection offers nothing).
                if let top = ids.max(by: { (self.order.firstIndex(of: $0) ?? 0) < (self.order.firstIndex(of: $1) ?? 0) }) {
                    self.setSelection([top])
                } else if !hadSelection {
                    let ink = InkClipboard.hasInk
                    let image = !ink && self.pasteImage != nil && InkClipboard.hasImage
                    if ink || image { self.openMenu(.blank(ink: ink, image: image), at: at) }
                }
                return
            }
            // The loop as drawn stays as the selection's outline and handle: no menu, no frame.
            let loop = CGMutablePath()
            if let first = polygon.first {
                loop.move(to: first)
                for pt in polygon.dropFirst() { loop.addLine(to: pt) }
                loop.closeSubpath()
            }
            self.setSelection(Set(ids), outline: ids.isEmpty ? nil : loop)
        }
    }

    private func openMenu(_ menu: InkMenu, at p: CGPoint) {
        menuPoint = p
        view?.inkMenu(menu, at: p)
    }

    /// A choice from the lasso's menu.
    func perform(_ action: InkMenuAction) {
        let ids = Array(selected)
        let p = menuPoint
        switch action {
        case let .color(c):
            // The palette on show is the highlighters' or the pens'; only strokes of that tool change.
            let mine = ofShownTool(ids)
            guard !mine.isEmpty else { return }
            modelEdit("change the colour", outline: outline) { $0.restyle(ids: mine, color: c, width: nil) }
        case let .width(w):
            let mine = ofShownTool(ids)
            guard !mine.isEmpty else { return }
            modelEdit("change the width", outline: outline) { $0.restyle(ids: mine, color: nil, width: w) }
        case .duplicate:
            guard !ids.isEmpty else { return }
            var t = CGAffineTransform(translationX: 16, y: 16)
            let moved = outline.flatMap { $0.copy(using: &t) }
            modelEdit("duplicate", outline: moved) { $0.duplicate(ids: ids, dx: 16, dy: 16) }
        case .bringToFront:
            guard !ids.isEmpty else { return }
            modelEdit("bring to front", outline: outline) { $0.bringToFront(ids: ids) }
        case .sendToBack:
            guard !ids.isEmpty else { return }
            modelEdit("send to back", outline: outline) { $0.sendToBack(ids: ids) }
        case .copy:
            copySelected(then: nil)
        case .cut:
            copySelected { [weak self] in self?.deleteSelected() }
        case .delete:
            deleteSelected()
        case .paste:
            guard let clip = InkClipboard.ink else { return }
            modelEdit("paste", outline: nil) { try $0.paste(clip: clip, x: Float(p.x), y: Float(p.y)) }
        case .pasteImage:
            pasteImage?(p)
        }
    }

    private func ofShownTool(_ ids: [String]) -> [String] {
        let hl: UInt8 = tool.selectionHighlighter ? 1 : 0
        return ids.filter { (strokes[$0]?.tool == 1 ? 1 : 0) == hl }
    }

    /// The selection to the clipboard: our private type (to paste on any page), and a picture for other apps.
    private func copySelected(then: (() -> Void)?) {
        guard let host, !selected.isEmpty else { return }
        let ids = Array(selected)
        let slot = InkSlot<Data>()
        host.boxCall({ page in slot.value = page.inkModel().copy(ids: ids) }) { [weak self] error in
            if let error { self?.notify?("Couldn't copy: \(CoreBridge.message(error))"); return }
            guard let clip = slot.value, !clip.isEmpty else { return }
            InkClipboard.put(clip)
            then?()
        }
    }

    private func selectionRect() -> CGRect {
        var rect = CGRect.null
        for id in selected {
            guard let b = strokes[id]?.bounds else { continue }
            rect = rect.union(CGRect(x: CGFloat(b.minX), y: CGFloat(b.minY), width: CGFloat(b.maxX - b.minX), height: CGFloat(b.maxY - b.minY)))
        }
        return rect
    }

    /// The frame round the selection as core's `InkRect` (what the handle calls take).
    private func selectionFrame() -> InkRect? {
        let r = selectionRect()
        guard !selected.isEmpty, !r.isNull else { return nil }
        return InkRect(minX: Float(r.minX), minY: Float(r.minY), maxX: Float(r.maxX), maxY: Float(r.maxY))
    }

    /// Where the eight resize handles and the rotate handle go (core's `inkHandlePosition`).
    private func handlePoints(_ frame: InkRect) -> [CGPoint] {
        let z = Float(max(zoom(), 0.05))
        return (UInt8(0)...8).compactMap { h in
            let xy = inkHandlePosition(frame: frame, handle: h, zoom: z)
            return xy.count == 2 ? CGPoint(x: CGFloat(xy[0]), y: CGFloat(xy[1])) : nil
        }
    }

    /// Select `ids` with `outline` drawn round them (nil: a rounded frame a little outside their ink).
    private func setSelection(_ ids: Set<String>, outline: CGPath? = nil) {
        selected = ids
        let rect = selectionRect()
        let shown = !(ids.isEmpty || rect.isNull)
        self.outline = shown
            ? (outline ?? CGPath(roundedRect: rect.insetBy(dx: -6, dy: -6), cornerWidth: 6, cornerHeight: 6, transform: nil))
            : nil
        let frame = shown ? selectionFrame() : nil
        view?.inkSelection(self.outline, handles: frame.map(handlePoints) ?? [])
        let infos = ids.compactMap { strokes[$0] }
        tool.setSelectionCount(ids.count, highlighter: !infos.isEmpty && infos.allSatisfy { $0.tool == 1 })
    }

    /// One edit of the page's ink through core's model: the model returns the `InkEdit`, `commitInkEdit` writes it (one
    /// transaction, one undo step). The strokes it made have new ids; the selection follows them, drawn with `outline`.
    private func modelEdit(_ what: String, outline: CGPath?, _ make: @escaping (InkPageModel) throws -> InkEdit) {
        guard host != nil else { return }
        let slot = InkSlot<[String]>()
        write(what, { page in
            let edit = try make(page.inkModel())
            guard !edit.removed.isEmpty || !edit.added.isEmpty else { return }
            _ = try page.commitInkEdit(edit: edit)
            slot.value = edit.added.map(\.id)
        }) { [weak self] ok in
            guard let self else { return }
            if !ok {
                self.view?.inkTransform(self.selected, .identity)
                return
            }
            let following = Set(slot.value ?? [])
            self.reload { [weak self] in
                guard let self else { return }
                self.view?.inkTransform([], .identity)
                guard !following.isEmpty else { return }
                self.setSelection(following.filter { self.strokes[$0] != nil }, outline: outline)
            }
        }
    }

    /// A handle was let go: the dragged matrix is applied to the selected strokes (`InkPageModel.transform`); the outline
    /// turns and scales with them.
    private func transformEnded(_ matrix: [Float]) {
        guard host != nil, matrix.count == 6, !selected.isEmpty else {
            view?.inkTransform(selected, .identity)
            return
        }
        let ids = Array(selected)
        var t = Self.affine(matrix)
        let turned = outline.flatMap { $0.copy(using: &t) }
        modelEdit("resize", outline: turned) { try $0.transform(ids: ids, matrix: matrix, scaleWidth: false) }
    }

    /// Clear the lasso's selection (the page went read-only, the tool changed).
    func clearSelection() { setSelection([]) }

    private func moveEnded(_ dx: CGFloat, _ dy: CGFloat) {
        guard host != nil, !selected.isEmpty else { view?.inkTransform(selected, .identity); return }
        let ids = Array(selected)
        var t = CGAffineTransform(translationX: dx, y: dy)
        let moved = outline.flatMap { $0.copy(using: &t) }
        let slot = InkSlot<[InkMovedStroke]>()
        write("move", { page in slot.value = try page.moveInkStrokes(ids: ids, dx: Float(dx), dy: Float(dy)) }) { [weak self] ok in
            guard let self else { return }
            if !ok {
                self.view?.inkTransform(self.selected, .identity)
                return
            }
            // The moved strokes have new ids: the selection follows them.
            let map = Dictionary((slot.value ?? []).map { ($0.oldId, $0.newId) }, uniquingKeysWith: { a, _ in a })
            let following = Set(ids.map { map[$0] ?? $0 })
            self.reload { [weak self] in
                guard let self else { return }
                self.view?.inkTransform([], .identity)
                self.setSelection(following.filter { self.strokes[$0] != nil }, outline: moved)
            }
        }
    }

    private func deleteSelected() {
        guard host != nil, !selected.isEmpty else { return }
        let ids = Array(selected)
        write("delete", { page in _ = try page.deleteInkStrokes(ids: ids) }) { [weak self] _ in
            self?.setSelection([])
            self?.reload()
        }
    }
}
