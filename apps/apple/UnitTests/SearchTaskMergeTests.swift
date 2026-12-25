import XCTest

/// The palette's task hits (`SearchTaskMerge`, compiled into this bundle on its own), as the web merges them.
final class SearchTaskMergeTests: XCTestCase {
    private struct T: Equatable {
        let id: String
        var done = false
        var from = "device"
    }

    private func merge(_ local: [T], _ remote: [T], limit: Int = 8) -> [T] {
        SearchTaskMerge.merge(local: local, remote: remote, id: { $0.id }, done: { $0.done }, limit: limit)
    }

    func testAServerHitTheDeviceDoesNotHoldIsKept() {
        let out = merge([T(id: "a")], [T(id: "b", from: "server")])
        XCTAssertEqual(out.map(\.id), ["a", "b"])
        XCTAssertEqual(out[1].from, "server")
    }

    func testEachTaskOnceAndTheDevicesCopyWins() {
        let out = merge([T(id: "a", done: true)], [T(id: "a", done: false, from: "server"), T(id: "b", from: "server")])
        XCTAssertEqual(out.map(\.id), ["b", "a"])
        XCTAssertEqual(out[1].from, "device")
    }

    func testOpenTasksComeFirstInTheOrderFound() {
        let out = merge([T(id: "1", done: true), T(id: "2")], [T(id: "3", done: true), T(id: "4")])
        XCTAssertEqual(out.map(\.id), ["2", "4", "1", "3"])
    }

    func testEightAtMost() {
        let local = (0..<6).map { T(id: "l\($0)") }
        let remote = (0..<6).map { T(id: "r\($0)") }
        XCTAssertEqual(merge(local, remote).count, 8)
        XCTAssertEqual(merge(local, remote, limit: 3).map(\.id), ["l0", "l1", "l2"])
    }

    func testNothingFound() {
        XCTAssertTrue(merge([], []).isEmpty)
    }
}
