import Foundation
import NotiveloCore

/// `BoxTextView.command(_:_:)` is the whole of the shell's view of the box; undo is the page's (`PageHistory`).
extension BoxTextView: EditorTarget {
    func selectionClipboard() -> ClipboardData? {
        guard let c = PagePicks.copy(self) ?? editor?.session.copy(),
              !c.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return c
    }

    func currentTaskId() -> String? { editor.flatMap { CurrentTask.of($0.session) } }

    func pasteTaskClipboard() -> Bool { pasteTaskClip() }
}
extension BoxTextView: PickBox {}
