import XCTest

/// Which rows take a drag in the sidebar tree (`DropAccept`, compiled into this bundle on its own): a refused drop gets no mark.
final class DropAcceptTests: XCTestCase {
    func testAPageGoesBesideAnotherPageAndIntoAnotherSection() {
        XCTAssertEqual(DropAccept.verdict(drag: .page, over: .page, inside: false, same: false, canEditTree: true), .here)
        XCTAssertEqual(DropAccept.verdict(drag: .page, over: .section, inside: true, same: false, canEditTree: true), .here)
    }

    func testAPageIsRefusedOnItselfOnItsOwnSectionAndOnANotebook() {
        XCTAssertEqual(DropAccept.verdict(drag: .page, over: .page, inside: false, same: true, canEditTree: true), .refused)
        XCTAssertEqual(DropAccept.verdict(drag: .page, over: .section, inside: true, same: false, canEditTree: true, alreadyThere: true), .refused)
        XCTAssertEqual(DropAccept.verdict(drag: .page, over: .notebook, inside: true, same: false, canEditTree: true), .refused)
    }

    func testASectionThatCannotNestGoesBesideTheRowOrIsRefused() {
        XCTAssertEqual(DropAccept.verdict(drag: .section, over: .section, inside: true, same: false, canEditTree: true), .here)
        XCTAssertEqual(DropAccept.verdict(drag: .section, over: .section, inside: true, same: false, canEditTree: true, nestsInside: false), .beside)
        XCTAssertEqual(DropAccept.verdict(drag: .section, over: .section, inside: true, same: false, canEditTree: true, nestsInside: false, nestsBeside: false), .refused)
        XCTAssertEqual(DropAccept.verdict(drag: .section, over: .section, inside: false, same: false, canEditTree: true, nestsBeside: false), .refused)
        XCTAssertEqual(DropAccept.verdict(drag: .section, over: .section, inside: false, same: false, canEditTree: true, nestsInside: false), .here)
    }

    func testASectionIsRefusedOnItselfAndOnAPageAndTakenByANotebook() {
        XCTAssertEqual(DropAccept.verdict(drag: .section, over: .section, inside: true, same: true, canEditTree: true), .refused)
        XCTAssertEqual(DropAccept.verdict(drag: .section, over: .page, inside: false, same: false, canEditTree: true), .refused)
        XCTAssertEqual(DropAccept.verdict(drag: .section, over: .notebook, inside: true, same: false, canEditTree: true), .here)
    }

    func testAViewerMovesNothingButStillPinsFavourites() {
        XCTAssertEqual(DropAccept.verdict(drag: .page, over: .page, inside: false, same: false, canEditTree: false), .refused)
        XCTAssertEqual(DropAccept.verdict(drag: .section, over: .notebook, inside: true, same: false, canEditTree: false), .refused)
        XCTAssertEqual(DropAccept.verdict(drag: .page, over: .favourite, inside: true, same: false, canEditTree: false), .here)
        XCTAssertEqual(DropAccept.verdict(drag: .section, over: .favourite, inside: true, same: false, canEditTree: true), .refused)
    }
}
