import Foundation

/// `BoxTextView.command(_:_:)` is the whole of the shell's view of the box; undo is the page's (`PageHistory`).
extension BoxTextView: EditorTarget {}
extension BoxTextView: PickBox {}
