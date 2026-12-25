import XCTest

/// Paste with a picture and text on the clipboard (`PasteChoice`, compiled into this bundle on its own).
final class PasteChoiceTests: XCTestCase {
    func testAPictureBesidePlainTextIsPasted() {
        // Safari's Copy on a picture: the picture and its address.
        XCTAssertTrue(PasteChoice.takesMedia(hasMedia: true, html: "", hasRichText: false))
    }

    func testRichTextWinsOverItsRenderedPicture() {
        XCTAssertFalse(PasteChoice.takesMedia(hasMedia: true, html: "<p>Cells</p>", hasRichText: false))
        XCTAssertFalse(PasteChoice.takesMedia(hasMedia: true, html: "", hasRichText: true))
    }

    func testTextAloneIsText() {
        XCTAssertFalse(PasteChoice.takesMedia(hasMedia: false, html: "", hasRichText: false))
        XCTAssertFalse(PasteChoice.takesMedia(hasMedia: false, html: "<b>x</b>", hasRichText: false))
    }
}
