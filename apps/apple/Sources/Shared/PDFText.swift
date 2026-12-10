import Foundation
import PDFKit

// Save as PDF and Print keep the page's text as text (PARITY rows 126, 127): selectable and searchable. The canvas draws its text
// through CoreText into the PDF context, which keeps it as text; `carries` checks that the finished PDF really has the page's
// words (a PDF made from a bitmap has none), and the iPad and iPhone canvas draws the views itself when it does not.

enum PDFText {
    /// How many letters `s` has (punctuation, spaces and the object marker of images and tasks do not count).
    static func letters(_ s: String) -> Int {
        s.unicodeScalars.reduce(0) { $0 + (CharacterSet.letters.contains($1) ? 1 : 0) }
    }

    /// Whether the PDF has at least half of the letters of `text` as extractable text. True for a page with no text.
    static func carries(_ data: Data, text: String) -> Bool {
        let want = letters(text)
        guard want > 0 else { return true }
        guard let document = PDFDocument(data: data) else { return false }
        return letters(document.string ?? "") * 2 >= want
    }
}
