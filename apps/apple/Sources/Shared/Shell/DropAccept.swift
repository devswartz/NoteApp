/// Whether a sidebar row takes the drag that is over it (the web's treeDnd.ts `accepts` and `dropProps`): a row that would
/// refuse the drop shows no mark and the pointer says "not allowed", so a refused drop never looks accepted until it is let
/// go. Pure, so the unit tests compile it on its own; `Shell.dropPlace` gathers the facts from the tree.
enum DropAccept {
    enum Drag: Equatable { case page, section }
    enum Over: Equatable { case page, section, notebook, favourite }
    /// `here`: the place under the pointer; `beside`: before or after the row instead (by the half the pointer is over).
    enum Verdict: Equatable { case here, beside, refused }

    /// - inside: the pointer is over the row's "inside" band (not before / after).
    /// - same: the row is the dragged one (or one of the dragged pages).
    /// - alreadyThere: pages over the section they are all in already.
    /// - nestsInside / nestsBeside: the dragged section may become a subsection of the row / a sibling of it (three levels, never under itself).
    static func verdict(drag: Drag, over: Over, inside: Bool, same: Bool, canEditTree: Bool,
                        alreadyThere: Bool = false, nestsInside: Bool = true, nestsBeside: Bool = true) -> Verdict {
        // Favourites live on this device: viewers pin and reorder them too. Only pages can be favourites.
        if over == .favourite { return drag == .page ? .here : .refused }
        guard canEditTree, !same else { return .refused }
        switch (drag, over) {
        case (.page, .page):
            return .here
        case (.page, .section):
            return alreadyThere ? .refused : .here
        case (.section, .section):
            // The middle of a section it cannot nest under: before or after it, when that is allowed (treeDnd.ts `canNestUnder`).
            if inside { return nestsInside ? .here : (nestsBeside ? .beside : .refused) }
            return nestsBeside ? .here : .refused
        case (.section, .notebook):
            return .here
        default:
            return .refused
        }
    }
}
