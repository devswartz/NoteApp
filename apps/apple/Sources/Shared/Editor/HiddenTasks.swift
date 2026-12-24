import Foundation

/// "Show completed tasks" off for a page: a completed task line is hidden with everything under it, unless an open task is
/// somewhere under it: an open task is never hidden (the web's hideDoneTasks.ts, the same on every app).
enum HiddenTasks {
    /// Is there an open task anywhere under these blocks? `isOpen`: false also for a task not known here.
    static func openTask<Node>(under nodes: [Node], children: (Node) -> [Node], taskId: (Node) -> String?, isOpen: (String) -> Bool) -> Bool {
        nodes.contains { n in
            if let id = taskId(n), isOpen(id) { return true }
            return openTask(under: children(n), children: children, taskId: taskId, isOpen: isOpen)
        }
    }
}
