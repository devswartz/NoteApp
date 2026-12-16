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
    /// One visual line (row) of the box: its characters start at `lo`, a caret at its end goes to `end` (`caretOffset`)
    /// and draws at x = `endX` (text-container coordinates).
    struct Row: Equatable {
        let lo: Int
        let end: Int
        let endX: CGFloat
    }

    /// The row under `p` (text-container coordinates): the line whose band holds `p.y`; in the gap between two rows of a
    /// paragraph (line spacing), the one above. Nil outside every paragraph's frame.
    static func row(at p: CGPoint, layout lm: NSTextLayoutManager, storage cs: NSTextContentStorage, text: NSString) -> Row? {
        var found: Row?
        let doc = cs.documentRange.location
        lm.enumerateTextLayoutFragments(from: nil, options: [.ensuresLayout]) { frag in
            let f = frag.layoutFragmentFrame
            if p.y < f.minY { return false }
            guard p.y < f.maxY else { return true }
            let start = cs.offset(from: doc, to: frag.rangeInElement.location)
            let lines = frag.textLineFragments
            guard let line = lines.last(where: { $0.typographicBounds.minY + f.minY <= p.y }) ?? lines.first else { return false }
            let lo = min(max(start + line.characterRange.location, 0), text.length)
            let end = caretOffset(lineStart: lo, lineEnd: start + NSMaxRange(line.characterRange), text: text)
            // Where the caret at `end` draws; the glyphs' right edge when TextKit gives no segment.
            var x = line.typographicBounds.offsetBy(dx: f.minX, dy: f.minY).maxX
            if let loc = cs.location(doc, offsetBy: end) {
                lm.enumerateTextSegments(in: NSTextRange(location: loc), type: .standard, options: [.rangeNotRequired]) { _, r, _, _ in
                    x = r.minX
                    return false
                }
            }
            found = Row(lo: lo, end: end, endX: x)
            return false
        }
        return found
    }

    /// The end offset of the row under `p` (text-container coordinates) when `p` is right of its end; nil otherwise
    /// (over the glyphs, left of them, or outside the paragraphs: TextKit's own hit testing answers those).
    static func endOffset(at p: CGPoint, layout lm: NSTextLayoutManager, storage cs: NSTextContentStorage, text: NSString) -> Int? {
        guard let r = row(at: p, layout: lm, storage: cs, text: text), p.x >= r.endX else { return nil }
        return r.end
    }

    /// The caret offset for a tap or click at `p`: right of a row's end, that end; over the row, TextKit's answer `hit` kept
    /// on the tapped row. TextKit answers a point over a line's last glyph or its trailing space with the offset after the
    /// line (the next row's start, or after the paragraph break), which drew the caret at the start of the NEXT line.
    static func offset(at p: CGPoint, hit: Int?, layout lm: NSTextLayoutManager, storage cs: NSTextContentStorage, text: NSString) -> Int {
        guard let r = row(at: p, layout: lm, storage: cs, text: text) else { return min(max(hit ?? text.length, 0), text.length) }
        if p.x >= r.endX { return r.end }
        return clamp(hit ?? r.end, to: r)
    }

    /// `o` kept on `row`: between its start and its end caret.
    static func clamp(_ o: Int, to row: Row) -> Int { min(max(o, row.lo), max(row.end, row.lo)) }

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
