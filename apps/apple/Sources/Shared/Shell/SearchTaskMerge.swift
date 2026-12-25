import Foundation

/// The palette's task hits (the web's `CommandPalette.tsx`): the device's title matches, then what the server found, each
/// task once (the device's copy wins: a tick may not have been sent yet), open tasks first, eight at most. A server hit
/// the device does not hold (an old completed task, one matched by its description before the list was read) is kept.
enum SearchTaskMerge {
    static let limit = 8

    static func merge<T>(local: [T], remote: [T], id: (T) -> String, done: (T) -> Bool, limit: Int = SearchTaskMerge.limit) -> [T] {
        var seen = Set<String>()
        var found: [T] = []
        for t in local + remote where seen.insert(id(t)).inserted { found.append(t) }
        // Open first; the order found is kept within each (a stable split, as the web's sort).
        return Array((found.filter { !done($0) } + found.filter { done($0) }).prefix(limit))
    }
}
