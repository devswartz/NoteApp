package com.notivelo.app.data

import com.notivelo.core.Task
import com.notivelo.core.TaskPerson
import com.notivelo.core.User
import com.notivelo.core.WorkspaceMember

/** The workspace (and page) a task's people are looked up in. */
data class PeopleKey(val workspaceId: String, val pageId: String?)

/**
 * Who a task's assignee is to this viewer. The same three states as the web (`useTaskPerson`, `AssigneeChip`): there is no
 * "is it me" case, the signed-in user is found like anyone else.
 */
sealed interface AssigneeState {
    data object Unassigned : AssigneeState
    data class Named(val user: User) : AssigneeState

    /** Assigned to someone this viewer is given no name for: a neutral avatar, never a guessed name. */
    data object SomeoneElse : AssigneeState
}

object TaskPeopleRules {
    const val SOMEONE_ELSE_LABEL = "Assigned to someone else"
    const val SOMEONE_ELSE_NAME = "Someone else"

    /**
     * The members of the task's own workspace, then the people the core named for the task's page; the signed-in user is also
     * known from the sign-in (a first start without the network).
     */
    fun find(id: String, members: List<WorkspaceMember>, page: List<TaskPerson>, me: User?): User? =
        members.firstOrNull { it.id == id }?.asUser()
            ?: page.firstOrNull { it.id == id }?.let { User(id = it.id, email = "", name = it.name, color = it.color, emailVerified = true) }
            ?: me?.takeIf { it.id == id }

    fun state(id: String?, members: List<WorkspaceMember>, page: List<TaskPerson>, me: User?): AssigneeState {
        if (id.isNullOrEmpty()) return AssigneeState.Unassigned
        return find(id, members, page, me)?.let { AssigneeState.Named(it) } ?: AssigneeState.SomeoneElse
    }
}

/** The task's own workspace's members (not the open workspace's). The look scenes have one list. */
private fun AppState.ownMembers(task: Task): List<WorkspaceMember> = membersBy[task.workspaceId] ?: if (preview) members else emptyList()

private fun peopleKey(task: Task) = PeopleKey(task.workspaceId, task.pageId?.takeIf { it.isNotEmpty() })

/** A person [task] names (its assignee, who made it), null when there is no name for them here. */
fun AppState.taskPerson(id: String?, task: Task): User? =
    id?.let { TaskPeopleRules.find(it, ownMembers(task), namedPeople[peopleKey(task)].orEmpty(), user) }

fun AppState.assigneeOf(task: Task): AssigneeState =
    TaskPeopleRules.state(task.assigneeId, ownMembers(task), namedPeople[peopleKey(task)].orEmpty(), user)

/** The assignees the members already loaded don't name: what the core is still asked for. */
fun AppState.peopleWanted(): Map<PeopleKey, Set<String>> {
    if (preview) return emptyMap()
    val wanted = HashMap<PeopleKey, MutableSet<String>>()
    for (t in tasks) {
        val id = t.assigneeId?.takeIf { it.isNotEmpty() && it != user?.id } ?: continue
        if (ownMembers(t).any { it.id == id }) continue
        wanted.getOrPut(peopleKey(t)) { mutableSetOf() }.add(id)
    }
    return wanted
}

/** [people] kept under [key], beside those already known there. */
fun AppState.withNamed(key: PeopleKey, people: List<TaskPerson>): AppState {
    if (people.isEmpty()) return this
    val ids = people.map { it.id }.toSet()
    val next = namedPeople[key].orEmpty().filter { it.id !in ids } + people
    return if (next == namedPeople[key]) this else copy(namedPeople = namedPeople + (key to next))
}
