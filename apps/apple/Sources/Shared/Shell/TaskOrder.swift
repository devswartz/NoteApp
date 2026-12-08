import NotiveloCore
import Observation
import SwiftUI
#if os(macOS)
import AppKit
#endif

// Manual order in the Tasks lists (the web's design, same release): a grip at the left of each row drags it up or down
// inside its group (docs/design/drag-drop-rules.md style: 6 pt slop, the pointer's y alone picks the gap, one accent line
// with a ring at its start, dropping in place does nothing, Esc cancels); Option+↑/↓ and the row menu's Move up / Move down
// move one place. Any move switches the view's sort to "Manual".
// - The order is a list of task ids: within each group rows follow it, tasks not in it come after in due-date order.
// - A saved view keeps it in its query (`order`, at most 1500 ids, with sort "manual"), saved at once when this person may
//   change the view; otherwise it stays on this device, keyed by the view's id.
// - The built-in lists keep it on this device, keyed by workspace and list, with a "manual is on" flag; picking another sort
//   turns the flag off and keeps the order.

@Observable
final class TaskOrder {
    static let shared = TaskOrder()
    /// The most ids a stored order keeps (as the server).
    static let limit = 1500
    private static let ordersKey = "noteapp.taskOrder"
    private static let manualKey = "noteapp.taskOrderManual"

    private(set) var orders: [String: [String]]
    private(set) var manual: Set<String>

    private init() {
        let d = UserDefaults.standard
        orders = (d.dictionary(forKey: Self.ordersKey) as? [String: [String]]) ?? [:]
        manual = Set(d.stringArray(forKey: Self.manualKey) ?? [])
    }

    private func set(_ key: String, order: [String]?, on: Bool) {
        if let order { orders[key] = Array(order.prefix(Self.limit)) }
        if on { manual.insert(key) } else { manual.remove(key) }
        let d = UserDefaults.standard
        d.set(orders, forKey: Self.ordersKey)
        d.set(Array(manual), forKey: Self.manualKey)
    }

    // MARK: Arranging

    /// `list` in `order`: the tasks in it first, by their place; the rest after, by due date.
    static func arrange(_ list: [CoreTask], _ order: [String]) -> [CoreTask] {
        guard !order.isEmpty else { return TaskViewState.sorted(list, by: .due) }
        var rank: [String: Int] = [:]
        for (i, id) in order.enumerated() where rank[id] == nil { rank[id] = i }
        let placed = list.filter { rank[$0.id] != nil }.sorted { (rank[$0.id] ?? 0) < (rank[$1.id] ?? 0) }
        return placed + TaskViewState.sorted(list.filter { rank[$0.id] == nil }, by: .due)
    }

    /// The groups with their rows in manual order, when Manual is on for `list` (the lists other than All tasks; All tasks
    /// sorts through `TaskViewState.grouped`).
    func arranged(_ blocks: [TaskBlock], list: Shell.TaskList, _ shell: Shell, _ session: SessionModel) -> [TaskBlock] {
        guard isOn(list, shell, session) else { return blocks }
        let o = order(for: list, shell, session)
        return blocks.map { b in
            var b = b
            b.tasks = Self.arrange(b.tasks, o)
            return b
        }
    }

    // MARK: Where it is kept

    private func baseKey(_ list: Shell.TaskList, _ session: SessionModel) -> String { "ws:\(session.workspaceId ?? "-"):\(list.rawValue)" }
    private static func viewKey(_ id: String) -> String { "view:\(id)" }

    /// The order and flag kept on this device for a saved view this person can't change.
    func deviceView(_ id: String) -> (order: [String], on: Bool)? {
        let k = Self.viewKey(id)
        guard let o = orders[k] else { return nil }
        return (o, manual.contains(k))
    }

    func setDeviceView(_ id: String, order: [String], on: Bool) { set(Self.viewKey(id), order: order, on: on) }

    private func openedView(_ list: Shell.TaskList, _ shell: Shell) -> TaskViewInfo? {
        list == .all ? shell.views.view(shell.views.openedId) : nil
    }

    /// Manual is the list's sort.
    func isOn(_ list: Shell.TaskList, _ shell: Shell, _ session: SessionModel) -> Bool {
        if list == .all { return shell.tv.sort == .manual }
        return manual.contains(baseKey(list, session))
    }

    /// The list's order (an opened saved view's, else this device's for the list).
    func order(for list: Shell.TaskList, _ shell: Shell, _ session: SessionModel) -> [String] {
        if openedView(list, shell) != nil { return shell.tv.order }
        return orders[baseKey(list, session)] ?? []
    }

    /// The sort the list's Sort menu ticks.
    func sort(_ list: Shell.TaskList, _ shell: Shell, _ session: SessionModel) -> TaskSort {
        if list == .all { return shell.tv.sort }
        return isOn(list, shell, session) ? .manual : .due
    }

    /// The Sort menu's choices: All tasks has every sort; the other lists keep their day order or go Manual.
    static func choices(_ list: Shell.TaskList) -> [TaskSort] { list == .all ? TaskSort.allCases : [.due, .manual] }

    /// A sort picked in the Sort menu: another sort turns Manual off (the order is kept).
    func pick(_ sort: TaskSort, list: Shell.TaskList, _ shell: Shell, _ session: SessionModel) {
        if list == .all { shell.tv.sort = sort }
        if let v = openedView(list, shell) {
            if !shell.views.canManage(v, session) { set(Self.viewKey(v.id), order: nil, on: sort == .manual) }
        } else {
            set(baseKey(list, session), order: nil, on: sort == .manual)
        }
    }

    /// All tasks opened without a saved view: Manual comes back if it was on.
    func restore(_ list: Shell.TaskList, _ shell: Shell, _ session: SessionModel) {
        guard list == .all, shell.views.openedId == nil, manual.contains(baseKey(.all, session)), shell.tv.sort != .manual else { return }
        shell.tv.sort = .manual
    }

    // MARK: Moving

    /// The rows of each group as shown, after a move: kept as the list's order (with the ids it had that aren't shown now
    /// after them), and the sort becomes Manual.
    func commit(_ groups: [[String]], list: Shell.TaskList, _ shell: Shell, _ session: SessionModel) {
        let shown = groups.flatMap { $0 }
        let seen = Set(shown)
        let new = Array((shown + order(for: list, shell, session).filter { !seen.contains($0) }).prefix(Self.limit))
        if let v = openedView(list, shell) {
            shell.tv.order = new
            shell.tv.sort = .manual
            shell.views.saveOrder(v, new, shell, session)
            return
        }
        if list == .all { shell.tv.sort = .manual }
        set(baseKey(list, session), order: new, on: true)
    }

    /// Move `id` to the gap `gap` (0 … count) of its group; nothing when that is where it is.
    func move(_ id: String, toGap gap: Int, in groups: [[String]], list: Shell.TaskList, _ shell: Shell, _ session: SessionModel) {
        guard let gi = groups.firstIndex(where: { $0.contains(id) }), let i = groups[gi].firstIndex(of: id) else { return }
        guard gap != i, gap != i + 1 else { return }
        var g = groups
        g[gi].remove(at: i)
        g[gi].insert(id, at: gap > i ? gap - 1 : gap)
        commit(g, list: list, shell, session)
    }

    /// Move `id` one place up (-1) or down (+1) in its group; false at the group's edge.
    @discardableResult
    func step(_ id: String, by delta: Int, in groups: [[String]], list: Shell.TaskList, _ shell: Shell, _ session: SessionModel) -> Bool {
        guard let gi = groups.firstIndex(where: { $0.contains(id) }), let i = groups[gi].firstIndex(of: id) else { return false }
        let j = i + delta
        guard j >= 0, j < groups[gi].count else { return false }
        move(id, toGap: delta > 0 ? j + 1 : j, in: groups, list: list, shell, session)
        return true
    }
}

// MARK: The drag

/// Row frames in a task list's coordinate space (for picking the gap under the pointer).
struct TaskRowFrames: PreferenceKey {
    static let defaultValue: [String: CGRect] = [:]
    static func reduce(value: inout [String: CGRect], nextValue: () -> [String: CGRect]) {
        value.merge(nextValue(), uniquingKeysWith: { _, b in b })
    }
}

/// The drag of one row: its group and the gap the pointer picks.
struct TaskRowDrag: Equatable {
    let id: String
    let group: Int
    var gap: Int?
    var cancelled = false
}

/// The indicator: one accent line (2 pt) with a small ring at its start, at the gap.
struct TaskDropLine: View {
    let rect: CGRect
    let color: Color

    var body: some View {
        HStack(spacing: 0) {
            Circle().stroke(color, lineWidth: 2).frame(width: 8, height: 8)
            Rectangle().fill(color).frame(height: 2)
        }
        .frame(width: max(rect.width, 8), height: 8)
        .offset(x: rect.minX - 4, y: rect.minY - 4)
        .allowsHitTesting(false)
    }
}

/// Esc during a drag (Mac): cancels it.
final class TaskDragEscape {
    #if os(macOS)
    private var monitor: Any?
    #endif

    func start(_ onEscape: @escaping () -> Void) {
        #if os(macOS)
        stop()
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            guard event.keyCode == 53 else { return event }
            onEscape()
            return nil
        }
        #endif
    }

    func stop() {
        #if os(macOS)
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        #endif
    }
}
