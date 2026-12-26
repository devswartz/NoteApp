import XCTest

/// Tab on the task list: under the nearest task above that is on screen and stays there (`TaskTabRule`).
final class TaskTabRuleTests: XCTestCase {
    /// "s" is a subtask of "hidden", a finished task the list doesn't show; it has a row of its own.
    private func parent(_ id: String) -> String? { id == "s" ? "hidden" : nil }

    private func above(_ rows: [String], _ picked: Set<String>, leaving: Set<String> = []) -> String? {
        TaskTabRule.parentAbove(rows: rows, picked: picked, parentOf: parent, leaving: { leaving.contains($0) })
    }

    func testNeverUnderTheHiddenParentOfTheSubtaskRowAbove() {
        // The bug: "b" went under "s"'s parent, a finished task that isn't listed, instead of under "a".
        XCTAssertEqual(above(["a", "s", "b"], ["b"]), "a")
        XCTAssertNil(above(["s", "b"], ["b"]))
    }

    func testNeverUnderATaskThatIsLeavingTheList() {
        XCTAssertEqual(above(["a", "gone", "b"], ["b"], leaving: ["gone"]), "a")
        XCTAssertNil(above(["gone", "b"], ["b"], leaving: ["gone"]))
    }

    func testPickedRowsGoUnderTheTaskAboveTheFirstOfThem() {
        XCTAssertEqual(above(["a", "b", "c"], ["b", "c"]), "a")
        XCTAssertEqual(above(["a", "b", "c"], ["c"]), "b")
        XCTAssertNil(above(["a", "b"], ["a", "b"]))
        XCTAssertNil(above(["a", "b"], ["nowhere"]))
        XCTAssertNil(above([], ["a"]))
    }

    func testTheNewParentUnfolds() {
        XCTAssertEqual(TaskTabRule.unfolded([], parent: "a", all: false), ["a"])
        XCTAssertEqual(TaskTabRule.unfolded(["a"], parent: "a", all: false), ["a"])
        // "Show subtasks" on: a parent folded by hand opens again.
        XCTAssertEqual(TaskTabRule.unfolded(["a", "b"], parent: "a", all: true), ["b"])
        XCTAssertEqual(TaskTabRule.unfolded([], parent: "a", all: true), [])
    }
}
