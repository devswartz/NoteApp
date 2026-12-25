/// The words of deleting a page that has open tasks (the web's `moveToTrash`, src/lib/trash.ts): the count in the question and
/// the toast afterwards. The sentences come from the string catalog (deletePage.*) and are passed in, so this is pure and the
/// unit tests compile it on its own.
enum DeletePageRules {
    /// The catalog's deletePage.* strings.
    struct Words {
        let openTaskOne: String
        let openTasks: (Int) -> String
        let taskOne: String
        let tasks: (Int) -> String
        let moved: String
        let movedWith: (String) -> String
        let withTasks: (String) -> String
        let kept: (String) -> String
    }

    /// "1 open task" / "3 open tasks".
    static func count(_ n: Int, one: String, many: (Int) -> String) -> String { n == 1 ? one : many(n) }

    /// The toast: "Moved to Trash." with what went along (`tasks`) and what stayed (`kept`), joined as the web does.
    static func toast(tasks: Int, kept: Int, _ w: Words) -> String {
        var bits: [String] = []
        if tasks > 0 { bits.append(w.withTasks(count(tasks, one: w.taskOne, many: w.tasks))) }
        if kept > 0 { bits.append(w.kept(count(kept, one: w.openTaskOne, many: w.openTasks))) }
        return bits.isEmpty ? w.moved : w.movedWith(bits.joined(separator: "; "))
    }
}
