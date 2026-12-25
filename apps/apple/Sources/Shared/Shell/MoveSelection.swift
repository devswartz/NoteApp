/// Which pages a page row's "Move to…" moves: all the picked pages when this row is one of several picked (as a drag of it
/// would, `Shell.dragPayload`), else just this page. Pure, so the unit tests compile it on its own.
enum MoveSelection {
    static func pageIds(row: String, selection: [String]) -> [String] {
        selection.count > 1 && selection.contains(row) ? selection : [row]
    }
}
