package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.MemberRules
import com.notivelo.core.WorkspaceMember
import com.notivelo.core.WorkspacePeople
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class RolesBackend(private val base: FakeBackend = FakeBackend()) : Backend by base {
    var members = mutableListOf(
        WorkspaceMember("u1", "Demo User", "demo@example.com", "#f59e0b", "owner"),
        WorkspaceMember("u2", "Sam", "sam@example.com", "#10b981", "member"),
    )
    var fail: BackendError? = null
    val log = mutableListOf<String>()

    override fun people(workspaceId: String) = WorkspacePeople(members.toList(), emptyList())

    override fun setMemberRole(workspaceId: String, userId: String, role: String) {
        log += "role:$userId:$role"
        fail?.let { throw it }
        members = members.map { if (it.id == userId) it.copy(role = role) else it }.toMutableList()
    }

    override fun removeMember(workspaceId: String, userId: String) {
        log += "remove:$userId"
        fail?.let { throw it }
        members = members.filter { it.id != userId }.toMutableList()
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class MemberRolesTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: RolesBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = RolesBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun opened(): AppViewModel {
        val m = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)
        m.openMembers()
        return m
    }

    @Test
    fun theWebsRulesForChangingAndRemoving() {
        assertTrue(MemberRules.canChange("owner", "u1", "u2", "member"))
        assertTrue(MemberRules.canChange("admin", "u1", "u2", "viewer"))
        assertFalse("never yourself", MemberRules.canChange("owner", "u1", "u1", "owner"))
        assertFalse("members cannot", MemberRules.canChange("member", "u1", "u2", "member"))
        assertFalse("an admin cannot touch an owner", MemberRules.canChange("admin", "u1", "u2", "owner"))
        assertTrue(MemberRules.canChange("owner", "u1", "u2", "owner"))
        assertEquals(listOf("owner", "admin", "member", "viewer"), MemberRules.changeRoles("owner"))
        assertEquals(listOf("admin", "member", "viewer"), MemberRules.changeRoles("admin"))
    }

    @Test
    fun changingARoleWritesAndReadsThePeopleAgain() {
        val m = opened()
        m.setMemberRole("u2", "admin")
        assertEquals(listOf("role:u2:admin"), backend.log)
        assertEquals("admin", m.state.value.membersScreen?.people?.members?.first { it.id == "u2" }?.role)
        assertFalse(m.state.value.membersScreen!!.busy)
    }

    @Test
    fun removingAMemberDropsThemAndSaysSo() {
        val m = opened()
        m.removeMember("u2")
        assertEquals(listOf("u1"), m.state.value.membersScreen?.people?.members?.map { it.id })
        assertEquals("Member removed", m.state.value.notice)
    }

    @Test
    fun aRefusalShowsOnTheScreen() {
        val m = opened()
        backend.fail = BackendError.Other("A workspace needs at least one owner.")
        m.setMemberRole("u1", "member")
        assertEquals("A workspace needs at least one owner.", m.state.value.membersScreen?.error)
        assertFalse(m.state.value.membersScreen!!.busy)
    }
}
