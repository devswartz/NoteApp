import Foundation
import NotiveloCore
import CoreGraphics
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// The box being edited, as the shell sees it (ribbon, menus, comments). iPad/iPhone: `BoxTextView`; the Mac's
/// TextKit 2 box view conforms to it too (docs/rewrite/status/apple.md, M6 part 2).
protocol EditorTarget: AnyObject {
    /// An engine command (`EditorSession.command`, EDITOR.md 4); false when it was not applied.
    @discardableResult func command(_ name: String, _ argsJSON: String) -> Bool
    /// The table the caret is in (header row, can merge, can split), nil outside a table.
    func tableState() -> TableState?
    /// The language of the code block at the caret ("" = auto-detect), nil outside code blocks.
    func codeLanguage() -> String?
    /// The languages a code block can have (the web's list and order, Auto-detect first).
    func codeLanguages() -> [CodeLanguage]
    /// The width in points of each column of the caret's table (0 = none set), nil outside tables.
    func columnWidths() -> [Double]?
    /// Typed text at the caret, as if from the keyboard (input rules and menus apply).
    func typeText(_ s: String)
    /// One Backspace key press.
    func backspaceKey()
    /// The picked or selected text as a copy would put it on the pasteboard (HTML and plain); nil with nothing selected.
    /// "Print selection" prints it.
    func selectionClipboard() -> ClipboardData?
    /// The Task menu's "current task": the task line whose title has the keyboard, else the task the caret is in (`CurrentTask`).
    func currentTaskId() -> String?
    /// The Task menu's "Paste task" at the caret (the box's Cmd+V of a task clipboard); false: nothing to paste.
    @discardableResult func pasteTaskClipboard() -> Bool
    /// The marks and block at the selection (the ribbon's pressed states); nil when there is no editor.
    func activeState() -> ViewActive?
}

extension EditorTarget {
    /// The ribbon's "Link to page": types `[[`, which opens the page menu at the caret (the web inserts the same text).
    func startPageLink() { typeText("[[") }

    /// The ribbon's "Divider": opens the slash menu with a typed "/" and picks Divider, so the rule goes in as it does from
    /// the slash menu. When the slash menu would not open here (the caret is inside a word), the typed "/" is taken back.
    @discardableResult func insertDivider() -> Bool {
        typeText("/")
        if command("pickSlash", "{\"title\":\"Divider\"}") { return true }
        backspaceKey()
        return false
    }
}

/// What the renderers read about the signed-in person and the open comment threads (set by the shell).
enum EditorMarks {
    /// Mention ids that are the signed-in person (drawn yellow, as "yourself").
    static var selfMentionIds: Set<String> = []
    /// Comment threads that are resolved (their text is drawn plain) and the one open in the comments panel (drawn stronger).
    static var resolvedThreads: Set<String> = []
    static var activeThread: String?
}

/// The size of the main screen (the phone's bottom sheet is 55 % of it).
var mainScreenSize: CGSize {
    #if canImport(UIKit)
    return UIScreen.main.bounds.size
    #else
    return NSScreen.main?.frame.size ?? CGSize(width: 1440, height: 900)
    #endif
}
