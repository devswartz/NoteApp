/// Which pages a page row's "Move to…" moves: all the picked pages when this row is one of several picked (as a drag of it
/// would, `Shell.dragPayload`), else just this page. Pure, so the unit tests compile it on its own.
enum MoveSelection {
    static func pageIds(row: String, selection: [String]) -> [String] {
        selection.count > 1 && selection.contains(row) ? selection : [row]
    }

    /// The section the panes stay on when pages are moved (a drag, "Move to…", several picked pages): the one the open page
    /// came from, when it is one of them and goes to another section (the user is organising that one, the page stays open).
    /// Nil: nothing to hold. The web's `pinIfOpenMoved`.
    static func keptSection(open: String?, moved: [String], from: String?, to: String?) -> String? {
        guard let open, moved.contains(open), let from, let to, from != to else { return nil }
        return from
    }
}
