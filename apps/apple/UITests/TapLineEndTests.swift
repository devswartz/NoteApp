import XCTest

/// A tap right of a line's end puts the caret at the end of THAT line (first, middle and last line), never at the start of
/// the next one. Checked by typing a letter after each tap and reading where it landed (the box's accessibility value).
/// Corpus mode (the empty corpus page, edited on the device only): no network. CI: scripts/scroll-test.sh ([uitests]).
final class TapLineEndTests: XCTestCase {
    func testTapRightOfLineEndStaysOnThatLine() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-previewSignedIn", "YES", "-lookState", "templates", "-theme", "light", "-traceTaps", "YES"]
        app.launch()

        let box = app.descendants(matching: .any).matching(identifier: "box:default").firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 40), "the empty page has no box to type in")
        box.tap()
        Thread.sleep(forTimeInterval: 1.0)
        for label in ["Continue", "OK"] {
            let b = app.buttons[label]
            if b.exists, b.isHittable { b.tap() }
        }
        app.typeText("Hi\nSix\nTen")
        Thread.sleep(forTimeInterval: 1.0)
        XCTAssertTrue(value(box).contains("Ten"), "typing did not reach the box (value: \(value(box)))")

        // Three equal lines fill the box between equal paddings: their middles are at about 1/6, 1/2 and 5/6 of its height.
        tapRight(of: box, at: 0.5)
        app.typeText("Z")
        report("middle", box)
        XCTAssertTrue(value(box).contains("SixZ"), "a tap right of the middle line did not end on it (\(trace(box)) value: \(flat(box)))")

        tapRight(of: box, at: 1.0 / 6)
        app.typeText("Y")
        report("first", box)
        XCTAssertTrue(value(box).contains("HiY"), "a tap right of the first line did not end on it (\(trace(box)) value: \(flat(box)))")

        tapRight(of: box, at: 5.0 / 6)
        app.typeText("Q")
        report("last", box)
        XCTAssertTrue(value(box).contains("TenQ"), "a tap right of the last line did not end on it (\(trace(box)) value: \(flat(box)))")
    }

    private func value(_ box: XCUIElement) -> String { box.value as? String ?? "" }
    private func flat(_ box: XCUIElement) -> String { value(box).replacingOccurrences(of: "\n", with: "⏎") }
    /// What the tap asked the text view and what it answered (`-traceTaps`: the box's label), on one line.
    private func trace(_ box: XCUIElement) -> String { box.label.replacingOccurrences(of: "\n", with: " ") }
    private func report(_ line: String, _ box: XCUIElement) { print("TRACE \(line): \(trace(box)) => \(flat(box))") }

    /// A tap near the box's right edge (inside its padding-free text area), `fy` of the way down.
    private func tapRight(of box: XCUIElement, at fy: CGFloat) {
        let f = box.frame
        box.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: f.width - 24, dy: f.height * fy)).tap()
        Thread.sleep(forTimeInterval: 0.8)
    }
}
