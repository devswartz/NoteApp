import XCTest

/// Cmd+K in a box (`LinkKey`, compiled into this bundle on its own): the link editor only with a selection or in a link.
final class LinkKeyTests: XCTestCase {
    func testACaretOutsideALinkOpensThePalette() {
        XCTAssertFalse(LinkKey.editsLink(hasSelection: false, caretInLink: false))
    }

    func testSelectedTextEditsALink() {
        XCTAssertTrue(LinkKey.editsLink(hasSelection: true, caretInLink: false))
    }

    func testACaretInALinkEditsThatLink() {
        XCTAssertTrue(LinkKey.editsLink(hasSelection: false, caretInLink: true))
        XCTAssertTrue(LinkKey.editsLink(hasSelection: true, caretInLink: true))
    }
}
