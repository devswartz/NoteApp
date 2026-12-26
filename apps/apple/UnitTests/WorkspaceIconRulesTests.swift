import XCTest

/// The workspace icon tile and the Move up / Move down rules (`WorkspaceIconRules`, compiled into this bundle on its own).
final class WorkspaceIconRulesTests: XCTestCase {
    func testEveryPresetHasItsLucideGlyphAndAnUnknownOneIsTheFolder() {
        let glyphs = ["folder", "home", "briefcase", "church", "school", "team", "heart", "star"].map { WorkspaceIconRules.glyph(preset: $0) }
        XCTAssertEqual(glyphs, ["folder", "house", "briefcase", "church", "school", "users", "heart", "star"])
        XCTAssertEqual(WorkspaceIconRules.glyph(preset: "rocket"), "folder")
        XCTAssertEqual(WorkspaceIconRules.glyph(preset: ""), "folder")
    }

    func testTheTileFollowsTheWebsProportions() {
        XCTAssertEqual(WorkspaceIconRules.radius(30), 8.4, accuracy: 0.001)
        XCTAssertEqual(WorkspaceIconRules.glyphSize(30, emoji: false), 19)
        XCTAssertEqual(WorkspaceIconRules.glyphSize(30, emoji: true), 20)
        XCTAssertEqual(WorkspaceIconRules.fillShare(emoji: false), 0.16)
        XCTAssertEqual(WorkspaceIconRules.fillShare(emoji: true), 0.18)
        XCTAssertEqual(WorkspaceIconRules.borderShare, 0.30)
    }

    func testMoveUpAndDownShowOnlyWhereTheyCanMove() {
        // One workspace: neither.
        XCTAssertFalse(WorkspaceIconRules.canMoveUp(index: 0, count: 1))
        XCTAssertFalse(WorkspaceIconRules.canMoveDown(index: 0, count: 1))
        // Three: no "Move up" on the first, no "Move down" on the last.
        XCTAssertFalse(WorkspaceIconRules.canMoveUp(index: 0, count: 3))
        XCTAssertTrue(WorkspaceIconRules.canMoveDown(index: 0, count: 3))
        XCTAssertTrue(WorkspaceIconRules.canMoveUp(index: 1, count: 3))
        XCTAssertTrue(WorkspaceIconRules.canMoveDown(index: 1, count: 3))
        XCTAssertTrue(WorkspaceIconRules.canMoveUp(index: 2, count: 3))
        XCTAssertFalse(WorkspaceIconRules.canMoveDown(index: 2, count: 3))
        // A row that is not in the list.
        XCTAssertFalse(WorkspaceIconRules.canMoveUp(index: -1, count: 3))
        XCTAssertFalse(WorkspaceIconRules.canMoveDown(index: -1, count: 3))
    }
}
