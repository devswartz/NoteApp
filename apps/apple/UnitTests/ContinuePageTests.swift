import XCTest

/// The phone notebook screen's "Continue" row (`ContinuePage`, compiled into this bundle on its own).
final class ContinuePageTests: XCTestCase {
    private let pages = ["p1": "s1", "p2": "s2"]
    private let sections = ["s1": "nb1", "s2": "nb2"]

    private func continued(_ last: String?) -> String? {
        ContinuePage.pageId(last: last, notebook: "nb1", pageSection: { pages[$0] }, sectionNotebook: { sections[$0] })
    }

    func testTheLastPageOfThisNotebookIsOffered() {
        XCTAssertEqual(continued("p1"), "p1")
    }

    func testNothingWithoutALastPageOrWhenItWasDeletedOrMoved() {
        XCTAssertNil(continued(nil))
        XCTAssertNil(continued("deleted"))
        XCTAssertNil(continued("p2"))
    }
}
