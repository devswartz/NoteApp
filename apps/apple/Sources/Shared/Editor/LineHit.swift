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
    /// (over the glyphs, left of them, or between paragraphs: TextKit's own hit testing answers those).
    static func endOffset(at p: CGPoint, layout lm: NSTextLayoutManager, storage cs: NSTextContentStorage, text: NSString) -> Int? {
        var found: Int?
        let doc = cs.documentRange.location
        lm.enumerateTextLayoutFragments(from: nil, options: [.ensuresLayout]) { frag in
            let f = frag.layoutFragmentFrame
            if p.y < f.minY { return false }
            guard p.y < f.maxY else { return true }
            let start = cs.offset(from: doc, to: frag.rangeInElement.location)
            // The row under the point; in the gap between two rows (line spacing), the one above it.
            let lines = frag.textLineFragments
            guard let line = lines.last(where: { $0.typographicBounds.minY + f.minY <= p.y }) ?? lines.first else { return false }
            let b = line.typographicBounds.offsetBy(dx: f.minX, dy: f.minY)
            guard p.x >= b.maxX else { return false }
            found = caretOffset(lineStart: start + line.characterRange.location,
                                lineEnd: start + NSMaxRange(line.characterRange), text: text)
            return false
        }
        return found
    }

    /// Where the caret goes for a tap right of the line holding `text[lineStart..<lineEnd]`, so it shows on that line:
    /// - a hard break (paragraph end, line separator): before the break, not after it (after it is the next line's start);
    /// - the box's last line (no break after it): the end of the text;
    /// - a soft-wrapped line: before its last character. Its range end is the next visual line's first character, and a
    ///   caret there draws at the start of the next line (TextKit's downstream affinity), not at the end of this one.
    static func caretOffset(lineStart: Int, lineEnd: Int, text: NSString) -> Int {
        let lo = min(max(lineStart, 0), text.length)
        var hi = min(max(lineEnd, lo), text.length)
        if hi > lo, isBreak(text.character(at: hi - 1)) {
            while hi > lo, isBreak(text.character(at: hi - 1)) { hi -= 1 }
            return hi
        }
        if hi == text.length || hi == lo { return hi }
        // Soft wrap: step back over one whole character (a surrogate pair or emoji is one).
        return max(text.rangeOfComposedCharacterSequence(at: hi - 1).location, lo)
    }

    private static func isBreak(_ c: unichar) -> Bool { c == 0x0A || c == 0x0D || c == 0x2028 || c == 0x2029 }
}
