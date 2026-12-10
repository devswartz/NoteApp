import UIKit
import XCTest

/// The Trash lists deleted tasks next to pages and sections, with the 60-day wording, Restore and Delete forever
/// (Shell/Sheets.swift TrashCard) in corpus mode (`-lookState trash`: LookData.trashEntries / trashedTasks, nothing is sent).
/// Screenshots go to $SHOT_DIR/trash-*.png (see WelcomeSheetTests).
final class TrashTasksTests: XCTestCase {
    func testTrashListsTasksWithRestoreAndDeleteForever() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-previewSignedIn", "YES", "-lookState", "trash", "-theme", "light"]
        app.launch()

        // A predicate: a subscript query is limited to 128 characters.
        let description = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@",
            "Deleted pages, sections, notebooks and tasks stay here for 60 days")).firstMatch
        XCTAssertTrue(description.waitForExistence(timeout: 40), "the Trash did not open with the 60-day wording")
        XCTAssertTrue(app.staticTexts["Book the venue"].exists, "the deleted task is not listed")
        XCTAssertTrue(app.staticTexts["Renew the domain"].exists, "the second deleted task is not listed")
        XCTAssertTrue(app.staticTexts["Old meeting notes"].exists, "the deleted page is not listed")
        XCTAssertTrue(app.staticTexts["Look reference > Corpus > Weekly sync · 2 subtasks · 60 days left"].exists, "no task detail line")
        shot(app, "trash-tasks")

        // Restore takes the task out of the list.
        let restore = app.buttons["trash-restore-task-trash-task-1"]
        XCTAssertTrue(restore.exists, "no Restore on the task")
        restore.tap()
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.staticTexts["Book the venue"])
        XCTAssertEqual(XCTWaiter().wait(for: [gone], timeout: 5), .completed, "Restore did not take the task out of the Trash")

        // Delete forever asks once more, then removes it.
        let delete = app.buttons["trash-delete-task-trash-task-2"]
        XCTAssertTrue(delete.exists, "no Delete forever on the task")
        delete.tap()
        let confirm = app.buttons["trash-confirm-task-trash-task-2"]
        XCTAssertTrue(confirm.waitForExistence(timeout: 3), "Delete forever did not ask to confirm")
        shot(app, "trash-confirm")
        confirm.tap()
        let gone2 = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: app.staticTexts["Renew the domain"])
        XCTAssertEqual(XCTWaiter().wait(for: [gone2], timeout: 5), .completed, "Delete forever did not remove the task")
        XCTAssertTrue(app.staticTexts["Old meeting notes"].exists, "the page went too")
    }

    private func shot(_ app: XCUIApplication, _ name: String) {
        Thread.sleep(forTimeInterval: 0.6)
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        if let dir = ProcessInfo.processInfo.environment["SHOT_DIR"], !dir.isEmpty {
            let device = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
            try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
            try? shot.pngRepresentation.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name)-\(device).png"))
        }
    }
}
