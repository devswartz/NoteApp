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
}
