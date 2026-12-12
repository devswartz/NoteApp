import CoreGraphics
import Foundation
import NotiveloCore
import Observation

// "Full width" (PARITY row 122): native only, a per-device View setting (the web has no setting for it, its pages are always laid out
// on the visible width). Off is today's look: a box keeps its own width unless it is a wide box. On: every box on the canvas runs
// out to the right edge of the window (40 pt in), stopping 20 pt short of a box that sits to its right on the same lines. The
// setting lives in UserDefaults (nothing goes to the server) and changes the drawn width only, never the page's data. iPad and Mac
// (the iPhone canvas is stacked, already full width).

@Observable
final class FullWidth {
    static let shared = FullWidth()
    /// Posted when the setting changes, so a canvas on screen lays out again.
    static let changed = Notification.Name("FullWidthChanged")
    private static let key = "fullWidth"

    var on: Bool {
        didSet {
            guard on != oldValue else { return }
            UserDefaults.standard.set(on, forKey: Self.key)
            NotificationCenter.default.post(name: Self.changed, object: nil)
        }
    }

    private init() {
        // Look shots of the setting: `-lookState full-width` shows it on.
        on = UserDefaults.standard.bool(forKey: Self.key) || LookData.state == "full-width"
    }

    /// The drawn width of `box` with full width on: from its left edge to `visible - 40`, but never narrower than it is now and
    /// never over a box to its right that shares its lines (`height` gives a box's drawn height).
    static func width(of box: PageBox, among boxes: [PageBox], origin: CGFloat, visible: CGFloat, height: (PageBox) -> CGFloat) -> CGFloat {
        let left = origin + CGFloat(box.x)
        var room = visible - 40 - left
        let top = CGFloat(box.y), bottom = top + height(box)
        for other in boxes where other.id != box.id && CGFloat(other.x) > CGFloat(box.x) {
            let otherTop = CGFloat(other.y)
            guard otherTop < bottom, otherTop + height(other) > top else { continue }
            room = min(room, CGFloat(other.x - box.x) - 20)
        }
        return max(room, CGFloat(box.w), 120)
    }
}
