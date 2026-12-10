import SwiftUI
#if os(macOS)
import AppKit
#endif

extension View {
    /// The Mac: this view floats over the page canvas (a menu or picker and the catcher behind it, the task sheet, a dialog,
    /// the search, a toast, the template picker), so the canvas leaves the mouse to it: no clicks, drags or scrolls reach the
    /// text under it, and the text's I-beam doesn't show through (`CanvasCover`). SwiftUI drawn over an AppKit view in the same
    /// hosting view doesn't stop AppKit's hit test, tracking areas or cursor rects. Nothing on iPad/iPhone, where UIKit's hit
    /// test goes through SwiftUI's own (the pointer and touches already stop at the overlay).
    @ViewBuilder func coversCanvas(_ active: Bool = true) -> some View {
        #if os(macOS)
        if active { self.background { CanvasCoverMarker() } } else { self }
        #else
        self
        #endif
    }
}

#if os(macOS)
/// What floats over the page canvas, as AppKit views (the `coversCanvas` markers, the canvas's own popups): the canvas's
/// hit test, cursor rects and pointer tracking leave these areas alone.
enum CanvasCover {
    /// A cover appeared, moved or went (the canvas's cursor rects are set again).
    static let changed = Notification.Name("CanvasCover.changed")
    private static let views = NSHashTable<NSView>.weakObjects()

    static func add(_ view: NSView) {
        views.add(view)
        post()
    }

    static func remove(_ view: NSView) {
        views.remove(view)
        post()
    }

    static func post() { NotificationCenter.default.post(name: changed, object: nil) }

    /// The covers shown in `window`, in window coordinates; without those inside `inside` (a view's own popups are its own).
    static func rects(in window: NSWindow?, outside inside: NSView? = nil) -> [CGRect] {
        guard let window else { return [] }
        return views.allObjects.compactMap { (v: NSView) -> CGRect? in
            guard v.window === window, !v.isHiddenOrHasHiddenAncestor else { return nil }
            if let inside, v.isDescendant(of: inside) { return nil }
            let r = v.convert(v.bounds, to: nil)
            return r.isEmpty ? nil : r
        }
    }

    /// A cover is over `point` (window coordinates).
    static func covers(_ point: CGPoint, in window: NSWindow?, outside inside: NSView? = nil) -> Bool {
        rects(in: window, outside: inside).contains { $0.contains(point) }
    }

    /// The covers in `view`'s coordinates.
    static func rects(in view: NSView) -> [CGRect] { rects(in: view.window).map { view.convert($0, from: nil) } }

    /// `rect` (`view`'s coordinates) less the covers: where `view` may put a cursor rect.
    static func uncovered(_ rect: CGRect, in view: NSView) -> [CGRect] {
        MacBoxView.cursorBands(rect, minus: rects(in: view))
    }

    /// The pointer over a cover at `point` (window coordinates): the I-beam over a text field in it, else the arrow.
    static func cursor(at point: CGPoint, in window: NSWindow) -> NSCursor {
        guard let content = window.contentView else { return .arrow }
        let hit = content.hitTest(content.superview?.convert(point, from: nil) ?? point)
        if let text = hit as? NSTextView, text.isSelectable { return .iBeam }
        if let field = hit as? NSTextField, field.isEditable || field.isSelectable { return .iBeam }
        return .arrow
    }
}

/// The page title's field: no I-beam under a menu or sheet over the page.
final class CoverAwareTextField: NSTextField {
    override func addCursorRect(_ rect: NSRect, cursor: NSCursor) {
        for r in CanvasCover.uncovered(rect, in: self) { super.addCursorRect(r, cursor: cursor) }
    }
}

/// A `coversCanvas` view's frame, as an AppKit view: never takes the mouse itself.
private struct CanvasCoverMarker: NSViewRepresentable {
    final class Marker: NSView {
        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window != nil { CanvasCover.add(self) } else { CanvasCover.remove(self) }
        }

        override func setFrameSize(_ newSize: NSSize) {
            super.setFrameSize(newSize)
            CanvasCover.post()
        }

        override func setFrameOrigin(_ newOrigin: NSPoint) {
            super.setFrameOrigin(newOrigin)
            CanvasCover.post()
        }
    }

    func makeNSView(context: Context) -> Marker { Marker() }

    func updateNSView(_ view: Marker, context: Context) {}
}
#endif
