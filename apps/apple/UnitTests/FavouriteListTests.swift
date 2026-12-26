import XCTest

final class FavouriteListTests: XCTestCase {
    func testOneListPerAccount() {
        let stored = ["u1": ["a", "b"], "u2": ["z"]]
        XCTAssertEqual(FavouriteList.ids(stored, user: "u1"), ["a", "b"])
        XCTAssertEqual(FavouriteList.ids(stored, user: "u2"), ["z"])
        XCTAssertEqual(FavouriteList.ids(stored, user: "u3"), [])
    }

    func testOlderPerWorkspaceListsBecomeTheOneList() {
        let stored = ["u1|w2": ["c", "a"], "u1|w1": ["a", "b"], "u2|w1": ["z"], "u10|w1": ["no"]]
        XCTAssertEqual(FavouriteList.ids(stored, user: "u1"), ["a", "b", "c"])
        XCTAssertEqual(FavouriteList.ids(["u1": ["x"], "u1|w1": ["a", "x"]], user: "u1"), ["x", "a"])
    }

    func testAChangeDropsTheOlderLists() {
        let stored = ["u1|w2": ["c"], "u1|w1": ["a"], "u2|w1": ["z"]]
        let next = FavouriteList.setting(stored, user: "u1", to: ["a", "c", "d"])
        XCTAssertEqual(next, ["u1": ["a", "c", "d"], "u2|w1": ["z"]])
        XCTAssertEqual(FavouriteList.ids(next, user: "u1"), ["a", "c", "d"])
    }
}
