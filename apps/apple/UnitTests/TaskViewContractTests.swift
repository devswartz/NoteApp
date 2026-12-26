import XCTest

/// The shared task-view cases (tests/contracts/task-views.json, see its README): this app must list, group, order and count
/// as the web does. They run on the app's own rules (`TaskRules`, `ViewQuery`), compiled into this bundle on their own.
final class TaskViewContractTests: XCTestCase {
    private typealias Object = [String: Any]

    func testEverySharedCaseMatchesTheWeb() throws { try runCases(locked: false) }

    /// The web lists, groups and counts a locked page's tasks like any others (the core has already taken their words out).
    func testTasksOnLockedPagesAreListedAndCountedAlike() throws { try runCases(locked: true) }

    /// The web keeps a task ticked a moment ago in its open list (`visibleOpen`: open, or lingering), in its place.
    func testATaskTickedAMomentAgoStaysAmongTheOpenOnes() {
        let tasks = ["a", "b", "c"].map { ContractTask(["id": $0, "assigneeId": "me", "status": $0 == "a" ? "open" : "done"], locked: false) }
        var rules = TaskRules<ContractTask>(me: "me", isDone: { $0.done }, createdBy: { _ in nil }, completedBy: { _ in nil }, teamId: { _ in nil })
        XCTAssertEqual(rules.starting(.my, tasks).map(\.id), ["a"])
        rules.lingers = { $0.id == "b" }
        XCTAssertEqual(rules.starting(.my, tasks).map(\.id), ["a", "b"])
        XCTAssertEqual(rules.count(.all, tasks), 2)
        XCTAssertEqual(TaskLinger.seconds, 1.4)
        XCTAssertEqual(TaskLinger.opacity, 0.55)
    }

    private func runCases(locked: Bool) throws {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "task-views", withExtension: "json"), "task-views.json is not in the test bundle")
        let file = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? Object)
        let world = try XCTUnwrap(file["world"] as? Object)
        let defaults = try XCTUnwrap(file["taskDefaults"] as? Object)
        let cases = try XCTUnwrap(file["cases"] as? [Object])
        XCTAssertFalse(cases.isEmpty, "task-views.json has no cases")

        var ran = 0
        // An undecided case is the web's and the server's only.
        for c in cases where c["undecided"] == nil {
            let id = try XCTUnwrap(c["id"] as? String)
            let expected = try Self.expected(c, id)
            let actual = try Self.answer(c, id, world, defaults, locked: locked)
            if (c["differs"] as? Object)?["apple"] != nil {
                XCTAssertNotEqual(expected, actual, "Apple matches the web now: take \"differs.apple\" out of \(id).")
            } else if expected != actual {
                XCTFail("\(id)\nThe web:\n\(expected)\n\nApple:\n\(actual)")
            }
            ran += 1
        }
        XCTAssertGreaterThan(ran, 0, "no case ran")
        print("shared task-view cases run: \(ran) of \(cases.count)")
    }

    // MARK: Both answers as text

    private static func text(_ today: String, _ groups: [(String, [String])], _ completed: [String]?, _ mine: [String], _ counts: [Int]) -> String {
        func ids(_ list: [String]) -> String { list.joined(separator: ", ") }
        let names = ["today", "upcoming", "my", "left", "done today", "streak"]
        var lines = ["day " + today]
        lines += groups.map { $0.0 + ": " + ids($0.1) }
        lines.append("completed " + (completed.map { ids($0) } ?? "not shown"))
        lines.append("mine " + ids(mine))
        lines.append(zip(names, counts).map { "\($0.0) \($0.1)" }.joined(separator: ", "))
        return lines.joined(separator: "\n")
    }

    private static func expected(_ c: Object, _ id: String) throws -> String {
        let e = try XCTUnwrap(c["expect"] as? Object, id)
        let counts = try XCTUnwrap(e["counts"] as? [String: Int], id)
        let groups = try XCTUnwrap(e["groups"] as? [Object], id).map { g in
            (try XCTUnwrap(g["key"] as? String, id), try XCTUnwrap(g["ids"] as? [String], id))
        }
        return text(try XCTUnwrap(e["today"] as? String, id), groups, e["completed"] as? [String], try XCTUnwrap(e["mine"] as? [String], id),
                    try ["today", "upcoming", "my", "left", "doneToday", "streak"].map { try XCTUnwrap(counts[$0], id) })
    }

    /// What the app shows for a case, put together as the task views do (`TaskViewModel`, `TaskBuckets`).
    private static func answer(_ c: Object, _ id: String, _ world: Object, _ defaults: Object, locked: Bool) throws -> String {
        let now = try XCTUnwrap(TaskClock.instant(try XCTUnwrap(c["now"] as? String, id)), id)
        let zone = try XCTUnwrap(TimeZone(identifier: try XCTUnwrap(c["zone"] as? String, id)), id)
        let view = try JSONSerialization.data(withJSONObject: try XCTUnwrap(c["view"] as? Object, id))
        let q = ViewQuery(json: String(decoding: view, as: UTF8.self))
        let tasks = try XCTUnwrap(c["tasks"] as? [Object], id).map { ContractTask(defaults.merging($0) { _, own in own }, locked: locked) }
        let rules = Self.rules(world, TaskClock(now: now, zone: zone))

        let blocks = rules.blocks(q, rules.filter(rules.starting(q.base, tasks), q))
        let completed = q.showCompleted || q.status != .open ? rules.completed(q, tasks).map(\.id) : nil
        let progress = rules.progress(tasks)
        return text(rules.clock.today, blocks.map { (name($0, q.group), $0.tasks.map(\.id)) }, completed, rules.starting(.my, tasks).map(\.id),
                    [rules.count(.today, tasks), rules.count(.upcoming, tasks), rules.count(.my, tasks), progress.left, progress.doneToday, progress.streak])
    }

    /// The group's name as the cases write it.
    private static func name(_ block: TaskBlockOf<ContractTask>, _ group: TaskGrouping) -> String {
        if group == .none { return "all" }
        if block.overdue { return "overdue" }
        if group == .place { return (block.workspace ?? "") + " / " + block.title }
        if block.key.hasPrefix("~") { return "none" }
        return group == .due || group == .priority ? block.key : block.title
    }

    // MARK: The cases' world

    private static func rules(_ world: Object, _ clock: TaskClock) -> TaskRules<ContractTask> {
        func list(_ key: String) -> [Object] { world[key] as? [Object] ?? [] }
        func text(_ o: Object, _ key: String) -> String { o[key] as? String ?? "" }
        let workspaces = list("workspaces").map { (id: text($0, "id"), name: text($0, "name")) }
        // As the app holds them: workspace by workspace, a workspace's teams by position (the server's order).
        func each(_ key: String) -> [Object] { workspaces.flatMap { ws in list(key).filter { text($0, "workspaceId") == ws.id } } }
        let position: (Object) -> Double = { ($0["position"] as? NSNumber)?.doubleValue ?? 0 }
        let teams = workspaces.flatMap { ws in
            list("teams").filter { text($0, "workspaceId") == ws.id }.sorted { (position($0), text($0, "name")) < (position($1), text($1, "name")) }
        }
        let names = Dictionary(list("members").map { (text($0, "id"), text($0, "name")) }, uniquingKeysWith: { a, _ in a })
        let places = TaskPlaces(notebooks: list("notebooks").map { (id: text($0, "id"), name: text($0, "name")) },
                                sections: list("sections").map { (id: text($0, "id"), notebookId: text($0, "notebookId"), parentId: $0["parentId"] as? String) },
                                pages: list("pages").map { (id: text($0, "id"), sectionId: text($0, "sectionId"), title: text($0, "title")) })
        return TaskRules<ContractTask>(
            me: world["me"] as? String,
            clock: clock,
            isDone: { $0.done },
            createdBy: { $0.createdBy },
            completedBy: { $0.completedBy },
            teamId: { $0.teamId },
            personName: { names[$0] },
            workspaces: workspaces,
            tags: each("tags").map { (id: text($0, "id"), name: text($0, "name")) },
            teams: teams.map { TeamInfo(id: text($0, "id"), name: text($0, "name"), parentId: $0["parentId"] as? String) },
            places: { places })
    }
}

/// A case's task, its own fields over the file's defaults.
private struct ContractTask: TaskFields {
    let id, workspaceId, title, description, createdAt: String
    let priority: UInt8
    let done: Bool
    let dueDate, dueTime, assigneeId, assignedBy, createdBy, completedBy, completedAt, pageId, parentId, teamId: String?
    let tagIds: [String]
    let locked: Bool

    init(_ o: [String: Any], locked: Bool) {
        self.locked = locked
        func text(_ key: String) -> String? { o[key] as? String }
        id = text("id") ?? ""
        workspaceId = text("workspaceId") ?? ""
        // A task without a title is called by its id.
        title = text("title") ?? text("id") ?? ""
        description = text("description") ?? ""
        createdAt = text("createdAt") ?? ""
        priority = UInt8((o["priority"] as? NSNumber)?.intValue ?? 4)
        done = text("status") == "done"
        dueDate = text("dueDate")
        dueTime = text("dueTime")
        assigneeId = text("assigneeId")
        assignedBy = text("assignedBy")
        createdBy = text("createdBy")
        completedBy = text("completedBy")
        completedAt = text("completedAt")
        pageId = text("pageId")
        parentId = text("parentId")
        teamId = text("teamId")
        tagIds = o["tagIds"] as? [String] ?? []
    }
}
