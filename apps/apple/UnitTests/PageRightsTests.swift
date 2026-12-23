import XCTest

/// Who may edit a page, as the server decides it (`pageAccessUnlocked`).
final class PageRightsTests: XCTestCase {
    func testTheNotebookDecidesForAPageInTheTree() {
        XCTAssertTrue(PageRights.canEdit(inTree: true, notebookEditable: true, shareCanEdit: nil))
        XCTAssertFalse(PageRights.canEdit(inTree: true, notebookEditable: false, shareCanEdit: nil))
        // A share neither lifts a View only notebook nor lowers one that can be edited.
        XCTAssertFalse(PageRights.canEdit(inTree: true, notebookEditable: false, shareCanEdit: true))
        XCTAssertTrue(PageRights.canEdit(inTree: true, notebookEditable: true, shareCanEdit: false))
    }

    func testTheShareDecidesForAPageOutsideTheTree() {
        XCTAssertTrue(PageRights.canEdit(inTree: false, notebookEditable: false, shareCanEdit: true))
        // The open workspace's role doesn't count for someone else's page.
        XCTAssertFalse(PageRights.canEdit(inTree: false, notebookEditable: true, shareCanEdit: false))
    }

    func testAPageThatIsNeitherCannotBeEdited() {
        XCTAssertFalse(PageRights.canEdit(inTree: false, notebookEditable: true, shareCanEdit: nil))
    }
}
