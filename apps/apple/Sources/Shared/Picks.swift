import Foundation
import NotiveloCore

// Word-style multi-selection of lines (src/editor/linePicks.ts) and block moves across boxes. The engine keeps the picks per
// box (`EditorSession.pick*`, docs/rewrite/status/notes/blockmove-core.md); this file combines the boxes of a page, in
// reading order, for Copy, Cut, Delete, Tab, Shift+Tab, Option-Shift-Up/Down and Escape.

/// A box as the pick operations see it (`BoxTextView` on iOS, `MacBoxView` on the Mac).
protocol PickBox: AnyObject {
    /// The box's engine session; nil while the box isn't open for editing.
    var pickSession: EditorSession? { get }
    /// The boxes of the same page that have a session, top to bottom (this one included).
    var pickPeers: [PickBox] { get }
    /// Run `work` on the session and draw the box again; `edits`: the work changes the text (the page gets an undo step).
    @discardableResult func pickRun(edits: Bool, _ work: (EditorSession) -> Bool) -> Bool
    /// The blocks of the picked lines taken out of this box (`EditorSession.takePicks`); one undo step. Nil: nothing picked.
    func takePicks() -> BlockSlice?
    /// Undo this box's newest change: a block taken for a drop that was then refused.
    func undoEdit()
}

/// Blocks taken out of the boxes that held picks, for one drop.
struct TakenPicks {
    /// The boxes the blocks came from, in the order they were taken (reading order).
    let boxes: [PickBox]
    /// All their blocks as one slice (`mergeBlockSlices`).
    let slice: BlockSlice
}

enum PagePicks {
    private static func hasPicks(_ box: PickBox) -> Bool { (box.pickSession?.pickCount() ?? 0) > 0 }

    /// Is anything on the page picked?
    static func active(_ box: PickBox) -> Bool { box.pickPeers.contains { hasPicks($0) } }

    /// Does any box of the page other than `target` hold picks?
    static func picked(_ box: PickBox, besides target: PickBox) -> Bool {
        box.pickPeers.contains { $0 !== target && hasPicks($0) }
    }

    /// Take the picked blocks out of every box except `target` (one undo step in each) and join them for one drop. Nil: nothing
    /// was taken; a failed join puts everything back.
    static func takeAll(_ box: PickBox, except target: PickBox) -> TakenPicks? {
        var boxes: [PickBox] = []
        var slices: [BlockSlice] = []
        for b in box.pickPeers where b !== target && hasPicks(b) {
            if let s = b.takePicks() {
                boxes.append(b)
                slices.append(s)
            }
        }
        guard let first = slices.first else { return nil }
        if slices.count == 1 { return TakenPicks(boxes: boxes, slice: first) }
        do {
            return TakenPicks(boxes: boxes, slice: try mergeBlockSlices(slices: slices))
        } catch {
            for b in boxes.reversed() { b.undoEdit() }
            return nil
        }
    }

    /// After a block or picks went from boxes into `target`: make the take(s) and the insert one undo step of the page
    /// (`LivePage.linkUndoSteps`, sessions in the order of the edits). Call only after the insert worked.
    static func linkMove(_ host: PageEditHost?, from sources: [PickBox], into target: PickBox) {
        let sessions = (sources + [target]).compactMap { $0.pickSession }
        guard sessions.count >= 2 else { return }
        host?.boxCall({ page in _ = page.linkUndoSteps(sessions: sessions) }, { _ in PageHistory.shared.refresh() })
    }

    /// The boxes the operations act on: those with picks, and this one (its own selection counts as a pick once anything is picked).
    private static func participants(_ box: PickBox) -> [PickBox] {
        box.pickPeers.filter { hasPicks($0) || $0 === box }
    }

    /// A plain click or Escape: drop every pick of the page.
    static func clearAll(_ box: PickBox, collapse: Bool = false) {
        for b in box.pickPeers where hasPicks(b) {
            b.pickRun(edits: false) { s in
                s.pickClear(collapse: collapse)
                return true
            }
        }
    }

    /// The picked text of every box, in document order: what Copy puts on the pasteboard. Nil when nothing is picked.
    static func copy(_ box: PickBox) -> ClipboardData? {
        guard active(box) else { return nil }
        let parts = participants(box).compactMap { $0.pickSession?.pickCopy() }.filter { !$0.html.isEmpty || !$0.text.isEmpty }
        if parts.isEmpty { return nil }
        return ClipboardData(html: parts.map { $0.html }.joined(), text: parts.map { $0.text }.joined(separator: "\n"))
    }

    /// Cut: the combined copy, then delete the picked text in each box. Nil when nothing is picked.
    static func cut(_ box: PickBox) -> ClipboardData? {
        guard let data = copy(box) else { return nil }
        for b in participants(box) { b.pickRun(edits: true) { s in s.pickDelete() } }
        PageHistory.shared.refresh()
        return data
    }

    /// Backspace, Delete, Tab, Shift+Tab, Option-Shift-Up/Down and Escape while something is picked. False: not a pick key.
    static func handle(_ chord: String, in box: PickBox) -> Bool {
        guard active(box) else { return false }
        let parts = participants(box)
        switch chord {
        case "Backspace", "Delete":
            for b in parts { b.pickRun(edits: true) { s in s.pickDelete() } }
        case "Tab":
            for b in parts { b.pickRun(edits: true) { s in s.pickIndent() } }
        case "Shift+Tab":
            for b in parts { b.pickRun(edits: true) { s in s.pickOutdent() } }
        case "Alt+Shift+ArrowUp":
            for b in parts { b.pickRun(edits: true) { s in s.pickMove(up: true) } }
        case "Alt+Shift+ArrowDown":
            for b in parts { b.pickRun(edits: true) { s in s.pickMove(up: false) } }
        case "Escape":
            clearAll(box, collapse: true)
        default:
            return false
        }
        PageHistory.shared.refresh()
        return true
    }

    /// A Ctrl/Cmd-click on a line without a drag: it joins the picks, or leaves them (a second click on a picked line).
    static func toggleLine(_ box: PickBox, at offset: Int) {
        box.pickRun(edits: false) { s in s.pickToggleLine(offset: UInt32(offset)) }
    }

    /// A Ctrl/Cmd press that starts the next selection: what was selected so far is kept as a pick.
    static func commit(_ box: PickBox, at offset: Int) {
        box.pickRun(edits: false) { s in
            s.pickClick(offset: UInt32(offset))
            return true
        }
    }

    /// A Ctrl/Cmd double-click on a word, as a pick (the word around `offset` in `text`).
    static func addWord(_ box: PickBox, at offset: Int, in text: NSString) {
        let word = wordRange(in: text, at: offset)
        guard word.length > 0 else { return }
        box.pickRun(edits: false) { s in s.pickAdd(from: UInt32(word.location), to: UInt32(NSMaxRange(word))) }
    }

    /// The letters and digits run around `offset` (the character before it when the offset is at a word's end).
    static func wordRange(in text: NSString, at offset: Int) -> NSRange {
        let n = text.length
        func isWord(_ i: Int) -> Bool {
            guard i >= 0, i < n, let u = UnicodeScalar(text.character(at: i)) else { return false }
            return CharacterSet.alphanumerics.contains(u)
        }
        var at = min(max(offset, 0), n)
        if !isWord(at) && isWord(at - 1) { at -= 1 }
        guard isWord(at) else { return NSRange(location: at, length: 0) }
        var lo = at, hi = at
        while isWord(lo - 1) { lo -= 1 }
        while isWord(hi) { hi += 1 }
        return NSRange(location: lo, length: hi - lo)
    }

    /// The blocks to draw as picked in a box: the picks only (the live selection draws as a selection).
    static func ranges(_ box: PickBox) -> [(lo: Int, hi: Int)] {
        (box.pickSession?.picks() ?? []).map { (lo: Int(min($0.anchor, $0.head)), hi: Int(max($0.anchor, $0.head))) }
    }
}
