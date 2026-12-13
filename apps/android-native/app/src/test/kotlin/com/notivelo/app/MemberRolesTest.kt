package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.MemberPolicy
import com.notivelo.app.data.MemberRules
import com.notivelo.app.data.REAUTH_CODE
import com.notivelo.app.data.RemovedWorkspace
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
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class RolesBackend(private val base: FakeBackend = FakeBackend()) : Backend by base {
    var members = mutableListOf(
        WorkspaceMember("u1", "Demo User", "demo@example.com", "#f59e0b", "owner"),
        WorkspaceMember("u2", "Sam", "sam@example.com", "#10b981", "member"),
    )
    var fail: BackendError? = null
    var policy: MemberPolicy? = null
    val log = mutableListOf<String>()

    override fun people(workspaceId: String) = WorkspacePeople(members.toList(), emptyList())

    override fun membershipPolicy(workspaceId: String) = policy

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
        assertTrue(MemberRules.canChange("admin", "u1", "u2", "member"))
        assertFalse("never yourself", MemberRules.canChange("owner", "u1", "u1", "owner"))
        assertFalse("members cannot", MemberRules.canChange("member", "u1", "u2", "member"))
        assertFalse("an admin cannot touch an owner", MemberRules.canChange("admin", "u1", "u2", "owner"))
        assertFalse("Q7: nor another admin", MemberRules.canChange("admin", "u1", "u2", "admin"))
        assertTrue(MemberRules.canChange("owner", "u1", "u2", "owner"))
        assertTrue(MemberRules.canChange("owner", "u1", "u2", "admin"))
        assertEquals(listOf("owner", "admin", "member", "viewer"), MemberRules.changeRoles("owner"))
        assertEquals("Q7: admins give member and viewer only", listOf("member", "viewer"), MemberRules.changeRoles("admin"))
    }

    @Test
    fun theCorePolicyNarrowsTheRules() {
        val admin = MemberPolicy(authority = "core", myRole = "admin", canInvite = true, assignableRoles = listOf("member", "viewer"))
        assertTrue(MemberRules.canChange("admin", "u1", "u2", "viewer", admin))
        assertFalse(MemberRules.canChange("admin", "u1", "u2", "admin", admin))
        assertFalse("never yourself", MemberRules.canChange("admin", "u1", "u1", "member", admin))
        assertEquals(listOf("member", "viewer"), MemberRules.changeRoles("admin", admin))
        assertEquals(listOf("member", "viewer"), MemberRules.inviteRoles("admin", admin))
        assertTrue(MemberRules.canInvite("admin", admin))
        val blocked = admin.copy(blockedReason = "Sign in with the organisation to change members.", blockedCode = "core_sign_in_required")
        assertFalse(MemberRules.canChange("admin", "u1", "u2", "member", blocked))
        assertFalse(MemberRules.canInvite("admin", blocked))
        val personal = MemberPolicy(myRole = "owner", personal = true, canInvite = false, canLeave = false)
        assertFalse(MemberRules.canInvite("owner", personal))
        assertFalse(MemberRules.canLeave(personal))
        assertFalse(MemberRules.canChange("owner", "u1", "u2", "member", personal))
        // Not read (an older server, a fake): the role rules.
        assertTrue(MemberRules.canLeave(null))
        assertTrue(MemberRules.canInvite("admin", null))
        assertEquals(listOf("member", "viewer"), MemberRules.inviteRoles("admin", null))
        assertEquals(listOf("owner", "admin", "member", "viewer"), MemberRules.changeRoles("owner", null))
    }

    @Test
    fun openingTheScreenReadsThePolicy() {
        val policy = MemberPolicy(authority = "core", myRole = "owner", canInvite = true, assignableRoles = listOf("owner", "admin", "member", "viewer"))
        backend.policy = policy
        val m = opened()
        assertEquals(policy, m.state.value.memberPolicies[m.state.value.workspaceId])
    }

    @Test
    fun aSignInThatPredatesCoreMembersOffersSigningInAgain() {
        val m = opened()
        backend.fail = BackendError.Other("Sign in with the organisation again to manage members.", 403, REAUTH_CODE)
        m.removeMember("u2")
        assertTrue(m.state.value.membersScreen!!.reauth)
        assertEquals("Sign in with the organisation again to manage members.", m.state.value.membersScreen?.error)
        backend.fail = null
        m.removeMember("u2")
        assertFalse(m.state.value.membersScreen!!.reauth)
    }

    @Test
    fun removedWorkspacesShowOneNoticeEach() {
        val b = object : Backend by FakeBackend() {
            var given = listOf(RemovedWorkspace("w9", "Old team", 0), RemovedWorkspace("w8", "", 0), RemovedWorkspace("w7", "Projects", 3))
            override fun takeRemovedWorkspaces(): List<RemovedWorkspace> = given.also { given = emptyList() }
        }
        val m = AppViewModel(b, MemoryStore(refreshToken = "t"), dispatcher)
        assertEquals("a nameless one with nothing discarded says nothing", listOf("w9", "w7"), m.state.value.removedWorkspaces.map { it.workspaceId })
        assertNull(m.state.value.notice)
        m.clearNotice()
        assertEquals(listOf("w7"), m.state.value.removedWorkspaces.map { it.workspaceId })
        m.clearNotice()
        assertTrue(m.state.value.removedWorkspaces.isEmpty())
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
