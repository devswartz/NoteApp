// The Mac and iPad BDD step registry (docs/testing/bdd.md, sections 5 and 8): vocabulary step id -> code that drives the app.
// A step id missing here makes its scenarios pending on mac and ipad (BddRuntime), never failed.
//
// The app runs in BDD mode (Sources/Shared/Bdd/Bdd.swift): corpus mode on the sample data, pages live on an offline core.
// When-steps act like a person: clicks (Mac) or taps (iPad), real key input, drags. Then-steps wait for their condition (10 s)
// and read the real element where a person would look (menus, the badge, the bell, notification rows, the resizers), and the
// hidden `bdd-page-state` readout only for counts, block lines, task state, the caret and the save state (section 6).
// Only input differs per platform (#if os(macOS)): click / right-click / hover on the Mac, tap / long press on the iPad.
import Foundation
import XCTest
#if os(macOS)
import AppKit
#endif

enum Steps {
    static let registry: [String: @Sendable (BddWorld, [String]) throws -> Void] = [
        // Setup and app
        "app.signed_in_sample": { w, _ in try Driver.launch(w) },
        "app.restart": { w, _ in
            w.app?.terminate()
            try Driver.launch(w)
        },
        "files.next_pick": { w, a in
            // The runtime passed every pick of the scenario at launch (-bddPicks); the app hands them out in order.
            guard w.picks.contains(a[0]) else { throw BddStepFailure(description: "\(a[0]) is not in -bddPicks \(w.picks)") }
        },

        // Navigation and pages
        "nav.open_notebook": { w, a in try Driver.openNotebook(w, a[0]) },
        "nav.open_section": { w, a in try Driver.openSection(w, a[0]) },
        "nav.open_page": { w, a in try Driver.openPage(w, a[0]) },
        "nav.sidebar_has_notebook": { w, a in
            let app = try Driver.app(w)
            try Driver.wait("the sidebar to show the notebook \"\(a[0])\"") {
                let picker = Driver.element(app, "notebook-picker")
                return (picker.exists && picker.label.contains(a[0])) || Driver.labelled(app, a[0]).exists
            }
        },
        "nav.page_list_has": { w, a in
            let app = try Driver.app(w)
            do {
                try Driver.wait("a page \"\(a[0])\" in the page list") { Driver.pageRow(app, a[0]).exists }
            } catch {
                // What the list shows instead, and what the app noted lately (a drop: where the pages went).
                let rows = NSPredicate(format: "identifier BEGINSWITH 'page-row-' OR identifier BEGINSWITH 'sidebar-page:'")
                let shown = app.descendants(matching: .any).matching(rows).allElementsBoundByIndex.prefix(20).map { "\($0.identifier)=\($0.label)" }
                let trace = (try? Driver.state(w))?["trace"] ?? ""
                throw BddStepFailure(description: "\(error) (rows: \(shown.joined(separator: ", ")); trace: \(trace))")
            }
        },
        "nav.page_list_lacks": { w, a in
            let app = try Driver.app(w)
            try Driver.wait("no page \"\(a[0])\" in the page list") { !Driver.pageRow(app, a[0]).exists }
        },
        "nav.page_is_open": { w, a in try Driver.waitState(w, "the page \"\(a[0])\" to be open") { $0["title"] == a[0] } },
        "page.create": { w, _ in try Driver.createPage(w) },
        "page.set_title": { w, a in
            let app = try Driver.app(w)
            let title = Driver.element(app, "page-title")
            try Driver.wait("the page title") { title.exists && Driver.hittable(title) }
            Driver.click(title)
            try Driver.waitForKeyboardFocus(app, title)
            Driver.selectAll(app)
            app.typeText(a[0])
            app.typeText("\n")
            try Driver.waitState(w, "the page title to read \"\(a[0])\"") { $0["title"] == a[0] }
        },
        "page.rename_in_list": { w, a in try Driver.renameInList(w, a[0], to: a[1]) },
        "page.open_menu": { w, _ in
            let app = try Driver.app(w)
            let button = Driver.element(app, "page-options")
            try Driver.wait("the page options button") { button.exists && Driver.hittable(button) }
            Driver.click(button)
            try Driver.waitMenuOpen(app)
        },
        "page.saved": { w, _ in try Driver.waitState(w, "the page to be saved") { $0["saved"] == "1" } },
        "page.printouts": { w, a in try Driver.waitState(w, "\(a[0]) PDF printout(s)") { $0["printouts"] == a[0] } },

        // Menus and ribbon
        "menu.choose": { w, a in
            let app = try Driver.app(w)
            let item = Driver.menuItem(app, a[0])
            try Driver.wait("the menu item \"\(a[0])\"") { item.exists && Driver.hittable(item) }
            try Driver.waitStill(item)
            Driver.click(item)
        },
        "menu.has": { w, a in
            let app = try Driver.app(w)
            try Driver.waitMenuOpen(app)
            try Driver.wait("the open menu to have \"\(a[0])\"") { Driver.menuItem(app, a[0]).exists }
        },
        "menu.lacks": { w, a in
            let app = try Driver.app(w)
            try Driver.waitMenuOpen(app)
            if Driver.menuItem(app, a[0]).exists { throw BddStepFailure(description: "the open menu has \"\(a[0])\"") }
        },
        "ribbon.click": { w, a in
            let app = try Driver.app(w)
            guard let id = Driver.ribbonIds[a[0]] else { throw BddStepFailure(description: "no ribbon button \"\(a[0])\"") }
            let button = Driver.element(app, id)
            try Driver.wait("the \"\(a[0])\" ribbon button") { button.exists && Driver.hittable(button) && button.isEnabled }
            Driver.click(button)
        },

        // Editor
        "edit.click_end_of_text": { w, a in
            let (box, line, count) = try Driver.line(w, containing: a[0])
            try Driver.clickInBox(w, box: box, line: line, of: count, atEnd: true)
            try Driver.waitState(w, "the caret in a text box") { $0["caret"] != "none" }
        },
        "edit.caret_line_start": { w, a in
            guard let n = Int(a[0]), n >= 1 else { throw BddStepFailure(description: "bad line \(a[0])") }
            let (box, _, count) = try Driver.line(w, containing: a[1])
            let app = try Driver.app(w)
            // Click at the end of the line before (or of line 1), then a key: Right goes on to the next line's start.
            try Driver.clickInBox(w, box: box, line: max(n - 2, 0), of: count, atEnd: true)
            try Driver.waitState(w, "the caret in a text box") { $0["caret"] != "none" }
            if n == 1 {
                app.typeKey(XCUIKeyboardKey.leftArrow.rawValue, modifierFlags: .command)
            } else {
                app.typeKey(XCUIKeyboardKey.rightArrow.rawValue, modifierFlags: [])
            }
        },
        "edit.click_after_image": { w, _ in
            // Waits for the image's line like any other step: the readout's title can show the opened page a moment before its
            // lines do (release run 49287764201: read once right after the page opened, `lines` was still empty, the image
            // was on screen).
            var found: String?
            try Driver.waitState(w, "an image on the page") { s in
                found = Driver.lines(s).first(where: { $0.1.contains("[image]") })?.0
                return found != nil
            }
            let box = found!
            let app = try Driver.app(w)
            let el = Driver.element(app, "box:\(box)")
            try Driver.wait("the box with the image") { el.exists }
            let f = el.frame
            // About 12 px right of the picture, near its bottom: the box's far right is now the space beside the picture, where
            // a click starts a new box (docs/design/images.md phase A; more than 48 px past the picture).
            #if os(macOS)
            // Level with the picture's middle on the Mac: a box that ends in a picture gets an empty line under it once it is
            // edited (the engine's trailing paragraph), and a click 10 above the box's bottom is then on that line, not beside
            // the picture (run 51788947488: Enter there left a blank line between the picture and the words typed).
            Driver.clickAt(el, dx: Driver.pictureRight + 12, dy: f.height - Driver.pictureMidFromBottom)
            #else
            Driver.clickAt(el, dx: Driver.pictureRight + 12, dy: f.height - 10)
            #endif
            try Driver.waitState(w, "the caret in the image's box") { $0["caret"] != "none" }
        },
        "edit.click_beside_image": { w, _ in
            var found: String?
            try Driver.waitState(w, "an image on the page") { s in
                found = Driver.lines(s).first(where: { $0.1.contains("[image]") })?.0
                return found != nil
            }
            let box = found!
            let app = try Driver.app(w)
            let el = Driver.element(app, "box:\(box)")
            try Driver.wait("the box with the image") { el.exists }
            let f = el.frame
            // 120 px right of the picture, level with its middle (the picture is the box's last block, 90 tall), inside the box.
            Driver.clickAt(el, dx: min(Driver.pictureRight + 120, f.width - 24), dy: f.height - Driver.pictureMidFromBottom)
            // Where the click was, for "the box containing … starts where I clicked": the picture's box and how far below its
            // top the click was. Not a screen y: on the iPad the keyboard comes up after the tap and the page moves up for it.
            w.noted["clickBox"] = box
            w.noted["clickDy"] = f.height - Driver.pictureMidFromBottom
            // The caret in another box than the picture's: the new one (the readout's `caret` is the box's id).
            try Driver.waitState(w, "the caret in a new box beside the image") { s in
                guard let caret = s["caret"], caret != "none", caret != "box" else { return false }
                return caret.split(separator: ":").first.map(String.init) != box
            }
        },
        "edit.box_at_click": { w, a in
            guard let clickBox = w.noted["clickBox"] as? String, let clickDy = w.noted["clickDy"] as? CGFloat else {
                throw BddStepFailure(description: "no click noted")
            }
            var found: String?
            try Driver.waitState(w, "a box with \"\(a[0])\"") { s in
                found = Driver.lines(s).first { $0.1.contains { $0.contains(a[0]) } }?.0
                return found != nil
            }
            let app = try Driver.app(w)
            let el = Driver.element(app, "box:\(found!)")
            try Driver.wait("the box with \"\(a[0])\"") { el.exists }
            // A new box's first line is centred on the click (the box starts 12 px above it; the Mac's box view also has
            // `MacBoxView.gutterTop`, 10, above the box). Snapped to the picture's top it would start about 45 px higher.
            // Both boxes are read now, once the page has stopped moving (the iPad's keyboard pushes it up after the tap):
            // the click is where it was on the PAGE, the picture's box top plus the click's offset in it.
            let clicked = Driver.element(app, "box:\(clickBox)")
            try Driver.wait("the box with the image") { clicked.exists }
            try Driver.waitStill(clicked)
            try Driver.waitStill(el)
            let clickY = clicked.frame.minY + clickDy
            let top = el.frame.minY
            guard top <= clickY, top >= clickY - 34 else {
                throw BddStepFailure(description: "the box with \"\(a[0])\" starts at y \(top), the click was at y \(clickY)")
            }
        },
        "edit.leave_boxes": { w, _ in
            let app = try Driver.app(w)
            for _ in 0..<3 {
                if (try? Driver.state(w))?["caret"] == "none" { return }
                app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
                try? Driver.waitState(w, "no box in edit mode", timeout: 2) { $0["caret"] == "none" }
            }
            try Driver.waitState(w, "no box in edit mode") { $0["caret"] == "none" }
        },
        "edit.type": { w, a in try Driver.app(w).typeText(a[0]) },
        "edit.press": { w, a in try Driver.press(try Driver.app(w), a[0]) },
        "edit.page_contains": { w, a in
            try Driver.waitState(w, "the page to contain \"\(a[0])\"") { s in Driver.lines(s).contains { $0.1.contains { $0.contains(a[0]) } } }
        },
        "edit.page_lacks": { w, a in
            try Driver.waitState(w, "the page not to contain \"\(a[0])\"") { s in !Driver.lines(s).contains { $0.1.contains { $0.contains(a[0]) } } }
        },
        "edit.box_line_count": { w, a in
            try Driver.waitState(w, "the box with \"\(a[0])\" to have \(a[1]) line(s)") { s in
                Driver.lines(s).first { $0.1.contains { $0.contains(a[0]) } }.map { String($0.1.count) } == a[1]
            }
        },
        "edit.box_line_reads": { w, a in
            guard let n = Int(a[0]) else { throw BddStepFailure(description: "bad line \(a[0])") }
            try Driver.waitState(w, "line \(n) of the box with \"\(a[1])\" to read \"\(a[2])\"") { s in
                guard let box = Driver.lines(s).first(where: { $0.1.contains { $0.contains(a[1]) } }), n >= 1, n <= box.1.count else { return false }
                return box.1[n - 1] == a[2]
            }
        },
        "edit.line_after_image": { w, a in
            try Driver.waitState(w, "the line after the image to read \"\(a[0])\"") { s in
                for (_, lines) in Driver.lines(s) {
                    if let i = lines.firstIndex(of: "[image]"), i + 1 < lines.count { return lines[i + 1] == a[0] }
                }
                return false
            }
        },
        "edit.no_box_focused": { w, _ in try Driver.waitState(w, "no text box with the caret") { $0["caret"] == "none" } },
        "edit.count_text_boxes": { w, a in try Driver.waitState(w, "\(a[0]) text box(es)") { $0["boxes"] == a[0] } },
        "edit.count_bullets": { w, a in try Driver.waitState(w, "\(a[0]) bullet item(s)") { $0["bullets"] == a[0] } },
        "edit.count_numbered": { w, a in try Driver.waitState(w, "\(a[0]) numbered item(s)") { $0["numbered"] == a[0] } },
        "edit.count_tables": { w, a in try Driver.waitState(w, "\(a[0]) table(s)") { $0["tables"] == a[0] } },
        "edit.count_images": { w, a in try Driver.waitState(w, "\(a[0]) image(s)") { $0["images"] == a[0] } },

        // Floating pictures (docs/design/images.md phase B)
        "page.picture_boxes": { w, a in try Driver.waitState(w, "\(a[0]) picture box(es)") { $0["pictureBoxes"] == a[0] } },
        "image.float": { w, _ in
            let app = try Driver.app(w)
            let (el, at) = try Driver.picture(w, inPictureBox: false)
            Driver.secondaryClickAt(el, at)
            var item = Driver.pictureMenuItem(app, "image-float", "Float on Page")
            try Driver.wait("the Float on Page menu item") {
                item = Driver.pictureMenuItem(app, "image-float", "Float on Page")
                return item.exists
            }
            Driver.click(item)
            try Driver.waitState(w, "a picture box") { $0["pictureBoxes"] == "1" }
        },
        "image.put_back": { w, _ in
            let app = try Driver.app(w)
            let (el, at) = try Driver.picture(w, inPictureBox: true)
            Driver.secondaryClickAt(el, at)
            var item = Driver.pictureMenuItem(app, "image-put-back", "Put Back in Text")
            try Driver.wait("the Put Back in Text menu item") {
                item = Driver.pictureMenuItem(app, "image-put-back", "Put Back in Text")
                return item.exists
            }
            Driver.click(item)
            try Driver.waitState(w, "no picture box") { $0["pictureBoxes"] == "0" }
        },
        "image.drag_to_canvas": { w, _ in
            let app = try Driver.app(w)
            let scroll = try Driver.pageScroll(app)
            let (el, at) = try Driver.picture(w, inPictureBox: false)
            let state = try Driver.state(w)
            let boxes = Driver.lines(state).map { Driver.element(app, "box:\($0.0)") }.filter(\.exists)
            let bottom = boxes.map { $0.frame.maxY }.max() ?? el.frame.maxY
            let from = el.coordinate(withNormalizedOffset: .zero).withOffset(at)
            // The pointer's way down: 200 px below the lowest box (inside the page's scroll view), level with where it pressed.
            let pressY = el.frame.minY + at.dy
            let toY = min(bottom + 200, scroll.frame.maxY - 40)
            #if os(macOS)
            from.press(forDuration: 0.1, thenDragTo: from.withOffset(CGVector(dx: 0, dy: toY - pressY)))
            #else
            // iPad: a long-press (0.3 s) picks the picture up, then it follows the finger.
            from.press(forDuration: 0.8, thenDragTo: from.withOffset(CGVector(dx: 0, dy: toY - pressY)))
            #endif
        },
        "image.drag_beside_text": { w, _ in
            let (el, at) = try Driver.picture(w, inPictureBox: false)
            let from = el.coordinate(withNormalizedOffset: .zero).withOffset(at)
            // 200 px right, level with where it pressed: inside the picture's box, well right of its text (the picture's row).
            let dx = min(CGFloat(200), el.frame.width - at.dx - 24)
            #if os(macOS)
            from.press(forDuration: 0.1, thenDragTo: from.withOffset(CGVector(dx: dx, dy: 0)))
            #else
            from.press(forDuration: 0.8, thenDragTo: from.withOffset(CGVector(dx: dx, dy: 0)))
            #endif
        },

        // Tasks
        "task.shown": { w, a in try Driver.waitState(w, "a task \"\(a[0])\"") { s in Driver.tasks(s).contains { $0.title == a[0] } } },
        "task.count": { w, a in try Driver.waitState(w, "\(a[0]) task(s)") { $0["tasks"] == a[0] } },
        "task.click_checkbox": { w, a in
            let (box, line, count) = try Driver.line(w, task: a[0])
            #if os(macOS)
            // The Mac draws a task line as a picture and names its tick for VoiceOver (a checkbox "Task: <title>", where the
            // circle is drawn): the click goes to its middle. The line estimate's left end is in the box view's gutter there.
            let app = try Driver.app(w)
            let named = NSPredicate(format: "label CONTAINS %@", a[0])
            let tick = Driver.element(app, "box:\(box)").descendants(matching: .checkBox).matching(named).firstMatch
            if tick.waitForExistence(timeout: 3), !tick.frame.isEmpty {
                Driver.click(tick)
                return
            }
            #endif
            try Driver.clickInBox(w, box: box, line: line, of: count, atEnd: false)
        },
        "task.done": { w, a in try Driver.waitState(w, "task \"\(a[0])\" to be done") { s in Driver.tasks(s).first { $0.title == a[0] }?.done == true } },
        "task.not_done": { w, a in try Driver.waitState(w, "task \"\(a[0])\" not to be done") { s in Driver.tasks(s).first { $0.title == a[0] }?.done == false } },
        "task.click_title_end": { w, a in
            let (box, line, count) = try Driver.line(w, task: a[0])
            #if os(macOS)
            // The app says where the title's text ends (`titleEnds` in the readout, `MacBoxView.bddTitleEnds`): the row is one
            // picture, and XCUITest did not find its tick to aim by (runs 51962396030 and 51973157702: the click went to the
            // row's far right, or reached no box at all).
            var end: (box: String, dx: CGFloat, dy: CGFloat)?
            _ = try? Driver.waitState(w, "where the title of task \"\(a[0])\" ends", timeout: 3) { s in
                guard let t = Driver.tasks(s).first(where: { $0.title == a[0] }) else { return false }
                end = Driver.titleEnd(s, task: t.id)
                return end != nil
            }
            if let end {
                let el = Driver.element(try Driver.app(w), "box:\(end.box)")
                if el.waitForExistence(timeout: 3) {
                    Driver.clickAt(el, dx: end.dx, dy: end.dy)
                    return
                }
            }
            // Just inside the end of the title's own text, as on the other platforms (run 51788947488: the click went to the
            // row's far right, which is the task's line and not its title, so the words typed never reached the title). The
            // title starts 26 right of the tick's left edge (`MacBoxView.titleHit`) in the system font at 16.
            let app = try Driver.app(w)
            let named = NSPredicate(format: "label CONTAINS %@", a[0])
            let tick = Driver.element(app, "box:\(box)").descendants(matching: .checkBox).matching(named).firstMatch
            if tick.waitForExistence(timeout: 3), !tick.frame.isEmpty {
                let width = (a[0] as NSString).size(withAttributes: [.font: NSFont.systemFont(ofSize: 16)]).width
                // The page may be shown zoomed: the tick is 24 wide at 100 % (`MacBoxView.drawnElements`), so its width on
                // screen gives the scale (run 51939204082: the unscaled distance missed the title and the box took the caret).
                let scale = tick.frame.width / 24
                Driver.clickAt(tick, dx: (26 + max(width - 3, 1)) * scale, dy: tick.frame.height / 2)
                return
            }
            #endif
            try Driver.clickInBox(w, box: box, line: line, of: count, atEnd: true)
        },
        "task.caret_in_title": { w, a in
            try Driver.waitState(w, "the caret in the title of task \"\(a[0])\"") { s in
                guard let t = Driver.tasks(s).first(where: { $0.title == a[0] }) else { return false }
                #if os(macOS)
                // The title's own field has the keyboard (`titleFocus`): `caretTask` is also the task of the line the box's
                // caret is on, which says nothing about where typing goes (run 51932363094).
                return s["caretTask"] == t.id && s["titleFocus"] == t.id
                #else
                return s["caretTask"] == t.id
                #endif
            }
        },
        "task.scroll_into_view": { w, a in try Driver.scrollIntoView(w, task: a[0]) },
        "page.note_scroll": { w, _ in w.noted["scroll"] = try Driver.scrollMark(w) },
        "page.scroll_unchanged": { w, _ in
            guard let before = w.noted["scroll"] as? CGFloat else { throw BddStepFailure(description: "no scroll position noted") }
            let first = abs(try Driver.scrollMark(w) - before)
            if first > 2 { throw BddStepFailure(description: "the page moved \(Int(first)) points") }
            // A late jump fails too: still in place half a second later (a stability check, not a wait).
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
            let later = abs(try Driver.scrollMark(w) - before)
            if later > 2 { throw BddStepFailure(description: "the page moved \(Int(later)) points after a moment") }
        },
        "page.badge": { w, a in
            let app = try Driver.app(w)
            let button = Driver.element(app, "page-tasks-button")
            try Driver.wait("the page Tasks badge to show \(a[0])") { button.exists && (button.value as? String) == a[0] }
        },
        "page.badge_none": { w, _ in
            let app = try Driver.app(w)
            let button = Driver.element(app, "page-tasks-button")
            try Driver.wait("the page Tasks badge to show no count") { button.exists && ((button.value as? String) ?? "0") == "0" }
        },

        // Notifications
        "inbox.open": { w, _ in
            let app = try Driver.app(w)
            let bell = Driver.element(app, "rail-bell")
            try Driver.wait("the notifications bell") { bell.exists && Driver.hittable(bell) }
            Driver.click(bell)
            try Driver.wait("the notifications list") { Driver.element(app, "inbox-show-read").exists || Driver.element(app, "inbox-mark-all").exists || Driver.labelled(app, "Notifications", contains: false).exists }
        },
        "inbox.bell_unread": { w, a in
            let app = try Driver.app(w)
            let bell = Driver.element(app, "rail-bell")
            try Driver.wait("the bell to show \(a[0]) unread") { bell.exists && (bell.value as? String) == "unread=\(a[0])" }
        },
        "inbox.bell_none": { w, _ in
            let app = try Driver.app(w)
            let bell = Driver.element(app, "rail-bell")
            try Driver.wait("the bell to show no unread count") { bell.exists && (bell.value as? String) == "unread=0" }
        },
        "inbox.mark_all": { w, _ in try Driver.clickId(w, "inbox-mark-all") },
        "inbox.clear_read": { w, _ in try Driver.clickId(w, "inbox-clear-read") },
        "inbox.show_read": { w, _ in try Driver.clickId(w, "inbox-show-read") },
        "inbox.dismiss": { w, a in
            let app = try Driver.app(w)
            guard let id = Fixture.shared.notifications[a[0]] else { throw BddStepFailure(description: "no sample notification \"\(a[0])\"") }
            let row = Driver.labelled(app, a[0], contains: true)
            try Driver.wait("the notification \"\(a[0])\"") { row.exists }
            #if os(macOS)
            // The Dismiss button shows only while the pointer is over the row, and until it shows a click there goes to the
            // row (which opens the notification). Over the row, then over the button (still inside the row), a moment each.
            row.hover()
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
            let dismiss = Driver.element(app, "inbox-dismiss-\(id)")
            try Driver.wait("the Dismiss button of \"\(a[0])\"") { dismiss.exists && Driver.hittable(dismiss) }
            dismiss.hover()
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
            #endif
            try Driver.clickId(w, "inbox-dismiss-\(id)")
        },
        "inbox.shows": { w, a in
            let app = try Driver.app(w)
            try Driver.wait("the notification \"\(a[0])\" to show") { Driver.labelled(app, a[0], contains: true).exists }
        },
        "inbox.lacks": { w, a in
            let app = try Driver.app(w)
            try Driver.wait("the notification \"\(a[0])\" not to show") { !Driver.labelled(app, a[0], contains: true).exists }
        },

        // Locked pages
        "lock.is_locked": { w, _ in
            let app = try Driver.app(w)
            try Driver.wait("the lock screen") { app.secureTextFields.firstMatch.exists && !Driver.labelled(app, "Secret plans", contains: true).exists }
            let s = try Driver.state(w)
            if Driver.lines(s).contains(where: { $0.1.contains { $0.contains("Secret plans") } }) {
                throw BddStepFailure(description: "the locked page's text is open")
            }
        },
        "lock.unlock": { w, _ in
            let app = try Driver.app(w)
            let field = app.secureTextFields.firstMatch
            try Driver.wait("the locked-notes password field") { field.exists && Driver.hittable(field) }
            Driver.click(field)
            try Driver.waitForKeyboardFocus(app, field)
            field.typeText(Fixture.shared.password)
            let unlock = Driver.labelled(app, "Unlock", contains: false, type: .button)
            try Driver.wait("the Unlock button") { unlock.exists && unlock.isEnabled }
            Driver.click(unlock)
            try Driver.wait("the page to unlock") { !app.secureTextFields.firstMatch.exists }
        },

        // Several pages at once (Mac only: the iPad drives select mode and a long-press drag, which XCUITest can't do reliably)
        "pages.select_add": { w, a in
            #if os(macOS)
            let app = try Driver.app(w)
            let row = Driver.pageRow(app, a[0])
            try Driver.wait("the page \"\(a[0])\" in the page list") { row.exists && Driver.hittable(row) }
            XCUIElement.perform(withKeyModifiers: .command) { row.click() }
            #else
            throw BddStepFailure(description: "pending: select mode is not driven on iPad")
            #endif
        },
        "pages.selected_count": { w, a in
            let app = try Driver.app(w)
            guard let n = Int(a[0]) else { throw BddStepFailure(description: "bad count \(a[0])") }
            let rows = NSPredicate(format: "identifier BEGINSWITH 'page-row-' OR identifier BEGINSWITH 'sidebar-page:'")
            try Driver.wait("\(n) pages to be selected") {
                app.descendants(matching: .any).matching(rows).allElementsBoundByIndex.filter { $0.isSelected }.count == n
            }
        },
        "pages.drag_selection": { w, a in
            #if os(macOS)
            let app = try Driver.app(w)
            // These strings had lost their "\" (run 51779765209: the step waited 10 s for an element with the literal id
            // "section-row-(id)" and the drag never began).
            guard let id = Fixture.shared.sections[a[0]] else { throw BddStepFailure(description: "no sample section \"\(a[0])\"") }
            let section = Driver.element(app, "section-row-\(id)")
            try Driver.wait("the section \"\(a[0])\" on screen") { section.exists && Driver.hittable(section) }
            let rows = NSPredicate(format: "identifier BEGINSWITH 'page-row-'")
            guard let from = app.descendants(matching: .any).matching(rows).allElementsBoundByIndex.first(where: { $0.isSelected }) else {
                throw BddStepFailure(description: "no selected page row to drag")
            }
            // With nothing pinned, the FAVOURITES group shows above the sections as soon as a page drag moves (a place to pin
            // the page), and pushes the section rows down: its heading (26), its hint line (about 23) and the gap under the
            // group (12). The drop point is worked out before the drag begins, so it is aimed where the row will be then
            // (run 51788947488: aimed at the row's place before the drag, the drop missed the section). A row is 30 high.
            //
            // How far the rows move is not known here (run 51932363094: aimed 61 lower, the pages went to another section), so
            // the drop is tried a little lower each time, in steps smaller than half a row: a drop that is still too high
            // lands on the row above, the section the pages are already in, which refuses it and changes nothing. The drop
            // was taken when the dragged row has left the page list.
            let pinned = app.descendants(matching: .any).matching(NSPredicate(format: "label ==[c] 'Favourites' OR value ==[c] 'Favourites'")).firstMatch
            let shifts: [CGFloat] = pinned.exists ? [0] : [20, 32, 44, 56, 68]
            let dragged = from.identifier
            for shift in shifts {
                guard let row = app.descendants(matching: .any).matching(rows).allElementsBoundByIndex.first(where: { $0.isSelected }) else { break }
                let to = section.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).withOffset(CGVector(dx: 0, dy: shift))
                // Slowly, and held over the section before letting go: a drag session needs the pointer to move after the press
                // before it starts, and the section row a moment under the pointer before it takes the drop.
                row.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
                    .click(forDuration: 0.5, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.5)
                if (try? Driver.wait("the dragged pages to leave the page list", timeout: 3) { !Driver.element(app, dragged).exists }) != nil { return }
            }
            throw BddStepFailure(description: "the drop on the section \"\(a[0])\" was not taken (tried \(shifts.map { Int($0) }) pt below the row)")
            #else
            throw BddStepFailure(description: "pending: multi-page drag is not driven on iPad")
            #endif
        },

        // Layout
        "layout.drag_resizer": { w, a in
            let app = try Driver.app(w)
            let el = try Driver.resizer(app, a[0])
            guard let px = Double(a[1]) else { throw BddStepFailure(description: "bad pixels \(a[1])") }
            #if os(macOS)
            // The strip that takes the press straddles the panel's edge (drawn half its width to the right of where it is laid
            // out): three quarters across is on it whichever of the two the element's frame reports.
            let from = el.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.5))
            #else
            let from = el.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            #endif
            let to = from.withOffset(CGVector(dx: px, dy: 0))
            #if os(macOS)
            // Slowly: a fast synthesized drag can end before the strip's drag gesture has seen every move.
            from.click(forDuration: 0.3, thenDragTo: to, withVelocity: .slow, thenHoldForDuration: 0.3)
            #else
            from.press(forDuration: 0.3, thenDragTo: to)
            #endif
        },
        "layout.note_width": { w, a in
            let app = try Driver.app(w)
            w.noted["width:\(a[0])"] = try Driver.width(app, try Driver.resizer(app, a[0]))
        },
        "layout.wider_by": { w, a in
            let app = try Driver.app(w)
            guard let before = w.noted["width:\(a[0])"] as? Double, let by = Double(a[1]) else { throw BddStepFailure(description: "no width noted") }
            let el = try Driver.resizer(app, a[0])
            try Driver.wait("the \(a[0]) to be \(a[1]) wider than \(Int(before))") { abs(((try? Driver.width(app, el)) ?? 0) - (before + by)) <= 2 }
        },
        "layout.width_as_noted": { w, a in
            let app = try Driver.app(w)
            guard let before = w.noted["width:\(a[0])"] as? Double else { throw BddStepFailure(description: "no width noted") }
            let el = try Driver.resizer(app, a[0])
            try Driver.wait("the \(a[0]) to be \(Int(before)) wide") { abs(((try? Driver.width(app, el)) ?? 0) - before) <= 2 }
        },

        // Ink
        "ink.start": { w, _ in
            let app = try Driver.app(w)
            try Driver.clickId(w, "ink-draw")
            #if !os(macOS)
            // Pencil can't be simulated: "Draw with finger" on.
            let finger = Driver.element(app, "ink-finger")
            if finger.waitForExistence(timeout: 5), (finger.value as? String) != "1" { Driver.click(finger) }
            #endif
            try Driver.wait("drawing mode") { Driver.element(app, "ink-done").exists }
        },
        "ink.stroke": { w, _ in
            let app = try Driver.app(w)
            let scroll = try Driver.pageScroll(app)
            let state = try Driver.state(w)
            let boxes = Driver.lines(state).map { Driver.element(app, "box:\($0.0)") }.filter(\.exists)
            let bottom = boxes.map { $0.frame.maxY }.max() ?? scroll.frame.minY + 200
            let y = min(bottom + 120, scroll.frame.maxY - 40) - scroll.frame.minY
            let before = Int(state["ink"] ?? "0") ?? 0
            let from = scroll.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 120, dy: y))
            from.press(forDuration: 0.1, thenDragTo: from.withOffset(CGVector(dx: 200, dy: 20)))
            try Driver.waitState(w, "the stroke on the page") { (Int($0["ink"] ?? "0") ?? 0) > before }
        },
        "ink.stop": { w, _ in
            let app = try Driver.app(w)
            try Driver.clickId(w, "ink-done")
            try Driver.wait("drawing mode to end") { !Driver.element(app, "ink-done").exists }
        },
        "ink.count": { w, a in try Driver.waitState(w, "\(a[0]) ink stroke(s)") { $0["ink"] == a[0] } },
    ]
}

/// The sample data the scenarios name things by (features/fixtures/sample-data.json, bundled as BDDFixtures/).
final class Fixture {
    static let shared = Fixture()
    var pages: [String: String] = [:]
    var pageSection: [String: String] = [:]
    var sections: [String: String] = [:]
    var notebooks: [String: String] = [:]
    var notifications: [String: String] = [:]
    var password = ""

    private init() {
        guard let url = Bundle(for: Fixture.self).url(forResource: "BDDFixtures", withExtension: nil)?.appendingPathComponent("sample-data.json"),
              let data = try? Data(contentsOf: url),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
        password = json["lockedNotesPassword"] as? String ?? ""
        for nb in json["notebooks"] as? [[String: Any]] ?? [] {
            if let id = nb["id"] as? String, let name = nb["name"] as? String { notebooks[name] = id }
            for s in nb["sections"] as? [[String: Any]] ?? [] {
                guard let sid = s["id"] as? String else { continue }
                if let name = s["name"] as? String { sections[name] = sid }
                for p in s["pages"] as? [[String: Any]] ?? [] {
                    if let id = p["id"] as? String, let title = p["title"] as? String {
                        pages[title] = id
                        pageSection[id] = sid
                    }
                }
            }
        }
        for n in json["notifications"] as? [[String: Any]] ?? [] {
            if let id = n["id"] as? String, let text = n["text"] as? String { notifications[text] = id }
        }
    }
}

/// How the steps drive the app.
enum Driver {
    static let stepTimeout: TimeInterval = 10

    static let ribbonIds = ["Task": "ribbon-task", "Task menu": "ribbon-task-menu", "Bullets": "ribbon-bulleted-list",
                            "Numbering": "ribbon-numbered-list", "Table": "ribbon-table", "Image": "ribbon-picture", "Draw": "ink-draw"]

    // MARK: Launch

    static func launch(_ w: BddWorld) throws {
        let app = XCUIApplication()
        var args = ["-previewSignedIn", "YES", "-bddFixture", "YES", "-bddSession", w.session, "-theme", "light",
                    "-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        if !w.picks.isEmpty { args += ["-bddPicks", w.picks.joined(separator: ",")] }
        #if os(macOS)
        // A window on every launch: macOS otherwise restores the last run's windows, and when that was "none" (the window was
        // closed before the app stopped; the app keeps running without one) the app started with no window at all and every
        // scenario failed on "no bdd-page-state" (run 51736727658). The app does the same for corpus preview (NotiveloApp.init).
        args += ["-NVWindowSize", "1440x900", "-ApplePersistenceIgnoreState", "YES"]
        #else
        XCUIDevice.shared.orientation = .landscapeLeft
        #endif
        app.launchArguments = args
        app.launchEnvironment["TZ"] = "UTC"
        app.launch()
        w.app = app
        // No picture on the Mac: there XCUITest reads that part of the SCREEN, so another app's window over ours would be in it
        // (and the artifacts are public). scripts/ci/no-screen-capture.sh keeps it that way.
        #if !os(macOS)
        w.screenshot = { app.screenshot() }
        #endif
        w.close = { app.terminate() }
        let readout = element(app, "bdd-page-state")
        guard readout.waitForExistence(timeout: 60) else {
            throw BddStepFailure(description: "the app did not start in BDD mode within 60 s (no bdd-page-state)")
        }
        try wait("the sample data's Welcome page", timeout: 60) { (try? state(w))?["title"] == "Welcome" }
    }

    static func app(_ w: BddWorld) throws -> XCUIApplication {
        guard let app = w.app else { throw BddStepFailure(description: "the app is not running (no \"I am signed in with sample data\")") }
        return app
    }

    // MARK: Elements

    static func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    static func labelled(_ app: XCUIApplication, _ text: String, contains: Bool = false, type: XCUIElement.ElementType = .any) -> XCUIElement {
        // The Mac puts a static text's words in its value, the iPad in its label.
        let p = contains ? NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)
            : NSPredicate(format: "label == %@ OR value == %@", text, text)
        return app.descendants(matching: type).matching(p).firstMatch
    }

    /// A page row in the sidebar tree or the pages panel (Mac `page-row-<id>`, iPad `sidebar-page:<id>`) showing this title.
    static func pageRow(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        let rows = NSPredicate(format: "identifier BEGINSWITH 'page-row-' OR identifier BEGINSWITH 'sidebar-page:'")
        return app.descendants(matching: .any).matching(rows).containing(NSPredicate(format: "label == %@ OR value == %@", title, title)).firstMatch
    }

    /// A menu item: a button with this title, else anything labelled with it.
    static func menuItem(_ app: XCUIApplication, _ title: String) -> XCUIElement {
        let button = labelled(app, title, type: .button)
        if button.exists { return button }
        // A menu row with a shortcut hint reads "Make task, ⌘↩".
        let starts = app.descendants(matching: .button).matching(NSPredicate(format: "label BEGINSWITH %@", title + ",")).firstMatch
        return starts.exists ? starts : labelled(app, title)
    }

    /// An item of a picture's menu. On the Mac that is an AppKit menu, whose items have a title and no label (run
    /// 51788947488: looked up by label, "Float on Page" was never found): by its identifier, else by its title.
    static func pictureMenuItem(_ app: XCUIApplication, _ id: String, _ title: String) -> XCUIElement {
        #if os(macOS)
        let byId = app.menuItems.matching(identifier: id).firstMatch
        if byId.exists { return byId }
        let byTitle = app.menuItems.matching(NSPredicate(format: "title == %@", title)).firstMatch
        if byTitle.exists { return byTitle }
        #endif
        return menuItem(app, title)
    }

    /// Ready for a click: hittable on the iPad; on the Mac `isHittable` is unreliable for SwiftUI controls, so on screen with a
    /// frame (the click goes to its centre).
    static func hittable(_ el: XCUIElement) -> Bool {
        #if os(macOS)
        return el.exists && !el.frame.isEmpty
        #else
        return el.exists && el.isHittable
        #endif
    }

    static func click(_ el: XCUIElement) {
        #if os(macOS)
        // At the element's middle, by coordinate: `el.click()` first asks whether the element is hittable, which the Mac
        // answers wrongly for SwiftUI controls near the title bar (the page options button, Draw), and then refuses.
        el.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).click()
        #else
        el.tap()
        #endif
    }

    static func clickAt(_ el: XCUIElement, dx: CGFloat, dy: CGFloat) {
        let c = el.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: dx, dy: dy))
        #if os(macOS)
        c.click()
        #else
        c.tap()
        #endif
    }

    /// Right-click (Mac) or long press (iPad): a row's menu.
    static func secondaryClick(_ el: XCUIElement) {
        #if os(macOS)
        el.rightClick()
        #else
        el.press(forDuration: 0.8)
        #endif
    }

    static func clickId(_ w: BddWorld, _ id: String) throws {
        let app = try app(w)
        let el = element(app, id)
        try wait("\(id)") { el.exists && Driver.hittable(el) }
        click(el)
    }

    static func selectAll(_ app: XCUIApplication) {
        app.typeKey("a", modifierFlags: .command)
    }

    static func press(_ app: XCUIApplication, _ key: String) throws {
        switch key {
        case "Enter": app.typeKey(XCUIKeyboardKey.return.rawValue, modifierFlags: [])
        case "Backspace": app.typeKey(XCUIKeyboardKey.delete.rawValue, modifierFlags: [])
        case "Delete": app.typeKey(XCUIKeyboardKey.forwardDelete.rawValue, modifierFlags: [])
        case "Tab": app.typeKey(XCUIKeyboardKey.tab.rawValue, modifierFlags: [])
        case "Shift+Tab": app.typeKey(XCUIKeyboardKey.tab.rawValue, modifierFlags: .shift)
        case "Escape": app.typeKey(XCUIKeyboardKey.escape.rawValue, modifierFlags: [])
        case "Mod+Z": app.typeKey("z", modifierFlags: .command)
        case "Mod+Shift+Z": app.typeKey("z", modifierFlags: [.command, .shift])
        case "Mod+A": app.typeKey("a", modifierFlags: .command)
        default: throw BddStepFailure(description: "no key \"\(key)\" in the vocabulary")
        }
    }

    // MARK: Waiting

    /// Waits for `condition` (checked every 100 ms) up to the step timeout; the error says what it waited for.
    static func wait(_ what: String, timeout: TimeInterval = stepTimeout, _ condition: () -> Bool) throws {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end {
            if condition() { return }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        if condition() { return }
        throw BddStepFailure(description: "timed out after \(Int(timeout)) s waiting for \(what)")
    }

    /// An element has stopped moving: two equal frames 100 ms apart (menus animate open; section 11 rule 7).
    static func waitStill(_ el: XCUIElement) throws {
        var last = el.frame
        try wait("the menu to stop moving") {
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
            let now = el.frame
            defer { last = now }
            return now == last
        }
    }

    /// A menu is open: one of the page menu's or the Task menu's items shows and has stopped moving.
    static func waitMenuOpen(_ app: XCUIApplication) throws {
        var found: XCUIElement?
        try wait("a menu to open") {
            for title in ["Version history", "Make task", "Share…", "Rename", "New page"] {
                let el = labelled(app, title)
                if el.exists { found = el; return true }
            }
            return false
        }
        if let found { try waitStill(found) }
    }

    static func waitForKeyboardFocus(_ app: XCUIApplication, _ el: XCUIElement) throws {
        try wait("keyboard focus") { (el.value(forKey: "hasKeyboardFocus") as? Bool) ?? true }
    }

    // MARK: The readout (bdd-page-state)

    static func state(_ w: BddWorld) throws -> [String: String] {
        let app = try app(w)
        let el = element(app, "bdd-page-state")
        guard el.exists else { throw BddStepFailure(description: "no bdd-page-state") }
        let raw = (el.value as? String) ?? el.label
        var out: [String: String] = [:]
        for part in raw.split(separator: ";", omittingEmptySubsequences: false) {
            guard let eq = part.firstIndex(of: "=") else { continue }
            out[String(part[..<eq])] = String(part[part.index(after: eq)...])
        }
        return out
    }

    static func waitState(_ w: BddWorld, _ what: String, timeout: TimeInterval = stepTimeout, _ condition: ([String: String]) -> Bool) throws {
        var last: [String: String] = [:]
        do {
            try wait(what, timeout: timeout) {
                guard let s = try? state(w) else { return false }
                last = s
                return condition(s)
            }
        } catch {
            let shown = last.filter { $0.key != "lines" && $0.key != "taskList" }.map { "\($0.key)=\($0.value)" }.sorted().joined(separator: ";")
            throw BddStepFailure(description: "\(error) (page state: \(shown); lines: \(last["lines"] ?? ""); tasks: \(last["taskList"] ?? ""))")
        }
    }

    /// Each box's block lines: (box id, lines).
    static func lines(_ s: [String: String]) -> [(String, [String])] {
        (s["lines"] ?? "").split(separator: "|").map { entry in
            let parts = entry.split(separator: "~", omittingEmptySubsequences: false).map(String.init)
            return (parts.first ?? "", Array(parts.dropFirst()))
        }
    }

    static func tasks(_ s: [String: String]) -> [(id: String, title: String, done: Bool)] {
        (s["taskList"] ?? "").split(separator: "|").compactMap { entry in
            let parts = entry.split(separator: "~", omittingEmptySubsequences: false).map(String.init)
            guard parts.count >= 3 else { return nil }
            return (parts[0], parts[1], parts[2] == "1")
        }
    }

    /// Where a task title's text ends, from the readout's `titleEnds` (`<taskId>~<boxId>~<dx>~<dy>|…`): the box element and
    /// the point in it, from its top-left corner.
    static func titleEnd(_ s: [String: String], task id: String) -> (box: String, dx: CGFloat, dy: CGFloat)? {
        for entry in (s["titleEnds"] ?? "").split(separator: "|") {
            let parts = entry.split(separator: "~", omittingEmptySubsequences: false).map(String.init)
            guard parts.count == 4, parts[0] == id, let dx = Double(parts[2]), let dy = Double(parts[3]) else { continue }
            return (parts[1], CGFloat(dx), CGFloat(dy))
        }
        return nil
    }

    /// The box and the 0-based block line holding this text, and how many lines the box has.
    static func line(_ w: BddWorld, containing text: String) throws -> (String, Int, Int) {
        var found: (String, Int, Int)?
        try waitState(w, "a line with \"\(text)\"") { s in
            for (box, ls) in Driver.lines(s) {
                if let i = ls.firstIndex(where: { $0.contains(text) }) { found = (box, i, ls.count); return true }
            }
            return false
        }
        return found!
    }

    static func line(_ w: BddWorld, task title: String) throws -> (String, Int, Int) {
        try line(w, containing: title)
    }

    /// One click in a box on block line `line` of `count` (lines taken as equal height between equal paddings): at the right
    /// end of the line (just right of its last character), or at its left (a task line's checkbox).
    static func clickInBox(_ w: BddWorld, box: String, line: Int, of count: Int, atEnd: Bool) throws {
        let app = try app(w)
        let el = element(app, "box:\(box)")
        try wait("the box \(box)") { el.exists }
        let f = el.frame
        #if os(macOS)
        // The Mac's box view has gutters around the box (`MacBoxView.gutterLeft` 20, `gutterTop` 10) that belong to the canvas:
        // a click there is a click on the page, not in the box. The text starts 7 below and 11 right of the box's corner.
        let left: CGFloat = 20, top: CGFloat = 10 + 6, bottom: CGFloat = 6
        #else
        let left: CGFloat = 0, top: CGFloat = 6, bottom: CGFloat = 6
        #endif
        let lineHeight = (f.height - top - bottom) / CGFloat(max(count, 1))
        let y = top + lineHeight * (CGFloat(line) + 0.5)
        clickAt(el, dx: atEnd ? f.width - 16 : left + 14, dy: y)
    }

    /// The open page's scroll view. `page-scroll` on the iPad; the Mac's canvas view carries that id but is not an
    /// accessibility element itself, so there it is the scroll view around the page's boxes (or its title).
    static func pageScroll(_ app: XCUIApplication) throws -> XCUIElement {
        let byId = element(app, "page-scroll")
        #if os(macOS)
        if byId.waitForExistence(timeout: 2) { return byId }
        let inside = NSPredicate(format: "identifier BEGINSWITH 'box:' OR identifier == 'page-title'")
        let around = app.scrollViews.containing(inside).firstMatch
        try wait("the page") { around.exists }
        return around
        #else
        try wait("the page") { byId.exists }
        return byId
        #endif
    }

    /// Where the sample picture ("Image page": bx-image's second and last block, 160 x 90) is drawn in its box element: its
    /// right edge from the element's left (the box's left padding, 11; the Mac's box view also has `MacBoxView.gutterLeft`, 20,
    /// left of the box), and its vertical middle from the element's bottom (the box's bottom padding, 7, plus half of 90).
    static var pictureRight: CGFloat {
        #if os(macOS)
        return 20 + 11 + 160
        #else
        return 11 + 160
        #endif
    }

    static let pictureMidFromBottom: CGFloat = 7 + 45

    /// The sample picture's box element and a point on the picture in it (80 px left of its right edge, level with its middle).
    /// `inPictureBox`: the picture in its picture box (a box whose only non-empty line is the picture), else in text.
    static func picture(_ w: BddWorld, inPictureBox: Bool) throws -> (XCUIElement, CGVector) {
        var found: String?
        try waitState(w, inPictureBox ? "a picture box" : "an image in the text") { s in
            found = Driver.lines(s).first { entry in
                let shown = entry.1.filter { !$0.isEmpty }
                guard shown.contains("[image]") else { return false }
                return inPictureBox ? shown == ["[image]"] : true
            }?.0
            return found != nil
        }
        let app = try app(w)
        let el = element(app, "box:\(found!)")
        try wait("the box with the image") { el.exists }
        return (el, CGVector(dx: pictureRight - 80, dy: el.frame.height - pictureMidFromBottom))
    }

    /// Right-click (Mac) or long press (iPad) at a point of an element: the picture's menu.
    static func secondaryClickAt(_ el: XCUIElement, _ at: CGVector) {
        let c = el.coordinate(withNormalizedOffset: .zero).withOffset(at)
        #if os(macOS)
        c.rightClick()
        #else
        c.press(forDuration: 0.8)
        #endif
    }

    // MARK: Navigation

    static func openNotebook(_ w: BddWorld, _ name: String) throws {
        let app = try app(w)
        let picker = element(app, "notebook-picker")
        try wait("the notebook picker") { picker.exists }
        if picker.label.contains(name) { return }
        click(picker)
        let item = labelled(app, name)
        try wait("the notebook \"\(name)\" in the picker") { item.exists && Driver.hittable(item) }
        click(item)
        try wait("the notebook \"\(name)\" to open") { picker.label.contains(name) }
    }

    static func openSection(_ w: BddWorld, _ name: String) throws {
        let app = try app(w)
        guard let id = Fixture.shared.sections[name] else { throw BddStepFailure(description: "no sample section \"\(name)\"") }
        let row = element(app, "section-row-\(id)")
        try wait("the section \"\(name)\"") { row.exists }
        if !hittable(row) {
            // Below the fold of a long tree (the iPad's pages fold under their sections): fold the open sections.
            for _ in 0..<4 {
                let fold = app.descendants(matching: .any).matching(NSPredicate(format: "label == 'Collapse'")).firstMatch
                if hittable(row) || !fold.exists { break }
                click(fold)
            }
        }
        try wait("the section \"\(name)\" on screen") { hittable(row) }
        click(row)
        w.section = id
    }

    static func openPage(_ w: BddWorld, _ title: String) throws {
        let app = try app(w)
        let row = pageRow(app, title)
        if !row.waitForExistence(timeout: 3), let id = Fixture.shared.pages[title], let section = Fixture.shared.pageSection[id],
           let name = Fixture.shared.sections.first(where: { $0.value == section })?.key {
            // Not listed: open its section first (a section click opens its last or first page, which may be this one).
            try openSection(w, name)
            if (try? state(w))?["title"] == title { return }
            if !row.waitForExistence(timeout: 3) {
                // The pages fold under their section in the tree (no pages panel): unfold it.
                let unfold = element(app, "section-row-\(section)").descendants(matching: .any).matching(NSPredicate(format: "label == 'Expand'")).firstMatch
                if unfold.exists { click(unfold) }
            }
        }
        try wait("the page \"\(title)\" in the page list") { row.exists && Driver.hittable(row) }
        click(row)
        try waitState(w, "the page \"\(title)\" to open") { $0["title"] == title }
    }

    static func createPage(_ w: BddWorld) throws {
        let app = try app(w)
        let add = element(app, "page-add")
        if add.exists && Driver.hittable(add) {
            click(add)
        } else {
            // No pages panel (a narrower window): the section row's menu has New page.
            let section = w.section ?? Fixture.shared.sections["Work"] ?? ""
            let row = element(app, "section-row-\(section)")
            try wait("the section row") { row.exists && Driver.hittable(row) }
            secondaryClick(row)
            let item = menuItem(app, "New page")
            try wait("New page in the section menu") { item.exists && Driver.hittable(item) }
            try waitStill(item)
            click(item)
        }
        try waitState(w, "the new page to open") { $0["title"] == "" && $0["saved"] != nil }
    }

    static func renameInList(_ w: BddWorld, _ old: String, to new: String) throws {
        let app = try app(w)
        let row = pageRow(app, old)
        try wait("the page \"\(old)\" in the page list") { row.exists && Driver.hittable(row) }
        secondaryClick(row)
        let item = menuItem(app, "Rename")
        try wait("Rename in the row menu") { item.exists && Driver.hittable(item) }
        try waitStill(item)
        click(item)
        let named = app.textFields.matching(NSPredicate(format: "value == %@", old)).firstMatch
        try wait("the rename field") { named.exists || app.textFields.firstMatch.exists }
        let field = named.exists ? named : app.textFields.firstMatch
        try waitForKeyboardFocus(app, field)
        field.typeKey("a", modifierFlags: .command)
        field.typeText(new + "\n")
        try wait("the page to be renamed \"\(new)\"") { pageRow(app, new).exists }
    }

    // MARK: Scrolling

    /// Where the open page's first box is on screen: it moves exactly as the page scrolls.
    static func scrollMark(_ w: BddWorld) throws -> CGFloat {
        let app = try app(w)
        let s = try state(w)
        // The first box that is drawn: the readout also lists the document's old default fragment ("default", no box view;
        // run 51788947488: "no box default on screen").
        let ids = Driver.lines(s).map(\.0)
        guard !ids.isEmpty else { throw BddStepFailure(description: "no box on the page") }
        guard let el = ids.lazy.map({ element(app, "box:\($0)") }).first(where: { $0.exists }) else {
            throw BddStepFailure(description: "none of the boxes \(ids.joined(separator: ", ")) is on screen")
        }
        return el.frame.minY
    }

    static func scrollIntoView(_ w: BddWorld, task title: String) throws {
        let app = try app(w)
        let (box, row, count) = try Driver.line(w, task: title)
        let el = element(app, "box:\(box)")
        try wait("the box \(box)") { el.exists }
        let scroll = try pageScroll(app)
        func lineY() -> CGFloat {
            let f = el.frame
            return f.minY + 6 + (f.height - 12) / CGFloat(max(count, 1)) * (CGFloat(row) + 0.5)
        }
        let window = app.windows.firstMatch.frame
        var tries = 0
        while lineY() > window.maxY - 120 || lineY() < scroll.frame.minY + 60 {
            tries += 1
            if tries > 40 { throw BddStepFailure(description: "task \"\(title)\" did not scroll into view (y \(Int(lineY())))") }
            #if os(macOS)
            scroll.scroll(byDeltaX: 0, deltaY: lineY() > window.maxY - 120 ? -300 : 300)
            #else
            let from = scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
            let dy: CGFloat = lineY() > window.maxY - 120 ? -300 : 300
            from.press(forDuration: 0.05, thenDragTo: from.withOffset(CGVector(dx: 0, dy: dy)))
            #endif
            // Let the scroll settle: the box's frame stops changing.
            try waitStill(el)
        }
    }

    // MARK: Layout

    static func resizer(_ app: XCUIApplication, _ which: String) throws -> XCUIElement {
        let id = which == "sidebar" ? "sidebar-resizer" : "pages-resizer"
        let el = element(app, id)
        try wait("the \(which) resizer") { el.exists }
        return el
    }

    /// The panel's width: the resizer's accessibility value. The Mac gives an adjustable element no text value (run
    /// 51788947488: it read ""), so there it is where the edge is on screen, from the window's left (the scenarios compare
    /// widths, before and after a drag or a restart; nothing left of the two panels changes meanwhile).
    static func width(_ app: XCUIApplication, _ el: XCUIElement) throws -> Double {
        if let n = el.value as? NSNumber { return n.doubleValue }
        let text = (el.value as? String) ?? ""
        if let n = Double(text.filter { $0.isNumber || $0 == "." }) { return n }
        #if os(macOS)
        let window = app.windows.firstMatch
        if window.exists, !el.frame.isEmpty { return Double(el.frame.midX - window.frame.minX) }
        #endif
        throw BddStepFailure(description: "no width on \(el.identifier) (value \(String(describing: el.value)))")
    }
}
