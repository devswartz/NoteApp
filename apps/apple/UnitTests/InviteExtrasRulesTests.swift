import XCTest

/// The Teams and notebooks of an invite (`InviteExtrasRules`, compiled into this bundle on its own): the web's MembersPanel
/// rules and words.
final class InviteExtrasRulesTests: XCTestCase {
    func testThePickersShowOnlyWhenThereIsSomethingToPick() {
        XCTAssertFalse(InviteExtrasRules.offered(teams: 0, notebooks: 0))
        XCTAssertTrue(InviteExtrasRules.offered(teams: 1, notebooks: 0))
        XCTAssertTrue(InviteExtrasRules.offered(teams: 0, notebooks: 2))
    }

    func testTheButtonsCountWhatIsPicked() {
        XCTAssertEqual(InviteExtrasRules.teamsLabel(0), "Add to Teams")
        XCTAssertEqual(InviteExtrasRules.teamsLabel(2), "Teams (2)")
        XCTAssertEqual(InviteExtrasRules.notebooksLabel(0), "Give notebooks")
        XCTAssertEqual(InviteExtrasRules.notebooksLabel(1), "Notebooks (1)")
        XCTAssertEqual(InviteExtrasRules.notebooksHeading, "Notebooks you manage")
    }

    func testPickingATeamTwiceTakesItOff() {
        let picked = InviteExtrasRules.toggleTeam(InviteExtrasRules.toggleTeam([], "t2"), "t1")
        XCTAssertEqual(picked, ["t2", "t1"])
        XCTAssertEqual(InviteExtrasRules.toggleTeam(picked, "t2"), ["t1"])
    }

    func testAPickedNotebookStartsWithEditAndItsAccessCanChange() {
        var give = InviteExtrasRules.toggleNotebook([], "n1")
        XCTAssertEqual(give, [InviteExtrasRules.Give(id: "n1", role: "edit")])
        give = InviteExtrasRules.setRole(give, "n1", "manage")
        XCTAssertEqual(give, [InviteExtrasRules.Give(id: "n1", role: "manage")])
        XCTAssertEqual(InviteExtrasRules.toggleNotebook(give, "n1"), [])
        XCTAssertEqual(InviteExtrasRules.roles, ["view", "edit", "manage"])
        XCTAssertEqual(InviteExtrasRules.roles.map(InviteExtrasRules.roleLabel), ["View", "Edit", "Manage"])
    }

    func testChipsAreNamedLikeTheWeb() {
        XCTAssertEqual(InviteExtrasRules.teamChip("Design"), "Design")
        XCTAssertEqual(InviteExtrasRules.teamChip(nil), "Team")
        XCTAssertEqual(InviteExtrasRules.notebookChip("Handbook"), "Handbook")
        XCTAssertEqual(InviteExtrasRules.notebookChip(nil), "Notebook")
        XCTAssertEqual(InviteExtrasRules.removeTeamLabel("Design"), "Don’t add to Design")
        XCTAssertEqual(InviteExtrasRules.removeTeamLabel(nil), "Don’t add to team")
        XCTAssertEqual(InviteExtrasRules.removeNotebookLabel("Handbook"), "Don’t give Handbook")
        XCTAssertEqual(InviteExtrasRules.removeNotebookLabel(nil), "Don’t give notebook")
        XCTAssertEqual(InviteExtrasRules.accessLabel("Handbook"), "Access to Handbook")
        XCTAssertEqual(InviteExtrasRules.accessLabel(nil), "Access to notebook")
    }
}
