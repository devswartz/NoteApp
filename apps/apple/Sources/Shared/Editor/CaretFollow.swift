import CoreGraphics
import CoreText
import Foundation

/// What the page keeps in view while a box is edited (Mac `MacCanvasView.keepCaretVisible`, iPad/iPhone `PageScrollView`).
///
/// While a task line's title is typed in, the title has its own field and the box's text selection stays wherever it was
/// left (often the box's end, where opening the box put it). Every title keystroke draws the box again and asks the page to
/// keep "the caret" in view: following the box's selection then scrolled a long box to its bottom (Devon, Mac, 2026-12).
/// The focused title's field is what is typed in, so that is what is followed.
enum CaretFollow {
    /// The rect to keep in view (box coordinates): the focused task title's field, else the text caret.
    static func target(caret: CGRect, focusedTitle: CGRect?) -> CGRect {
        focusedTitle ?? caret
    }

    /// The scroll offset after the least move that shows `rect` in a viewport `height` tall at `offset` (as AppKit's
    /// `scrollToVisible` and UIKit's `scrollRectToVisible` move): unchanged when it is already in view.
    static func offset(_ offset: CGFloat, height: CGFloat, showing rect: CGRect) -> CGFloat {
        if rect.minY < offset { return rect.minY }
        if rect.maxY > offset + height { return min(rect.minY, rect.maxY - height) }
        return offset
    }

    /// Where the keyboard was when the page last followed it: the box, its selection (engine view offsets) and the focused
    /// task title, if any.
    struct Mark: Equatable {
        let box: String
        let anchor: UInt32
        let head: UInt32
        let title: String?
    }

    /// Whether a redraw of the box being edited follows the caret: only when the caret moved (typing, Enter, a click,
    /// arrows, undo) or another place took the keyboard (another box, a task title). A redraw that leaves the caret where it
    /// was (a task or checklist item ticked, a title renamed, the box laid out again) keeps the scroll: ticking a box far
    /// from the caret scrolled the page to the caret (Devon, Mac 1.99.615).
    static func follows(last: Mark?, now: Mark) -> Bool {
        last != now
    }
}

/// Where a click or tap in a task line's title puts the caret in its field. The title is drawn on one line (BoxRender's
/// task row) in the field's font, so the offset nearest the point is the one the field would pick: the first click lands
/// the caret there instead of selecting the whole title (Devon, Mac 1.99.615).
enum TitleCaret {
    /// The UTF-16 offset in `title` nearest `x` points right of the title's left edge, laid out with `attributes` (its
    /// font). Left of the title: 0; right of it: its end.
    ///
    /// `shown`: the width the row draws the title in. A longer title is drawn cut short with "…" (BoxRender's `taskRow`), and
    /// a click on that "…" is a click on the title's end: the letters under it are not the ones the click was aimed at (Mac BDD
    /// run 52293343381: " now" typed after such a click landed two letters before the end).
    static func offset(in title: String, attributes: [NSAttributedString.Key: Any], x: CGFloat, shown: CGFloat? = nil) -> Int {
        let length = (title as NSString).length
        guard length > 0, x > 0 else { return 0 }
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: title, attributes: attributes))
        let width = CGFloat(CTLineGetTypographicBounds(line, nil, nil, nil))
        if x >= width { return length }
        if let shown, width > shown {
            let dots = CTLineCreateWithAttributedString(NSAttributedString(string: "\u{2026}", attributes: attributes))
            if x >= shown - CGFloat(CTLineGetTypographicBounds(dots, nil, nil, nil)) { return length }
        }
        let i = CTLineGetStringIndexForPosition(line, CGPoint(x: x, y: 0))
        return i == kCFNotFound ? length : min(max(i, 0), length)
    }
}
