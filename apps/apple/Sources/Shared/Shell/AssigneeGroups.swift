import NotiveloCore

// People grouped by team for the Tasks ribbon's Assignee filter (the web's src/lib/assigneeGroups.ts). Teams nest like the
// Team menu (a team, then its subteams); a person in two teams is listed under both; people in no team go under "No team"
// last. `all` is what ticking a heading covers: the team's own people plus its subteams'.

struct AssigneeGroup: Identifiable {
    /// `team:<id>`, or `none` for people in no team.
    let key: String
    let teamId: String?
    /// Empty when a workspace has no teams (no headings at all).
    let name: String
    let color: String?
    /// 0 for a team, 1 for a subteam.
    let depth: Int
    let direct: [String]
    let all: [String]
    var id: String { key }
}

enum AssigneeGroups {
    enum Tick { case none, some, all }

    static func group(teams: [TaskTeam], people: [WorkspaceMember]) -> [AssigneeGroup] {
        let known = Dictionary(people.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        func sorted(_ ids: [String]) -> [String] {
            var seen = Set<String>()
            let list = ids.filter { seen.insert($0).inserted }.compactMap { known[$0] }
            return list.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }.map { $0.id }
        }
        var groups: [AssigneeGroup] = []
        var inAnyTeam = Set<String>()
        for entry in orderedTeams(teams) {
            let t = entry.team
            let children = teams.filter { $0.parentId == t.id }
            let direct = sorted(t.memberIds)
            let all = sorted(t.memberIds + children.flatMap { $0.memberIds })
            inAnyTeam.formUnion(all)
            if all.isEmpty { continue }
            groups.append(AssigneeGroup(key: "team:\(t.id)", teamId: t.id, name: t.name, color: t.color, depth: entry.depth, direct: direct, all: all))
        }
        let loose = sorted(people.filter { !inAnyTeam.contains($0.id) }.map { $0.id })
        if !loose.isEmpty { groups.append(AssigneeGroup(key: "none", teamId: nil, name: "No team", color: nil, depth: 0, direct: loose, all: loose)) }
        if groups.count == 1, groups[0].teamId == nil {
            let g = groups[0]
            return [AssigneeGroup(key: g.key, teamId: nil, name: "", color: nil, depth: 0, direct: g.direct, all: g.all)]
        }
        return groups
    }

    /// All, some or none of a heading's people ticked.
    static func tick(_ all: [String], _ ticked: Set<String>) -> Tick {
        let n = all.filter { ticked.contains($0) }.count
        return n == 0 ? .none : (n == all.count ? .all : .some)
    }

    /// The ticked set after clicking a heading: everything under it ticked, or (when it already was) all of it cleared.
    static func toggled(_ all: [String], _ ticked: Set<String>) -> Set<String> {
        tick(all, ticked) == .all ? ticked.subtracting(all) : ticked.union(all)
    }
}
