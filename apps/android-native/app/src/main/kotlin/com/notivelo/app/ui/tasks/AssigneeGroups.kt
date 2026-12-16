package com.notivelo.app.ui.tasks

import com.notivelo.core.TaskTeam

/** A person to list: id and name. */
data class PersonRef(val id: String, val name: String)

/** A heading in the assignee menu: a team (depth 0), a subteam (1) or "No team" (teamId null). */
data class AssigneeGroup(val key: String, val teamId: String?, val name: String, val depth: Int, val direct: List<String>, val all: List<String>)

/**
 * People grouped by team for the assignee menus (the web's `groupAssignees`, assigneeGroups.ts): teams nest (a team, then its
 * subteams), a person in two teams is listed under both, people in no team go under "No team" last, empty teams are left out, and a
 * workspace with no teams gets one group with no name (no heading). Pure, tested in `AssigneeGroupsTest`.
 */
object AssigneeGroups {
    fun group(teams: List<TaskTeam>, people: List<PersonRef>): List<AssigneeGroup> {
        val known = people.associateBy { it.id }
        fun sorted(ids: Iterable<String>) = ids.toSet().mapNotNull { known[it] }.sortedBy { it.name.lowercase() }.map { it.id }
        val teamIds = teams.map { it.id }.toSet()
        val inAny = HashSet<String>()
        val out = ArrayList<AssigneeGroup>()
        for (t in orderedTeams(teams)) {
            val sub = t.parentId != null && t.parentId in teamIds
            val children = teams.filter { it.parentId == t.id }
            val direct = sorted(t.memberIds)
            val all = sorted(t.memberIds + children.flatMap { it.memberIds })
            inAny += all
            if (all.isEmpty()) continue
            out += AssigneeGroup("team:${t.id}", t.id, t.name, if (sub) 1 else 0, direct, all)
        }
        val loose = sorted(people.map { it.id }.filter { it !in inAny })
        if (loose.isNotEmpty()) out += AssigneeGroup("none", null, "No team", 0, loose, loose)
        return if (out.size == 1 && out[0].teamId == null) listOf(out[0].copy(name = "")) else out
    }
}
