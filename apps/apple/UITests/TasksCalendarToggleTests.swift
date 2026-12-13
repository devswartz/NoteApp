import UIKit
import XCTest

/// Calendar is part of Tasks (docs/rewrite/tasks-workspaces-calendar.md §5): no Calendar tab or rail entry; the Tasks view
/// switches between List and Calendar (iPad: the segmented control beside the title; iPhone: the icon in the heading) and
/// back. Corpus mode (`-lookState tasks-my`), nothing is sent. Screenshots go to $SHOT_DIR/tasks-calendar-*.png.
final class TasksCalendarToggleTests: XCTestCase {
    func testTasksSwitchBetweenListAndCalendar() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-previewSignedIn", "YES", "-lookState", "tasks-my", "-theme", "light"]
        app.launch()

        let phone = UIDevice.current.userInterfaceIdiom == .phone
        // No Calendar of its own any more: the phone's tabs are Notes, Tasks and Search.
        let toCalendar = phone ? app.buttons["pres-toggle-icon"] : app.buttons["pres-calendar"]
        XCTAssertTrue(toCalendar.waitForExistence(timeout: 40), "Tasks did not open with a List | Calendar toggle in its heading")
        if phone { XCTAssertFalse(app.buttons["Calendar"].exists, "the phone still has a Calendar tab") }
        toCalendar.tap()
        let hint = app.staticTexts["calendar-hint"]
        XCTAssertTrue(hint.waitForExistence(timeout: 5), "the Tasks view did not show as a calendar")
        shot(app, "tasks-calendar-toggle")

        let toList = phone ? app.buttons["pres-toggle-icon"] : app.buttons["pres-list"]
        toList.tap()
        let gone = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: hint)
        XCTAssertEqual(XCTWaiter().wait(for: [gone], timeout: 5), .completed, "the Tasks view did not go back to the list")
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
