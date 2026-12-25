/// Drag to reorder notebooks in the notebook dropdown (the web's `moveNotebook` in `treeDnd.ts`): a notebook goes before or
/// after another of the open workspace. Pure, so the unit tests compile it on its own.
enum NotebookReorder {
    /// A notebook row has two halves: the top one drops before it, the bottom one after it.
    static func after(_ y: Double, height: Double) -> Bool { y >= height / 2 }

    /// The place the drop gives `dragged` among the other notebooks of `order` (0 first), or nil when nothing would change
    /// (onto itself, back where it was, a notebook that is not in the list: one of another workspace).
    static func index(order: [String], dragged: String, target: String, after: Bool) -> Int? {
        guard dragged != target, order.contains(dragged) else { return nil }
        var others = order.filter { $0 != dragged }
        guard let at = others.firstIndex(of: target) else { return nil }
        let to = after ? at + 1 : at
        others.insert(dragged, at: to)
        return others == order ? nil : to
    }
}
