import CoreGraphics
import CoreText
import XCTest
#if canImport(UIKit)
import UIKit
private typealias PlatformFont = UIFont
#else
import AppKit
private typealias PlatformFont = NSFont
#endif

/// Typing in a task at the top of a long box keeps the page at the top (`CaretFollow`, compiled into this bundle on its own).
final class CaretFollowTests: XCTestCase {
    /// A box 3000 pt tall; its first line is a task whose title is focused, the box's text selection is at its end.
    private let caretAtEnd = CGRect(x: 60, y: 2960, width: 2, height: 20)
    private let titleOnLine1 = CGRect(x: 86, y: 32, width: 240, height: 24)

    func testTypingInATopTaskTitleKeepsTheScrollAtTheTop() {
        var y: CGFloat = 0
        for _ in 0..<10 { // ten keystrokes, each one draws the box again and follows
            let r = CaretFollow.target(caret: caretAtEnd, focusedTitle: titleOnLine1).insetBy(dx: -20, dy: -40)
            y = CaretFollow.offset(y, height: 800, showing: r)
        }
        XCTAssertLessThan(y, 40, "typing in the first line's task title scrolled the page to \(y)")
    }

    func testFollowingTheBoxSelectionWouldScrollToTheBottom() {
        // What the Mac did before the fix: the box's caret at the end was followed.
        let r = CaretFollow.target(caret: caretAtEnd, focusedTitle: nil).insetBy(dx: -20, dy: -40)
        XCTAssertGreaterThan(CaretFollow.offset(0, height: 800, showing: r), 2000)
    }

    func testTextCaretIsFollowedWithoutATitle() {
        let caret = CGRect(x: 60, y: 1200, width: 2, height: 20)
        XCTAssertEqual(CaretFollow.target(caret: caret, focusedTitle: nil), caret)
        XCTAssertEqual(CaretFollow.offset(1000, height: 800, showing: caret), 1000, "a caret in view does not scroll")
        XCTAssertEqual(CaretFollow.offset(1500, height: 800, showing: caret), 1200, "a caret above the view scrolls up to it")
    }

    /// Ticking a task or checklist item draws the box again with the caret where it was: the page doesn't follow it.
    func testARedrawWithTheCaretUnmovedKeepsTheScroll() {
        let before = CaretFollow.Mark(box: "b1", anchor: 40, head: 40, title: nil)
        XCTAssertFalse(CaretFollow.follows(last: before, now: CaretFollow.Mark(box: "b1", anchor: 40, head: 40, title: nil)))
        XCTAssertTrue(CaretFollow.follows(last: before, now: CaretFollow.Mark(box: "b1", anchor: 41, head: 41, title: nil)), "typing follows")
        XCTAssertTrue(CaretFollow.follows(last: before, now: CaretFollow.Mark(box: "b1", anchor: 40, head: 40, title: "t1")), "a title taking the keyboard follows")
        XCTAssertTrue(CaretFollow.follows(last: before, now: CaretFollow.Mark(box: "b2", anchor: 40, head: 40, title: nil)), "another box follows")
        XCTAssertTrue(CaretFollow.follows(last: nil, now: before), "the first caret of an edit follows")
    }

    /// A click in a task title puts the caret at the nearest character boundary, not select-all.
    func testTitleCaretLandsWhereClicked() {
        let font = PlatformFont.systemFont(ofSize: 16)
        let attrs: [NSAttributedString.Key: Any] = [.font: font]
        let title = "Buy milk"
        XCTAssertEqual(TitleCaret.offset(in: title, attributes: attrs, x: -5), 0)
        XCTAssertEqual(TitleCaret.offset(in: title, attributes: attrs, x: 2000), (title as NSString).length)
        let buy = NSAttributedString(string: "Buy", attributes: attrs).size().width
        XCTAssertEqual(TitleCaret.offset(in: title, attributes: attrs, x: buy + 0.5), 3)
        XCTAssertEqual(TitleCaret.offset(in: "", attributes: attrs, x: 40), 0)
    }

    /// A title too long for its row is drawn cut short with "…": a click on the "…" puts the caret at the title's end.
    func testTitleCaretOnTheEllipsisOfACutTitleGoesToTheEnd() {
        let attrs: [NSAttributedString.Key: Any] = [.font: PlatformFont.systemFont(ofSize: 16)]
        let title = "Review the launch checklist"
        let length = (title as NSString).length
        let full = NSAttributedString(string: title, attributes: attrs).size().width
        let shown = full - 12
        XCTAssertEqual(TitleCaret.offset(in: title, attributes: attrs, x: shown - 3, shown: shown), length, "on the ellipsis")
        XCTAssertLessThan(TitleCaret.offset(in: title, attributes: attrs, x: shown - 3), length, "no shown width: the letter under the click")
        let review = NSAttributedString(string: "Review", attributes: attrs).size().width
        XCTAssertEqual(TitleCaret.offset(in: title, attributes: attrs, x: review + 0.5, shown: shown), 6, "left of the ellipsis: where clicked")
        XCTAssertEqual(TitleCaret.offset(in: title, attributes: attrs, x: review + 0.5, shown: full + 40), 6, "a title that fits: where clicked")
    }
}
