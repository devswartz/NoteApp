import XCTest

/// Swipe left on a page row: a red Delete button shows at the row's end, and a tap on it deletes the page (the same
/// `Shell.delete` as the page menu). iPhone: the Notes drill-down's page list; iPad: the sidebar's tree. Corpus mode (no
/// server): the shell answers "Deleting pages isn’t in the native preview yet.", which proves the tap reached the delete.
/// CI: scripts/scroll-test.sh ([looks]).
final class SwipeDeleteTests: XCTestCase {
    func testSwipeLeftOnAPageRowShowsDelete() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-previewSignedIn", "YES", "-lookState", "section-pages", "-theme", "light"]
        app.launch()

        // iPhone: the section's page rows (identified); iPad: the sidebar row of the page "Sandbox".
        let phoneRow = app.descendants(matching: .any).matching(identifier: "page-row:corpus:sandbox").firstMatch
        let row: XCUIElement
        let distance: CGFloat
        if phoneRow.waitForExistence(timeout: 30) {
            row = phoneRow
            distance = 110
        } else {
            // The sidebar row (its swipe actions make it one element labelled with its title, not a separate static text).
            row = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Sandbox'")).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 10), "no page row to swipe (neither the iPhone list nor the iPad sidebar)")
            distance = 80
        }

        // A short swipe left (well under half the row): the row rests open with the Delete button showing.
        let from = row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let to = from.withOffset(CGVector(dx: -distance, dy: 0))
        from.press(forDuration: 0.05, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.05)

        let delete = app.descendants(matching: .any).matching(identifier: "swipe-delete").firstMatch
        XCTAssertTrue(delete.waitForExistence(timeout: 5), "swiping left on a page row did not show a Delete button")
        XCTAssertTrue(delete.isHittable, "the Delete button shows but can't be tapped")
        delete.tap()

        let said = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'native preview'")).firstMatch
        XCTAssertTrue(said.waitForExistence(timeout: 5), "tapping Delete did not reach the page delete")
    }
}
