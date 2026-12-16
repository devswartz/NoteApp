import CoreGraphics

/// Narrow windows never overlap boxes (the same view-only rule as the web's `pushDown` in `src/editor/canvasGeom.ts` and Windows).
/// A wide box drawn narrower than its stored width wraps taller, so the boxes under it that share its columns are drawn lower
/// (16 pt under it), and so on down the page. Nothing moves unless a wide box is squeezed: wide windows look as before. The
/// pushed y is for drawing only; it is never written to the page. Placed canvases only (iPad, Mac); phones stack their boxes.
/// The rule is described for every platform in docs/rewrite/LOOK.md 4.5.1 ("Narrow windows").
enum PushDown {
    static let gap: CGFloat = 16

    /// A box as drawn: stored x/y, drawn width and height, and whether it is a wide box drawn narrower than its stored width.
    struct Box {
        var id: String
        var x: CGFloat
        var y: CGFloat
        var w: CGFloat
        var h: CGFloat
        var squeezed: Bool
    }

    /// The drawn y of each box (page coordinates), keyed by id.
    static func ys(_ boxes: [Box]) -> [String: CGFloat] {
        let order = boxes.sorted { a, b in
            if a.y != b.y { return a.y < b.y }
            if a.x != b.x { return a.x < b.x }
            return a.id < b.id
        }
        var ys: [String: CGFloat] = [:]
        var pushers: [(box: Box, y: CGFloat)] = []
        for b in order {
            var y = b.y
            for a in pushers {
                if a.box.y >= b.y { continue }
                if a.box.x >= b.x + b.w || b.x >= a.box.x + a.box.w { continue }
                let bottom = a.y + a.box.h
                if bottom > y { y = bottom + gap }
            }
            ys[b.id] = y
            if y != b.y || b.squeezed { pushers.append((b, y)) }
        }
        return ys
    }
}
