package com.notivelo.app

import com.notivelo.app.data.AppState
import com.notivelo.app.data.AssigneeState
import com.notivelo.app.data.PeopleKey
import com.notivelo.app.data.assigneeOf
import com.notivelo.app.data.peopleWanted
import com.notivelo.app.data.withNamed
import com.notivelo.core.Task
import com.notivelo.core.TaskPerson
import com.notivelo.core.User
import com.notivelo.core.WorkspaceMember
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskPeopleTest {
    private val me = User(id = "me", email = "me@example.com", name = "Me Myself", color = "#f59e0b", emailVerified = true)
    private fun member(id: String, name: String) = WorkspaceMember(id, name, "$id@example.com", "#10b981", "member")
    private fun task(assignee: String?, workspace: String = "w2", page: String? = "p1") = Task(
        id = "t-$assignee", workspaceId = workspace, title = "T", description = "", done = false, priority = 4.toUByte(),
        dueDate = null, dueTime = null, assigneeId = assignee, pageId = page, parentId = null, tagIds = emptyList(),
        checklistDone = null, checklistTotal = null, completedAt = null, createdAt = "", updatedAt = "", locked = false,
        assignedBy = null,
    )

    // "w1" is the open workspace; the tasks are in "w2".
    private val state = AppState(
        user = me, workspaceId = "w1",
        membersBy = mapOf("w1" to listOf(member("open-only", "Ola Open")), "w2" to listOf(member("sam", "Sam Rivera"))),
    )

    private fun named(a: AssigneeState) = (a as AssigneeState.Named).user.name

    @Test fun namesTheAssigneeFromTheTasksOwnWorkspace() {
        assertEquals("Sam Rivera", named(state.assigneeOf(task("sam"))))
        assertEquals("Me Myself", named(state.assigneeOf(task("me"))))
    }

    @Test fun namesAPagesPersonWhoIsNoMember() {
        val after = state.withNamed(PeopleKey("w2", "p1"), listOf(TaskPerson("guest", "Gale Guest", "#ec4899")))
        assertEquals("Gale Guest", named(after.assigneeOf(task("guest"))))
        assertEquals(AssigneeState.SomeoneElse, after.assigneeOf(task("guest", page = "p2")))
    }

    @Test fun someoneElseIsNeverGivenAName() {
        assertEquals(AssigneeState.SomeoneElse, state.assigneeOf(task("gone")))
        assertEquals(AssigneeState.SomeoneElse, state.assigneeOf(task("open-only")))
    }

    @Test fun unassigned() {
        assertEquals(AssigneeState.Unassigned, state.assigneeOf(task(null)))
    }

    @Test fun asksOnlyForThoseTheMembersDontName() {
        val s = state.copy(tasks = listOf(task(null), task("me"), task("sam"), task("gone")))
        assertEquals(mapOf(PeopleKey("w2", "p1") to setOf("gone")), s.peopleWanted())
        assertTrue(state.peopleWanted().isEmpty())
    }
}
