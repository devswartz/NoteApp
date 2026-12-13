import UIKit
import XCTest

/// Swipe left on a page row: a red Delete button shows at the row's end, and a tap on it deletes the page (the same
/// `Shell.delete` as the page menu). iPhone: the Notes drill-down's page list; iPad: the sidebar's tree. Corpus mode (no
/// server): the shell answers "Deleting pages isn’t in the native preview yet.", which proves the tap reached the delete.
/// CI: scripts/scroll-test.sh ([looks] or [uitests]).
final class SwipeDeleteTests: XCTestCase {
    func testSwipeLeftOnAPageRowShowsDelete() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let pad = UIDevice.current.userInterfaceIdiom == .pad
        // iPhone: a section's page list (the Notes drill-down). iPad: a page open, so the sidebar shows its section's pages.
        app.launchArguments = ["-previewSignedIn", "YES", "-theme", "light", "-lookState", pad ? "page-canvas-boxes" : "section-pages"]
        app.launch()

        let id = pad ? "sidebar-page:corpus:sandbox" : "page-row:corpus:sandbox"
        let row = app.descendants(matching: .any).matching(identifier: id).firstMatch
        // An iPad in portrait shows the sidebar folded to a rail: open it first (the rail button is labelled "Show sidebar" since b1954f06).
        if pad, !row.waitForExistence(timeout: 15) {
            let open = app.buttons.matching(NSPredicate(format: "label == 'lucide-panel-left-open' OR label == 'Show sidebar'")).firstMatch
            if open.waitForExistence(timeout: 5) { open.tap() }
        }
        XCTAssertTrue(row.waitForExistence(timeout: 30), "no page row \(id) to swipe. Screen: \(tree(app))")
        let before = row.frame

        // A short swipe left (well under half the row): the row rests open with the Delete button showing.
        let from = row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let to = from.withOffset(CGVector(dx: pad ? -80 : -110, dy: 0))
        from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.05)

        let delete = app.descendants(matching: .any).matching(identifier: "swipe-delete").firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 5),
                      "swiping left on a page row did not show a Delete button (row frame before \(before), after \(row.frame)). Screen: \(tree(app))")
        XCTAssertTrue(delete.isHittable, "the Delete button shows but can't be tapped. Screen: \(tree(app))")
        delete.tap()

        let said = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'native preview'")).firstMatch
        XCTAssertTrue(said.waitForExistence(timeout: 5), "tapping Delete did not reach the page delete. Screen: \(tree(app))")
    }

    /// The accessibility tree on one line, so it lands in the CI log's error line.
    private func tree(_ app: XCUIApplication) -> String {
        app.debugDescription.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: " | ")
    }
}
