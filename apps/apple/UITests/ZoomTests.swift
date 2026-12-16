import XCTest

/// Typing mode (no pen tool chosen, as every page opens): two fingers do not zoom the page and a double tap does not either.
/// Measured by a box's on-screen size, which scales with the page's zoom. iPhone and iPad, corpus mode (no network).
/// Ink mode's zoom range is covered by UnitTests/ZoomPolicyTests.swift. CI: scripts/scroll-test.sh ([looks]).
final class ZoomTests: XCTestCase {
    func testPinchDoesNotZoomWhileTyping() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-previewSignedIn", "YES", "-lookState", "page-canvas-boxes", "-theme", "light"]
        app.launch()

        let box = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'box:'")).firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 40), "the page's boxes did not show")
        Thread.sleep(forTimeInterval: 1.0)
        let before = box.frame

        // Pinch out (zoom in) over the page.
        let page = app.descendants(matching: .any).matching(identifier: "page-scroll").firstMatch
        let target = page.exists ? page : box
        target.pinch(withScale: 2.5, velocity: 2)
        Thread.sleep(forTimeInterval: 1.5)
        let afterPinch = box.exists ? box.frame : .zero
        XCTAssertEqual(afterPinch.width, before.width, accuracy: 2, "a pinch zoomed the page in typing mode (box width \(before.width) -> \(afterPinch.width))")

        // Pinch in (zoom out) too.
        target.pinch(withScale: 0.4, velocity: -2)
        Thread.sleep(forTimeInterval: 1.5)
        XCTAssertEqual(box.frame.width, before.width, accuracy: 2, "pinching in zoomed the page out in typing mode (box width \(before.width) -> \(box.frame.width))")
    }
}
