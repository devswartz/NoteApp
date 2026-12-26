import XCTest

/// Find in page: the matches in a box's text and the next / previous match (`FindRules`, compiled into this bundle on its own).
final class FindRulesTests: XCTestCase {
    func testMatchesIgnoreCaseAndAccents() {
        XCTAssertEqual(FindRules.ranges(of: "CAFE", in: "Café and cafe"), [NSRange(location: 0, length: 4), NSRange(location: 9, length: 4)])
    }

    func testMatchesDoNotOverlap() {
        XCTAssertEqual(FindRules.ranges(of: "aa", in: "aaaa"), [NSRange(location: 0, length: 2), NSRange(location: 2, length: 2)])
        XCTAssertEqual(FindRules.ranges(of: "aa", in: "aaa"), [NSRange(location: 0, length: 2)])
    }

    func testAnEmptyOrBlankQueryFindsNothing() {
        XCTAssertTrue(FindRules.ranges(of: "", in: "some text").isEmpty)
        XCTAssertTrue(FindRules.ranges(of: " ", in: "some text").isEmpty)
        XCTAssertTrue(FindRules.ranges(of: "text", in: "").isEmpty)
    }

    func testAQueryWithASpaceInItIsFoundAsTyped() {
        XCTAssertEqual(FindRules.ranges(of: "to do", in: "A to do list, todo"), [NSRange(location: 2, length: 5)])
    }

    func testRangesAreUTF16OffsetsOfTheText() {
        // The emoji is two UTF-16 units: the match after it starts at 3.
        XCTAssertEqual(FindRules.ranges(of: "ok", in: "\u{1F600} ok"), [NSRange(location: 3, length: 2)])
    }

    func testNextAndPreviousWrapRound() {
        XCTAssertEqual(FindRules.step(0, by: 1, count: 3), 1)
        XCTAssertEqual(FindRules.step(2, by: 1, count: 3), 0)
        XCTAssertEqual(FindRules.step(0, by: -1, count: 3), 2)
        XCTAssertEqual(FindRules.step(1, by: -1, count: 3), 0)
        XCTAssertEqual(FindRules.step(0, by: 1, count: 1), 0)
    }

    func testSteppingWithNoMatchesStaysAtZero() {
        XCTAssertEqual(FindRules.step(0, by: 1, count: 0), 0)
        XCTAssertEqual(FindRules.step(4, by: -1, count: 0), 0)
    }

    func testTheCurrentMatchIsKeptWhenTheMatchesAreFoundAgain() {
        XCTAssertEqual(FindRules.kept(1, count: 5), 1)
        XCTAssertEqual(FindRules.kept(4, count: 2), 1)
        XCTAssertEqual(FindRules.kept(3, count: 0), 0)
    }
}
