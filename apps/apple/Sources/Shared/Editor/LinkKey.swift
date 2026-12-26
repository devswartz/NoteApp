import Foundation

/// What Cmd+K does while a box has the keyboard (the web's `NoteEditor` key handler with `openLinkEditor`): with text
/// selected, or the caret in a link, it edits the link; with only a caret it opens the search palette, as it does
/// everywhere else in the app.
enum LinkKey {
    static func editsLink(hasSelection: Bool, caretInLink: Bool) -> Bool {
        hasSelection || caretInLink
    }
}
