import XCTest

/// Who a task names (`TaskPeopleRules`, compiled into this bundle on its own): named, someone else, unassigned.
final class TaskPeopleRulesTests: XCTestCase {
    private let me = ShownPerson(id: "u1", name: "Ann Lee", color: "#123456")
    private let mate = ShownPerson(id: "u2", name: "Samuel Jones", color: "#654321")
    private let guest = ShownPerson(id: "u7", name: "Guest Gil", color: "#0ea5e9")

    func testATeammateIsNamedLikeTheSignedInUser() {
        XCTAssertEqual(TaskPeopleRules.state("u2", members: [me, mate], page: [], me: me), .named(mate))
        XCTAssertEqual(TaskPeopleRules.state("u1", members: [me, mate], page: [], me: me), .named(me))
    }

    func testSomeoneThePageIsSharedWithIsNamedByThePage() {
        XCTAssertEqual(TaskPeopleRules.state("u7", members: [me], page: [guest], me: me), .named(guest))
    }

    func testSomeoneNobodyNamesIsSomeoneElse() {
        XCTAssertEqual(TaskPeopleRules.state("u9", members: [me, mate], page: [guest], me: me), .someoneElse)
        XCTAssertNil(TaskPeopleRules.state("u9", members: [], page: [], me: nil).person)
    }

    func testNoAssigneeIsUnassigned() {
        XCTAssertEqual(TaskPeopleRules.state(nil, members: [me], page: [], me: me), .unassigned)
        XCTAssertEqual(TaskPeopleRules.state("", members: [me], page: [], me: me), .unassigned)
    }

    func testWithNoListsOnlyTheSignedInUserHasAName() {
        XCTAssertEqual(TaskPeopleRules.state("u1", members: [], page: [], me: me), .named(me))
    }
}
