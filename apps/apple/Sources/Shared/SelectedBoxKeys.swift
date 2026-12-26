import Foundation

/// The keys of a box selected as a whole (the web's `onBoxKey`, `src/editor/canvasGeom.ts`): Tab and Shift+Tab go to the next
/// or previous box in reading order, and the arrows nudge the box. Pure rules, shared by the iPad canvas and the unit tests.
enum SelectedBoxKeys {
    enum Arrow { case left, right, up, down }

    /// A box as drawn: its id and where its top-left corner is (page points).
    struct Spot: Equatable {
        let id: String
        let x: Double
        let y: Double
    }

    /// The web's NUDGE and NUDGE_FINE (Shift).
    static let step = 10.0
    static let fineStep = 1.0

    /// The boxes in reading order: top to bottom, then left to right.
    static func readingOrder(_ boxes: [Spot]) -> [String] {
        boxes.sorted { a, b in a.y != b.y ? a.y < b.y : a.x < b.x }.map(\.id)
    }

    /// The box after (or before) `id` in reading order; nil at either end, or when `id` is not on the page.
    static func adjacent(to id: String, in boxes: [Spot], back: Bool) -> String? {
        let order = readingOrder(boxes)
        guard let i = order.firstIndex(of: id) else { return nil }
        let j = back ? i - 1 : i + 1
        return order.indices.contains(j) ? order[j] : nil
    }

    /// Where an arrow moves a box at (x, y): 10 pt, 1 pt with Shift; on a ruled page up and down go one whole line on the
    /// grid whatever Shift says (the web's `nudgeOnGrid`). Never left of or above the page.
    static func nudged(x: Double, y: Double, arrow: Arrow, fine: Bool, ruled: Bool, unit: Double) -> (x: Double, y: Double) {
        let d = fine ? fineStep : step
        switch arrow {
        case .left: return (max(x - d, 0), max(y, 0))
        case .right: return (max(x + d, 0), max(y, 0))
        case .up, .down:
            let sign = arrow == .up ? -1.0 : 1.0
            if ruled {
                let onGrid = max(0, (y / unit).rounded() * unit)
                return (max(x, 0), max(0, ((onGrid + sign * unit) / unit).rounded() * unit))
            }
            return (max(x, 0), max(y + sign * d, 0))
        }
    }
}
