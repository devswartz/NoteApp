import XCTest

/// Saved views and this device's memory of a view, as older versions stored them (`ViewQuery`).
final class ViewQueryTests: XCTestCase {
    func testAViewWithoutAGroupOpensAsItsBaseDoes() {
        XCTAssertEqual(ViewQuery(json: #"{"base":"today"}"#).group, .due)
        XCTAssertEqual(ViewQuery(json: #"{"base":"my"}"#).group, .place)
        XCTAssertEqual(ViewQuery(json: #"{"base":"team"}"#).group, .assignee)
        XCTAssertEqual(ViewQuery(json: "{}").group, TaskGrouping.none)
        XCTAssertEqual(ViewQuery(json: "not json"), ViewQuery())
    }

    func testAnUnknownGroupOrSortFallsBack() {
        let q = ViewQuery(json: #"{"base":"today","group":"colour","sort":"sideways"}"#)
        XCTAssertEqual(q.group, TaskGrouping.none)
        XCTAssertEqual(q.sort, .due)
    }

    func testTheOldCompletedViewListsCompletedTasks() {
        XCTAssertEqual(ViewQuery(json: #"{"view":"completed","filters":{}}"#).status, .done)
        XCTAssertEqual(ViewQuery(json: #"{"view":"completed","filters":{"status":"open"}}"#).status, .open)
    }

    func testStatusAllIsTheCompletedToggle() {
        let q = ViewQuery(json: #"{"base":"all","filters":{"status":"any"}}"#)
        XCTAssertEqual(q.status, .open)
        XCTAssertTrue(q.showCompleted)
    }

    func testOneStringIsOneValueAndABadListEntryIsSkipped() {
        let q = ViewQuery(json: #"{"filters":{"assignee":"me","priority":"any","tagsAny":["t1",7,"t2"],"teamId":{"values":["a",null],"not":true}}}"#)
        XCTAssertEqual(q.assignee, ["me"])
        XCTAssertEqual(q.priority, [])
        XCTAssertEqual(q.tags, ["t1", "t2"])
        XCTAssertEqual(q.teams, ["a"])
        XCTAssertEqual(q.negated, [.team])
    }

    func testWhatThisVersionStoresReadsBackTheSame() {
        var q = ViewQuery.defaults(.team)
        q.teams = ["a", "none"]
        q.negated = [.team]
        q.priority = [1, 3]
        q.sort = .manual
        q.order = ["b", "a"]
        q.showCompleted = true
        XCTAssertEqual(ViewQuery(json: q.json), q)
        q.workspaces = ["w"]
        q.presentation = .calendar
        q.calMonth = false
        XCTAssertEqual(ViewQuery(json: q.deviceJson), q)
    }
}
