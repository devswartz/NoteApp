import XCTest

/// "Request access" to a notebook (`AccessRequestRules`, compiled into this bundle on its own).
final class AccessRequestRulesTests: XCTestCase {
    func testAskingStartsOnEditAndEitherSendsNoRole() {
        XCTAssertEqual(AccessRequestRules.askRoles, ["View", "Edit", "Either"])
        XCTAssertEqual(AccessRequestRules.askRole(AccessRequestRules.askDefault), "edit")
        XCTAssertEqual(AccessRequestRules.askRole(0), "view")
        XCTAssertNil(AccessRequestRules.askRole(2))
    }

    func testDecidingStartsOnTheRoleAskedForElseView() {
        XCTAssertEqual(AccessRequestRules.decideRoles, ["View", "Edit", "Manage"])
        XCTAssertEqual(AccessRequestRules.decideIndex("edit"), 1)
        XCTAssertEqual(AccessRequestRules.decideIndex(nil), 0)
        for i in 0..<3 { XCTAssertEqual(AccessRequestRules.decideIndex(AccessRequestRules.decideRole(i)), i) }
    }

    func testAPendingRequestIsDecidedByAManagerAndWithdrawnByWhoAsked() {
        XCTAssertEqual(AccessRequestRules.actions(pending: true, canDecide: true, mine: false), .decide)
        XCTAssertEqual(AccessRequestRules.actions(pending: true, canDecide: false, mine: true), .withdraw)
        XCTAssertEqual(AccessRequestRules.actions(pending: true, canDecide: false, mine: false), AccessRequestRules.Actions.none)
        XCTAssertEqual(AccessRequestRules.actions(pending: false, canDecide: true, mine: true), AccessRequestRules.Actions.none)
    }

    func testTheMessageIsTrimmedAndCappedAtFiveHundred() {
        XCTAssertEqual(AccessRequestRules.message("  For the launch \n"), "For the launch")
        XCTAssertEqual(AccessRequestRules.message(String(repeating: "a", count: 600)).count, 500)
    }
}
