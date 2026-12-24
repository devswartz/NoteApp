import XCTest

/// The notebook a Notes place is recorded under for Back / Forward (`NotesPlace`, compiled into this bundle on its own).
final class NotesPlaceTests: XCTestCase {
    func testTheSidebarLayoutsRecordTheNotebookShownNotTheOneThePhoneDrilledInto() {
        XCTAssertEqual(NotesPlace.notebook(phoneLayout: false, phoneNotebook: "a", notebookId: "b"), "b")
        XCTAssertEqual(NotesPlace.notebook(phoneLayout: false, phoneNotebook: nil, notebookId: "b"), "b")
        XCTAssertEqual(NotesPlace.notebook(phoneLayout: false, phoneNotebook: "a", notebookId: nil), "")
    }

    func testThePhoneRecordsTheNotebookDrilledIntoOrTheListOfNotebooks() {
        XCTAssertEqual(NotesPlace.notebook(phoneLayout: true, phoneNotebook: "a", notebookId: "b"), "a")
        XCTAssertEqual(NotesPlace.notebook(phoneLayout: true, phoneNotebook: nil, notebookId: "b"), "")
    }
}
