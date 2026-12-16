import CoreGraphics

/// Page zoom belongs to ink mode (a pen tool chosen): two fingers pinch the page, a double tap zooms, the Mac's trackpad magnifies
/// and View ▸ Zoom works. Typing keeps the page at 100%: the zoom range is locked to 1…1 (UIScrollView and NSScrollView do not
/// zoom when the minimum equals the maximum, whatever their own gesture recognizers say), so plain scroll and text selection stay.
/// Leaving ink puts the page back at 100%; entering ink starts from 100%. Pure logic, unit-tested (UnitTests/ZoomPolicyTests.swift).
enum ZoomPolicy {
    /// iPad/iPhone canvas (`PageScrollView`) and Mac canvas (`MacCanvasView`) ranges while inking.
    static let touchRange: ClosedRange<CGFloat> = 0.25...4
    static let macRange: ClosedRange<CGFloat> = 0.5...3

    static func allowsZoom(inking: Bool) -> Bool { inking }

    /// The zoom range for the mode: the platform's range in ink mode, exactly 1 while typing.
    static func range(inking: Bool, mac: Bool = false) -> ClosedRange<CGFloat> {
        guard allowsZoom(inking: inking) else { return 1...1 }
        return mac ? macRange : touchRange
    }

    /// The scale to show after the mode changed (or the page was laid out): kept in ink mode (clamped to the range), 1 while typing.
    static func scale(_ current: CGFloat, inking: Bool, mac: Bool = false) -> CGFloat {
        let r = range(inking: inking, mac: mac)
        return min(max(current, r.lowerBound), r.upperBound)
    }
}
