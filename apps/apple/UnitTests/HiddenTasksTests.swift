import XCTest

/// "Show completed tasks" off: a completed task with an open one under it stays (`HiddenTasks.openTask`).
final class HiddenTasksTests: XCTestCase {
    private struct Block {
        var task: String?
        var content: [Block] = []
    }

    /// Ids starting with "o" are open tasks.
    private func open(_ blocks: [Block]) -> Bool {
        HiddenTasks.openTask(under: blocks, children: { $0.content }, taskId: { $0.task }, isOpen: { $0.hasPrefix("o") })
    }

    func testNotesAndCompletedOrUnknownTasksDontKeepIt() {
        XCTAssertFalse(open([]))
        XCTAssertFalse(open([Block(), Block(task: "done"), Block(task: "missing", content: [Block()])]))
    }

    func testAnOpenTaskAtAnyDepthKeepsIt() {
        XCTAssertTrue(open([Block(), Block(task: "open")]))
        XCTAssertTrue(open([Block(task: "done", content: [Block(task: "open")])]))
        XCTAssertTrue(open([Block(content: [Block(content: [Block(task: "open")])])]))
    }
}
