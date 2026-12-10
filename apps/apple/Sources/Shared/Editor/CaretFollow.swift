import CoreGraphics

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
}
