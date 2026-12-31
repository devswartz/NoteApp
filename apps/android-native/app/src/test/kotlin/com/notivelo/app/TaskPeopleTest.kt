package com.notivelo.app

import com.notivelo.app.data.AppState
import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.AssigneeState
import com.notivelo.app.data.Backend
import com.notivelo.app.data.PeopleKey
import com.notivelo.app.data.assigneeOf
import com.notivelo.app.data.peopleWanted
import com.notivelo.app.data.withNamed
import com.notivelo.core.Task
import com.notivelo.core.TaskPerson
import com.notivelo.core.Tree
import com.notivelo.core.User
import com.notivelo.core.WorkspaceMember
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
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

    /** The first ask gets no answer (offline); the set of people wanted stays the same when the server can be reached again. */
    private fun asksAgain(trigger: (AppViewModel) -> Unit) {
        Dispatchers.setMain(UnconfinedTestDispatcher())
        try {
            var answer = emptyList<TaskPerson>()
            val fake = FakeBackend().apply {
                trees = mapOf("w1" to Tree(listOf(notebook("nb1")), listOf(section("s1", "nb1")), listOf(page("p1", "s1"))))
                tasks = listOf(task("guest", workspace = "w1"))
            }
            val backend = object : Backend by fake {
                override fun taskPeople(workspaceId: String, pageId: String?, userIds: List<String>) = answer
            }
            val vm = AppViewModel(backend, MemoryStore().apply { refreshToken = "t" }, Dispatchers.Main)
            fun guest() = vm.state.value.assigneeOf(vm.state.value.tasks.first { it.assigneeId == "guest" })
            assertEquals(AssigneeState.SomeoneElse, guest())
            answer = listOf(TaskPerson("guest", "Gale Guest", "#ec4899"))
            trigger(vm)
            assertEquals("Gale Guest", named(guest()))
            vm.signOut()
            assertTrue(vm.state.value.namedPeople.isEmpty())
            assertTrue(vm.state.value.membersBy.isEmpty())
        } finally {
            Dispatchers.resetMain()
        }
    }

    @Test fun asksAgainWhenAPageOpens() = asksAgain { it.openPage("p1") }

    @Test fun asksAgainWhenTheNetworkComesBack() = asksAgain { it.onNetworkBack() }

    @Test fun asksOnlyForThoseTheMembersDontName() {
        val s = state.copy(tasks = listOf(task(null), task("me"), task("sam"), task("gone")))
        assertEquals(mapOf(PeopleKey("w2", "p1") to setOf("gone")), s.peopleWanted())
        assertTrue(state.peopleWanted().isEmpty())
    }
}
