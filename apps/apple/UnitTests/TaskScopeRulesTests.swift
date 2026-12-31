import XCTest

/// Tasks across workspaces (`TaskScopeRules`, compiled into this bundle on its own; docs/rewrite/tasks-workspaces-calendar.md §4).
final class TaskScopeRulesTests: XCTestCase {
    private let tags: [(id: String, name: String)] = [
        (id: "a-urgent", name: "Urgent"), (id: "a-home", name: "Home"),
        (id: "b-urgent", name: "  urgent "), (id: "b-work", name: "Work"),
        (id: "c-urgent", name: "URGENT"),
    ]

    func testATagMatchesTheTagOfItsNameInEverySelectedWorkspace() {
        // Picked in workspace A; workspaces A and B are selected (C is not).
        let pool = tags.filter { !$0.id.hasPrefix("c-") }
        let ids = TaskScopeRules.sameNamed(["a-urgent"], pool: pool, all: tags)
        XCTAssertEqual(ids, ["a-urgent", "b-urgent"])
    }

    func testAWorkspaceAddedLaterMatchesTooAndOtherNamesDoNot() {
        let ids = TaskScopeRules.sameNamed(["b-urgent"], pool: tags, all: tags)
        XCTAssertEqual(ids, ["a-urgent", "b-urgent", "c-urgent"])
        XCTAssertFalse(ids.contains("a-home"))
        XCTAssertEqual(TaskScopeRules.sameNamed([], pool: tags, all: tags), [])
    }

    func testPickersListEachNameOnceTheFirstSpellingKept() {
        let names = tags.map(\.name)
        XCTAssertEqual(TaskScopeRules.firstOfEachName(names).map { names[$0] }, ["Urgent", "Home", "Work"])
    }

    func testSharedViewsAreListedOnlyWhileTheirWorkspaceIsSelected() {
        XCTAssertTrue(TaskScopeRules.listed(sharedWorkspaceId: nil, selected: ["b"]))
        XCTAssertTrue(TaskScopeRules.listed(sharedWorkspaceId: "a", selected: []))
        XCTAssertTrue(TaskScopeRules.listed(sharedWorkspaceId: "a", selected: ["a", "b"]))
        XCTAssertFalse(TaskScopeRules.listed(sharedWorkspaceId: "a", selected: ["b"]))
    }

    func testQuickAddNeverOffersAViewerWorkspace() {
        let ws = [(id: "a", role: "owner"), (id: "b", role: "viewer"), (id: "c", role: "member")]
        XCTAssertEqual(TaskScopeRules.quickAddOffered(ws, selected: []), ["a", "c"])
        XCTAssertEqual(TaskScopeRules.quickAddOffered(ws, selected: ["b", "c"]), ["c"])
        // Only viewer workspaces selected: every workspace the person may add to.
        XCTAssertEqual(TaskScopeRules.quickAddOffered(ws, selected: ["b"]), ["a", "c"])
    }

    func testQuickAddStartsInTheOnlyOneElseLastUsedElseDefault() {
        XCTAssertEqual(TaskScopeRules.quickAddStart(["c"], last: "a", defaultId: "a"), "c")
        XCTAssertEqual(TaskScopeRules.quickAddStart(["a", "c"], last: "c", defaultId: "a"), "c")
        XCTAssertEqual(TaskScopeRules.quickAddStart(["a", "c"], last: "gone", defaultId: "c"), "c")
        XCTAssertEqual(TaskScopeRules.quickAddStart(["a", "c"], last: nil, defaultId: nil), "a")
        XCTAssertNil(TaskScopeRules.quickAddStart([], last: "a", defaultId: "a"))
    }

    func testAViewWhoseWorkspacesAreGoneKeepsTheChipsAndAsks() {
        XCTAssertNil(TaskScopeRules.scope(sharedWorkspaceId: nil, allWorkspaces: false, workspaceIds: [], scopeGone: true))
        XCTAssertEqual(TaskScopeRules.scope(sharedWorkspaceId: nil, allWorkspaces: true, workspaceIds: [], scopeGone: false), [])
        XCTAssertEqual(TaskScopeRules.scope(sharedWorkspaceId: nil, allWorkspaces: false, workspaceIds: ["a", "b"], scopeGone: false), ["a", "b"])
        // A shared view opens on its workspace alone.
        XCTAssertEqual(TaskScopeRules.scope(sharedWorkspaceId: "a", allWorkspaces: false, workspaceIds: ["a"], scopeGone: false), ["a"])
    }

    // The bulk bar's "Move to workspace" (parity gap 34).
    func testMoveToWorkspaceListsTheWorkspacesTasksMayBeChangedInWhenThereIsMoreThanOne() {
        let a = (id: "a", name: "Acme", role: "owner"), b = (id: "b", name: "Beta", role: "member"), c = (id: "c", name: "Club", role: "viewer")
        XCTAssertEqual(TaskScopeRules.moveWorkspaces([a, b, c]).map(\.id), ["a", "b"])
        XCTAssertEqual(TaskScopeRules.moveWorkspaces([a, c]).map(\.id), [])
    }

    func testAWorkspaceMoveTakesTopLevelPicksThatAreNotThereYet() {
        let picked: [(id: String, workspace: String, parent: String?)] = [
            (id: "a", workspace: "w1", parent: nil), (id: "sub", workspace: "w1", parent: "a"),
            (id: "b", workspace: "w2", parent: nil), (id: "c", workspace: "w1", parent: "elsewhere"),
        ]
        XCTAssertEqual(TaskScopeRules.toWorkspace(picked, "w2"), ["a", "c"])
        XCTAssertEqual(TaskScopeRules.movedSaid(1, to: "Beta"), "Moved 1 task to Beta")
        XCTAssertEqual(TaskScopeRules.movedSaid(4, to: "Beta"), "Moved 4 tasks to Beta")
    }

    func testBulkSkipsAreCountedByReason() {
        let n = TaskScopeRules.skipCounts(["viewOnly", "viewOnly", "noSuchTeam", "notFound", "noSuchTag", "viewOnly"])
        XCTAssertEqual(n.viewOnly, 3)
        XCTAssertEqual(n.team, 1)
        XCTAssertEqual(n.tag, 1)
        XCTAssertEqual(n.other, 1)
    }

    // MARK: Reset (web #705)

    private func canReset(saved: Set<String>?, chips: Set<String>, scopeGone: Bool = false, open: Bool = true,
                          setup: Bool = false, presentation: Bool = false) -> Bool {
        TaskScopeRules.canReset(savedViewOpen: open, setupChanged: setup, presentationChanged: presentation,
                                scopeChanged: TaskScopeRules.scopeChanged(saved: saved, chips: chips, scopeGone: scopeGone))
    }

    func testResetIsOfferedWhenOnlyASavedViewsWorkspacesChanged() {
        XCTAssertTrue(canReset(saved: ["a"], chips: ["a", "b"]))
        XCTAssertTrue(canReset(saved: ["a", "b"], chips: ["a"]))
        XCTAssertTrue(canReset(saved: [], chips: ["a"]))
        XCTAssertTrue(canReset(saved: ["a"], chips: []))
        XCTAssertTrue(canReset(saved: nil, chips: [], scopeGone: true))
    }

    func testResetIsOfferedForASavedViewsFiltersOrLayout() {
        XCTAssertTrue(canReset(saved: ["a"], chips: ["a"], setup: true))
        XCTAssertTrue(canReset(saved: ["a"], chips: ["a"], presentation: true))
        XCTAssertFalse(canReset(saved: ["a"], chips: ["a"]))
        XCTAssertFalse(canReset(saved: nil, chips: ["a"]))
    }

    func testABuiltInViewsTicksAndLayoutDoNotOfferReset() {
        XCTAssertFalse(canReset(saved: nil, chips: ["a"], open: false))
        XCTAssertFalse(canReset(saved: ["a"], chips: ["b"], open: false))
        XCTAssertFalse(canReset(saved: nil, chips: [], open: false, presentation: true))
        XCTAssertTrue(canReset(saved: nil, chips: ["a"], open: false, setup: true))
    }
}
