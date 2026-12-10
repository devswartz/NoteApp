import CoreGraphics
import XCTest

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
}
