import XCTest

/// Where a tap right of a line puts the caret (`LineHit.caretOffset`): on the tapped line, never the next line's start.
final class LineHitTests: XCTestCase {
    func testHardBreakIsBeforeTheBreak() {
        let t = "one\ntwo\nthree" as NSString
        // "one\n" is 0..<4: the caret goes to 3 (end of "one"), not 4 (start of "two").
        XCTAssertEqual(LineHit.caretOffset(lineStart: 0, lineEnd: 4, text: t), 3)
        XCTAssertEqual(LineHit.caretOffset(lineStart: 4, lineEnd: 8, text: t), 7)
        XCTAssertEqual(LineHit.caretOffset(lineStart: 0, lineEnd: 4, text: "one\r\ntwo" as NSString), 3)
        XCTAssertEqual(LineHit.caretOffset(lineStart: 0, lineEnd: 4, text: "one\u{2028}two" as NSString), 3)
    }

    func testLastLineWithoutBreakIsTheTextEnd() {
        let t = "one\nthree" as NSString
        XCTAssertEqual(LineHit.caretOffset(lineStart: 4, lineEnd: 9, text: t), 9)
        XCTAssertEqual(LineHit.caretOffset(lineStart: 0, lineEnd: 5, text: "hello" as NSString), 5)
    }

    func testEmptyLineStaysOnIt() {
        let t = "a\n\nb" as NSString
        XCTAssertEqual(LineHit.caretOffset(lineStart: 2, lineEnd: 3, text: t), 2)
        XCTAssertEqual(LineHit.caretOffset(lineStart: 0, lineEnd: 0, text: "" as NSString), 0)
    }

    func testSoftWrapStaysOnTheVisualLine() {
        // "hello world again" wrapped after "world ": the line is 0..<12, and 12 is the next visual line's start.
        let t = "hello world again" as NSString
        XCTAssertEqual(LineHit.caretOffset(lineStart: 0, lineEnd: 12, text: t), 11)
        // A long word broken mid-word: still before the last character on the line.
        XCTAssertEqual(LineHit.caretOffset(lineStart: 0, lineEnd: 4, text: "abcdefgh" as NSString), 3)
        // An emoji at the wrap: one whole character back, not half a surrogate pair.
        let e = "ab😀cd" as NSString
        XCTAssertEqual(LineHit.caretOffset(lineStart: 0, lineEnd: 4, text: e), 2)
    }

    // MARK: Rows laid out by TextKit 2

    private func layout(_ string: String, width: CGFloat) -> (NSTextLayoutManager, NSTextContentStorage, [CGRect]) {
        let cs = NSTextContentStorage()
        let lm = NSTextLayoutManager()
        cs.addTextLayoutManager(lm)
        lm.textContainer = NSTextContainer(size: CGSize(width: width, height: 0))
        lm.textContainer?.lineFragmentPadding = 0
        cs.textStorage?.setAttributedString(NSAttributedString(string: string))
        lm.ensureLayout(for: lm.documentRange)
        var rows: [CGRect] = []
        lm.enumerateTextLayoutFragments(from: nil, options: [.ensuresLayout]) { frag in
            for line in frag.textLineFragments {
                rows.append(line.typographicBounds.offsetBy(dx: frag.layoutFragmentFrame.minX, dy: frag.layoutFragmentFrame.minY))
            }
            return true
        }
        return (lm, cs, rows)
    }

    func testTapRightOfEachRowEndsOnIt() {
        let s = "Hi\nSix\nTen"
        let t = s as NSString
        let (lm, cs, rows) = layout(s, width: 300)
        XCTAssertEqual(rows.count, 3)
        let ends = [2, 6, 10]
        for (i, r) in rows.enumerated() {
            let p = CGPoint(x: 290, y: r.midY)
            XCTAssertEqual(LineHit.endOffset(at: p, layout: lm, storage: cs, text: t), ends[i], "row \(i)")
            // Whatever TextKit answered (here: the next row's start), the caret stays on the tapped row.
            XCTAssertEqual(LineHit.offset(at: p, hit: ends[i] + 1, layout: lm, storage: cs, text: t), ends[i], "row \(i)")
            XCTAssertEqual(LineHit.offset(at: p, hit: nil, layout: lm, storage: cs, text: t), ends[i], "row \(i)")
        }
        // Over the glyphs, a hit past the row's end (over its last glyph's right half) is kept at the row's end.
        let mid = CGPoint(x: rows[1].minX + 2, y: rows[1].midY)
        XCTAssertEqual(LineHit.offset(at: mid, hit: 7, layout: lm, storage: cs, text: t), 6)
        XCTAssertEqual(LineHit.offset(at: mid, hit: 4, layout: lm, storage: cs, text: t), 4)
    }

    func testTapRightOfAWrappedRowEndsOnIt() {
        let s = String(repeating: "word ", count: 30)
        let t = s as NSString
        let (lm, cs, rows) = layout(s, width: 120)
        XCTAssertGreaterThan(rows.count, 2)
        let r = rows[0]
        let p = CGPoint(x: 119, y: r.midY)
        guard let row = LineHit.row(at: p, layout: lm, storage: cs, text: t) else { return XCTFail("no row under the tap") }
        XCTAssertEqual(row.lo, 0)
        let o = LineHit.offset(at: p, hit: nil, layout: lm, storage: cs, text: t)
        // Before the wrap, so the caret draws on the first row, not at the second row's start.
        XCTAssertLessThan(o, t.length)
        XCTAssertEqual(o, row.end)
        let next = LineHit.row(at: CGPoint(x: 1, y: rows[1].midY), layout: lm, storage: cs, text: t)
        XCTAssertNotNil(next)
        XCTAssertLessThan(o, next?.lo ?? 0)
    }
}
