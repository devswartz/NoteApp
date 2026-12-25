import CoreGraphics
import XCTest

/// Where a tree drop lands on a row (`DropZones`, compiled into this bundle on its own). Parity gap #26: the touch drag
/// uses the same zones as the Mac's drag.
final class DropZonesTests: XCTestCase {
    private let row = CGRect(x: 20, y: 300, width: 240, height: 32)

    func testAPageRowSplitsInHalves() {
        XCTAssertEqual(DropZones.pageRow.place(at: CGPoint(x: 50, y: 305), in: row), .before)
        XCTAssertEqual(DropZones.pageRow.place(at: CGPoint(x: 50, y: 315), in: row), .before)
        XCTAssertEqual(DropZones.pageRow.place(at: CGPoint(x: 50, y: 317), in: row), .after)
        XCTAssertEqual(DropZones.pageRow.place(at: CGPoint(x: 50, y: 331), in: row), .after)
    }

    func testASectionRowHasBeforeInsideAndAfter() {
        XCTAssertEqual(DropZones.sectionRow.place(at: CGPoint(x: 50, y: 303), in: row), .before)
        XCTAssertEqual(DropZones.sectionRow.place(at: CGPoint(x: 50, y: 316), in: row), .inside)
        XCTAssertEqual(DropZones.sectionRow.place(at: CGPoint(x: 50, y: 329), in: row), .after)
        // The web's bands: 0.3 and 0.7 of the row (9.6 and 22.4 of 32).
        XCTAssertEqual(DropZones.sectionRow.place(at: CGPoint(x: 50, y: 309), in: row), .before)
        XCTAssertEqual(DropZones.sectionRow.place(at: CGPoint(x: 50, y: 310), in: row), .inside)
        XCTAssertEqual(DropZones.sectionRow.place(at: CGPoint(x: 50, y: 322), in: row), .inside)
        XCTAssertEqual(DropZones.sectionRow.place(at: CGPoint(x: 50, y: 323), in: row), .after)
    }

    func testOtherTargetsTakeTheWholeRow() {
        XCTAssertEqual(DropZones.whole.place(at: CGPoint(x: 50, y: 301), in: row), .inside)
        XCTAssertEqual(DropZones.whole.place(at: CGPoint(x: 50, y: 331), in: row), .inside)
        XCTAssertEqual(DropZones.pageRow.place(at: CGPoint(x: 50, y: 301), in: .zero), .inside)
    }

    func testTheZonesFollowWhatIsDraggedOverWhat() {
        XCTAssertEqual(DropZones.touch(draggingPage: true, overPageRow: true), .pageRow)
        XCTAssertEqual(DropZones.touch(draggingPage: true, overPageRow: false), .whole)
        XCTAssertEqual(DropZones.touch(draggingPage: false, overPageRow: false), .sectionRow)
    }
}
