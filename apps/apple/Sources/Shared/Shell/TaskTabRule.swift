import Foundation

/// Tab on rows of a task list: the task they become subtasks of (the web's `parentRowAbove`, taskViews.ts; the same on
/// every app).
enum TaskTabRule {
    /// `rows`: the rows on screen with a row of their own, top to bottom. The nearest one above the first picked row
    /// that can take them. Passed over: the picked rows themselves; a subtask with its own row (`parentOf` is not nil:
    /// its parent may be a finished task the list doesn't show, and the tasks would go out of sight under it); a task
    /// ticked a moment ago that is about to leave the list (`leaving`). Nil: there is none above.
    static func parentAbove(rows: [String], picked: Set<String>, parentOf: (String) -> String?, leaving: (String) -> Bool = { _ in false }) -> String? {
        guard let first = rows.firstIndex(where: { picked.contains($0) }) else { return nil }
        return rows[..<first].last { !picked.contains($0) && parentOf($0) == nil && !leaving($0) }
    }

    /// The fold states after a task went under `parent`: its subtasks show, so the task stays in sight. `flipped` holds
    /// the parents whose fold differs from `all` ("Show subtasks": every parent open).
    static func unfolded(_ flipped: Set<String>, parent: String, all: Bool) -> Set<String> {
        var out = flipped
        if all { out.remove(parent) } else { out.insert(parent) }
        return out
    }
}
