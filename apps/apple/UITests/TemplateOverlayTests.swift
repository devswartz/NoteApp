import XCTest

/// "Start with a template, or just type" shows over an empty page only: it goes with the first character typed (the box
/// editor's live state, not the page as it was opened) and comes back when the page is empty again. iPhone and iPad.
/// Corpus mode (the empty corpus page, edited on the device only): no network. CI: scripts/scroll-test.sh ([looks]).
final class TemplateOverlayTests: XCTestCase {
    private let prompt = "Start with a template, or just type"

    func testOverlayHidesWhenTypingAndReturnsWhenEmptied() throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-previewSignedIn", "YES", "-lookState", "templates", "-theme", "light"]
        app.launch()

        let overlay = app.staticTexts[prompt]
        XCTAssertTrue(overlay.waitForExistence(timeout: 40), "the empty page did not show the template picker")

        // The empty page's one box (an old single-column page: box id "default").
        let box = app.descendants(matching: .any).matching(identifier: "box:default").firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 10), "the empty page has no box to type in")
        box.tap()
        Thread.sleep(forTimeInterval: 1.0)
        dismissKeyboardTips(app)

        type("Hi", app)
        XCTAssertTrue(gone(overlay), "the template picker is still over the page after typing \"Hi\"")
        XCTAssertTrue((box.value as? String ?? "").contains("Hi"), "the box does not show the typed text (value: \(box.value ?? "nil"))")

        // A second line: the picker stays away.
        type("\nSix", app)
        XCTAssertFalse(overlay.exists, "the template picker came back while the page has text")

        // Empty again: every character deleted, the picker returns.
        deleteBackward(count: 7, app)
        XCTAssertTrue(overlay.waitForExistence(timeout: 5), "the template picker did not come back once the page was empty again")
    }

    private func gone(_ e: XCUIElement, timeout: TimeInterval = 5) -> Bool {
        let done = expectation(for: NSPredicate(format: "exists == false"), evaluatedWith: e)
        return XCTWaiter().wait(for: [done], timeout: timeout) == .completed
    }

    /// iOS 17+ shows a one-time "slide to type" tip over a fresh simulator's keyboard.
    private func dismissKeyboardTips(_ app: XCUIApplication) {
        for label in ["Continue", "OK"] {
            let b = app.buttons[label]
            if b.exists, b.isHittable { b.tap() }
        }
    }

    /// Types through the on-screen keyboard when it shows (each key tapped, as a finger does), else as hardware key events.
    private func type(_ text: String, _ app: XCUIApplication) {
        let keyboard = app.keyboards.firstMatch
        guard keyboard.waitForExistence(timeout: 3) else {
            app.typeText(text)
            return
        }
        for ch in text {
            let s = String(ch)
            if s == "\n" {
                let ret = keyboard.buttons.matching(NSPredicate(format: "label ==[c] 'return' OR label ==[c] 'next' OR label ==[c] 'go'")).firstMatch
                if ret.exists { ret.tap() } else { app.typeText("\n") }
                continue
            }
            var key = keyboard.keys[s]
            if !key.exists { key = keyboard.keys[s.uppercased()] }
            if !key.exists { key = keyboard.keys[s.lowercased()] }
            if key.exists { key.tap() } else { app.typeText(s) }
            Thread.sleep(forTimeInterval: 0.15)
        }
    }

    private func deleteBackward(count: Int, _ app: XCUIApplication) {
        let keyboard = app.keyboards.firstMatch
        let key = keyboard.keys["delete"]
        for _ in 0..<count {
            if keyboard.exists, key.exists { key.tap() } else { app.typeText(XCUIKeyboardKey.delete.rawValue) }
            Thread.sleep(forTimeInterval: 0.15)
        }
    }
}
