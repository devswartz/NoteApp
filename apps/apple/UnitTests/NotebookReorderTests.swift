import XCTest

/// Where a notebook dropped on another one in the notebook dropdown goes (`NotebookReorder`, compiled into this bundle on its
/// own; parity gap #38).
final class NotebookReorderTests: XCTestCase {
    private let order = ["a", "b", "c"]

    func testTheTopHalfOfARowDropsBeforeItTheBottomHalfAfter() {
        XCTAssertFalse(NotebookReorder.after(10, height: 32))
        XCTAssertTrue(NotebookReorder.after(16, height: 32))
        XCTAssertTrue(NotebookReorder.after(43, height: 44))
    }

    func testTheIndexCountsTheOtherNotebooksWithoutTheDraggedOne() {
        XCTAssertEqual(NotebookReorder.index(order: order, dragged: "c", target: "a", after: false), 0)
        XCTAssertEqual(NotebookReorder.index(order: order, dragged: "c", target: "a", after: true), 1)
        XCTAssertEqual(NotebookReorder.index(order: order, dragged: "a", target: "c", after: true), 2)
        XCTAssertEqual(NotebookReorder.index(order: order, dragged: "a", target: "c", after: false), 1)
        XCTAssertEqual(NotebookReorder.index(order: order, dragged: "a", target: "b", after: true), 1)
    }

    func testADropThatChangesNothingIsNoMove() {
        XCTAssertNil(NotebookReorder.index(order: order, dragged: "b", target: "b", after: true))
        XCTAssertNil(NotebookReorder.index(order: order, dragged: "b", target: "a", after: true))
        XCTAssertNil(NotebookReorder.index(order: order, dragged: "b", target: "c", after: false))
        XCTAssertNil(NotebookReorder.index(order: order, dragged: "a", target: "b", after: false))
    }

    func testANotebookOfAnotherWorkspaceIsNotPlaced() {
        XCTAssertNil(NotebookReorder.index(order: order, dragged: "x", target: "a", after: false))
        XCTAssertNil(NotebookReorder.index(order: order, dragged: "a", target: "x", after: false))
    }
}
