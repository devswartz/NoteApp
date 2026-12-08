import Foundation
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// Taps and clicks right of a line's last glyph (in the box, on that row): the caret goes to the end of that line.
/// TextKit 2's `textSelections(interactingAt:)` only answered over the glyphs: past them it gave no selection, and the
/// caller's fallback (the end of the box's text) put the caret on another line or left it where it was.
enum LineHit {
    /// The end offset of the line under `p` (text-container coordinates) when `p` is right of its last glyph; nil otherwise
    /// (over the glyphs, left of them, or between lines: TextKit's own hit testing answers those).
    static func endOffset(at p: CGPoint, layout lm: NSTextLayoutManager, storage cs: NSTextContentStorage, text: NSString) -> Int? {
        var found: Int?
        let doc = cs.documentRange.location
        lm.enumerateTextLayoutFragments(from: nil, options: [.ensuresLayout]) { frag in
            let f = frag.layoutFragmentFrame
            if p.y < f.minY { return false }
            guard p.y < f.maxY else { return true }
            let start = cs.offset(from: doc, to: frag.rangeInElement.location)
            for line in frag.textLineFragments {
                let b = line.typographicBounds.offsetBy(dx: f.minX, dy: f.minY)
                guard p.y >= b.minY, p.y < b.maxY, p.x >= b.maxX else { continue }
                var hi = min(start + NSMaxRange(line.characterRange), text.length)
                let lo = max(start + line.characterRange.location, 0)
                // Before the paragraph's break (or a hard line break), not after it.
                while hi > lo, [0x0A, 0x0D, 0x2028, 0x2029].contains(text.character(at: hi - 1)) { hi -= 1 }
                found = hi
                return false
            }
            return false
        }
        return found
    }
}
