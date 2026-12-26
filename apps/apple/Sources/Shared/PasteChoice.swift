import Foundation

/// What Paste takes when the clipboard holds both a picture (or a file) and text. The web pastes the files
/// (`NoteEditor.tsx` `handlePaste`); the Mac does so unless the text is rich (HTML or RTF: a copy from a word processor
/// or a spreadsheet carries a rendered picture of the same text, and the text is what is wanted). The iPhone and iPad
/// follow the Mac. Safari's Copy on a picture puts the picture's address beside it as plain text: the picture wins.
enum PasteChoice {
    static func takesMedia(hasMedia: Bool, html: String, hasRichText: Bool) -> Bool {
        hasMedia && html.isEmpty && !hasRichText
    }
}
