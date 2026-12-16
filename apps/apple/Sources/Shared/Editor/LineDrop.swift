import CoreGraphics
import NotiveloCore
import Foundation

/// Where a line dragged by its handle lands in its own box: the core's rules (`EditorSession.lineDrop*`,
/// docs/design/drag-drop-rules.md), the same on the web, Windows and here.
///
/// Before, the drop went "before or after the block under the pointer", found from the pointer's x too: over the gutter, a
/// bullet or a nested indent that was another line, and a task dropped on a list line went before or after the whole list,
/// so it couldn't be dropped midway through a bullet list. Now the pointer's height picks the gap between two rows anywhere
/// across the box (gutter included), its x only snaps among the levels valid there, and one indicator line with a hint
/// ("Subtask of …", "Under …") shows the result.
struct LineDropTarget {
    let from: Int
    let above: UInt32?
    let below: UInt32?
    let spot: UInt32
    /// The indicator, box coordinates: where the line's text will start, and the gap's height.
    let x: CGFloat
    let y: CGFloat
    let hint: String?
}

enum LineDrop {
    /// How far left of a box the drop zone reaches (its gutter: the grips and fold arrows).
    static let gutter = CGFloat(lineDropGutter())

    /// How far a line's text is indented by the containers it sits in (as `BoxRender` lays them out).
    static func indent(_ containers: [String]) -> CGFloat {
        containers.reduce(0) { sum, c in
            switch c {
            case "listItem": return sum + BoxTextRenderer.listIndent
            case "taskItem": return sum + 3.2 + 15 + 8
            case "taskRef": return sum + 38
            case "blockquote": return sum + 3 + 16
            case "callout": return sum + 1 + 12 + 28 + 10
            case "detailsSummary", "detailsContent": return sum + 26
            default: return sum
            }
        }
    }

    /// The drop for a line dragged from view offset `from`, the pointer at `p` (box coordinates). `lineRect` is the box's caret
    /// rect at a view offset (box coordinates: x is where the text there starts). Nil: nothing to drop on.
    static func target(_ session: EditorSession, from: Int, at p: CGPoint, lineRect: (Int) -> CGRect) -> LineDropTarget? {
        struct Row { let index: UInt32; let top: CGFloat; let bottom: CGFloat; let x: CGFloat; let containers: [String] }
        var rows: [Row] = []
        for (i, r) in session.lineDropRows(from: UInt32(from)).enumerated() {
            let a = lineRect(Int(r.offset))
            let b = lineRect(Int(r.end))
            // Folded away (a collapsed task's notes, a closed toggle): not a row on screen.
            guard a.height > 0.5 else { continue }
            rows.append(Row(index: UInt32(i), top: a.minY, bottom: max(a.maxY, b.maxY), x: a.minX, containers: r.containers))
        }
        guard !rows.isEmpty,
              let g = lineDropGap(tops: rows.map { Double($0.top) }, bottoms: rows.map { Double($0.bottom) }, y: Double(p.y)) else { return nil }
        let gap = Int(g.gap)
        let above = gap > 0 ? rows[gap - 1] : nil
        let below = gap < rows.count ? rows[gap] : nil
        let spots = session.lineDropSpots(from: UInt32(from), above: above?.index, below: below?.index)
        guard !spots.isEmpty else { return nil }
        // Where a line with no containers starts: measured from a row, so any inset or zoom is right.
        let origin = rows[0].x - indent(rows[0].containers)
        let xs = spots.map { Double(origin + indent($0.containers)) }
        let hovered = rows[Int(g.hovered)]
        guard let pick = lineDropPick(xs: xs, hoveredX: Double(hovered.x), x: Double(p.x)) else { return nil }
        let y: CGFloat
        if let above, let below { y = (above.bottom + below.top) / 2 } else if let above { y = above.bottom + 2 } else { y = (below?.top ?? 0) - 2 }
        return LineDropTarget(from: from, above: above?.index, below: below?.index, spot: pick, x: CGFloat(xs[Int(pick)]), y: y,
                              hint: spots[Int(pick)].hint)
    }
}
