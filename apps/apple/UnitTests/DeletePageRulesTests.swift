import XCTest

/// The words of deleting a page with open tasks (`DeletePageRules`, compiled into this bundle on its own).
final class DeletePageRulesTests: XCTestCase {
    /// The catalog's English (apps/i18n/en.json, deletePage.*).
    private let words = DeletePageRules.Words(
        openTaskOne: "1 open task", openTasks: { "\($0) open tasks" }, taskOne: "1 task", tasks: { "\($0) tasks" },
        moved: "Moved to Trash.", movedWith: { "Moved to Trash \($0)." }, withTasks: { "with its \($0)" },
        kept: { "\($0) kept in your task list" })

    func testTheCountIsSingularForOne() {
        XCTAssertEqual(DeletePageRules.count(1, one: words.openTaskOne, many: words.openTasks), "1 open task")
        XCTAssertEqual(DeletePageRules.count(2, one: words.openTaskOne, many: words.openTasks), "2 open tasks")
    }

    func testTheToastSaysWhatWentAndWhatStayedAsTheWebDoes() {
        XCTAssertEqual(DeletePageRules.toast(tasks: 0, kept: 0, words), "Moved to Trash.")
        XCTAssertEqual(DeletePageRules.toast(tasks: 3, kept: 0, words), "Moved to Trash with its 3 tasks.")
        XCTAssertEqual(DeletePageRules.toast(tasks: 0, kept: 2, words), "Moved to Trash 2 open tasks kept in your task list.")
        XCTAssertEqual(DeletePageRules.toast(tasks: 1, kept: 1, words), "Moved to Trash with its 1 task; 1 open task kept in your task list.")
    }
}
