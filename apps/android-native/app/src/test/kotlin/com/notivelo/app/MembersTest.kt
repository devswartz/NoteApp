package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.InviteExtrasRules
import com.notivelo.app.data.InviteGive
import com.notivelo.app.data.MemberRules
import com.notivelo.core.InviteResult
import com.notivelo.core.PendingInvite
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
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** The Members screen's backend: people and invites kept in memory, calls recorded. */
class PeopleBackend(private val base: FakeBackend = FakeBackend()) : Backend by base {
    var members = mutableListOf(
        WorkspaceMember("u1", "Demo User", "demo@example.com", "#f59e0b", "owner"),
        WorkspaceMember("u2", "Sam", "sam@example.com", "#10b981", "member"),
    )
    var invites = mutableListOf<PendingInvite>()
    var fail: BackendError? = null
    var emailed = true
    val log = mutableListOf<String>()

    override fun people(workspaceId: String): WorkspacePeople {
        log += "people:$workspaceId"
        fail?.let { if (log.size == 1) throw it }
        return WorkspacePeople(members.toList(), invites.toList())
    }

    override fun inviteMember(workspaceId: String, email: String, role: String?): InviteResult {
        log += "invite:$email:$role"
        fail?.let { throw it }
        invites += PendingInvite(email, role ?: "member", "u1", "2026-12-01T00:00:00Z", "2026-12-15T00:00:00Z")
        return InviteResult("invited", emailed, "https://app.example/invite/tok-$email")
    }

    var extras = com.notivelo.core.InviteExtras(emptyList(), emptyList())

    override fun inviteExtras(workspaceId: String): com.notivelo.core.InviteExtras {
        fail?.let { throw it }
        return extras
    }

    override fun inviteMemberWith(workspaceId: String, email: String, role: String?, teamIds: List<String>, notebooks: List<com.notivelo.core.InviteNotebook>): InviteResult {
        log += "inviteWith:$email:$role:${teamIds.joinToString(",")}:${notebooks.joinToString(",") { "${it.id}=${it.role}" }}"
        fail?.let { throw it }
        invites += PendingInvite(email, role ?: "member", "u1", "2026-12-01T00:00:00Z", "2026-12-15T00:00:00Z")
        return InviteResult("invited", emailed, "https://app.example/invite/tok-$email")
    }

    override fun resendInvite(workspaceId: String, email: String): InviteResult {
        log += "resend:$email"
        fail?.let { throw it }
        return InviteResult("invited", emailed, "https://app.example/invite/new-$email")
    }

    override fun revokeInvite(workspaceId: String, email: String) {
        log += "revoke:$email"
        fail?.let { throw it }
        invites.removeAll { it.email == email }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class MembersTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: PeopleBackend
    private lateinit var vm: AppViewModel

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = PeopleBackend()
        vm = AppViewModel(backend, MemoryStore(refreshToken = "rt"), dispatcher)
    }

    @After
    fun tearDown() {
        Dispatchers.resetMain()
    }

    @Test
    fun openingLoadsThePeopleAndClosingClears() {
        vm.openMembers()
        val m = vm.state.value.membersScreen
        assertNotNull(m)
        assertEquals(2, m!!.people!!.members.size)
        vm.closeMembers()
        assertNull(vm.state.value.membersScreen)
    }

    @Test
    fun aFailedLoadShowsTheServersMessage() {
        backend.fail = BackendError.Other("Only members can see this.")
        vm.openMembers()
        val m = vm.state.value.membersScreen!!
        assertNull(m.people)
        assertEquals("Only members can see this.", m.error)
    }

    @Test
    fun invitingSendsTheEmailLowerCasedWithTheRoleAndKeepsTheLink() {
        vm.openMembers()
        vm.inviteMember("  New@Example.COM ", "viewer")
        assertTrue("invite:new@example.com:viewer" in backend.log)
        val m = vm.state.value.membersScreen!!
        assertEquals(1, m.people!!.invites.size)
        assertEquals("new@example.com", m.linkFor)
        assertEquals("https://app.example/invite/tok-new@example.com", m.links["new@example.com"])
        assertEquals(1, m.sent)
        assertFalse(m.busy)
        assertEquals("Invite sent to new@example.com. You can also copy the link.", vm.state.value.notice)
    }

    @Test
    fun openingReadsTheTeamsAndNotebooksAnInviteCanCarry() {
        backend.extras = com.notivelo.core.InviteExtras(
            listOf(com.notivelo.core.TaskTeam("t1", "Design", "#0ea5e9", null, emptyList())),
            listOf(com.notivelo.core.InviteNotebookChoice("n1", "Handbook")),
        )
        vm.openMembers()
        val x = vm.state.value.membersScreen!!.extras!!
        assertEquals(listOf("Design"), x.teams.map { it.name })
        assertEquals(listOf("Handbook"), x.notebooks.map { it.name })
    }

    @Test
    fun anInviteCarriesItsTeamsAndNotebooks() {
        vm.openMembers()
        vm.inviteMemberWith(" New@Example.com", "member", listOf("t1", "t2"), listOf(InviteGive("n1", "edit"), InviteGive("n2", "manage"), InviteGive("n3", "view")))
        assertTrue(backend.log.toString(), "inviteWith:new@example.com:member:t1,t2:n1=EDIT,n2=MANAGE,n3=VIEW" in backend.log)
        val m = vm.state.value.membersScreen!!
        assertEquals(1, m.sent)
        assertEquals("new@example.com", m.linkFor)
        assertEquals("Invite sent to new@example.com. You can also copy the link.", vm.state.value.notice)
    }

    @Test
    fun anInviteWithNoTeamsOrNotebooksIsThePlainInvite() {
        vm.openMembers()
        vm.inviteMemberWith("a@b.co", "viewer", emptyList(), emptyList())
        assertTrue("invite:a@b.co:viewer" in backend.log)
        assertFalse(backend.log.any { it.startsWith("inviteWith:") })
    }

    @Test
    fun theTeamsAndNotebooksOfAnInviteFollowTheWebsRules() {
        assertFalse(InviteExtrasRules.offered(0, 0))
        assertTrue(InviteExtrasRules.offered(1, 0))
        assertTrue(InviteExtrasRules.offered(0, 1))
        assertEquals("Add to Teams", InviteExtrasRules.teamsLabel(0))
        assertEquals("Teams (2)", InviteExtrasRules.teamsLabel(2))
        assertEquals("Give notebooks", InviteExtrasRules.notebooksLabel(0))
        assertEquals("Notebooks (1)", InviteExtrasRules.notebooksLabel(1))
        assertEquals("Notebooks you manage", InviteExtrasRules.NOTEBOOKS_HEADING)
        val teams = InviteExtrasRules.toggleTeam(InviteExtrasRules.toggleTeam(emptyList(), "t2"), "t1")
        assertEquals(listOf("t2", "t1"), teams)
        assertEquals(listOf("t1"), InviteExtrasRules.toggleTeam(teams, "t2"))
        var give = InviteExtrasRules.toggleNotebook(emptyList(), "n1")
        assertEquals(listOf(InviteGive("n1", "edit")), give)
        give = InviteExtrasRules.setRole(give, "n1", "manage")
        assertEquals(listOf(InviteGive("n1", "manage")), give)
        assertEquals(emptyList<InviteGive>(), InviteExtrasRules.toggleNotebook(give, "n1"))
        assertEquals(listOf("View", "Edit", "Manage"), InviteExtrasRules.roles.map(InviteExtrasRules::roleLabel))
        assertEquals("Team", InviteExtrasRules.teamChip(null))
        assertEquals("Notebook", InviteExtrasRules.notebookChip(null))
        assertEquals("Don’t add to Design", InviteExtrasRules.removeTeamLabel("Design"))
        assertEquals("Don’t add to team", InviteExtrasRules.removeTeamLabel(null))
        assertEquals("Don’t give Handbook", InviteExtrasRules.removeNotebookLabel("Handbook"))
        assertEquals("Don’t give notebook", InviteExtrasRules.removeNotebookLabel(null))
        assertEquals("Access to Handbook", InviteExtrasRules.accessLabel("Handbook"))
        assertEquals("Access to notebook", InviteExtrasRules.accessLabel(null))
    }

    @Test
    fun theToastSaysWhenTheMailWasNotSent() {
        backend.emailed = false
        vm.openMembers()
        vm.inviteMember("a@b.co", "member")
        assertEquals("Invite created for a@b.co: copy the link.", vm.state.value.notice)
    }

    @Test
    fun aRefusedInviteShowsOnTheScreenAndEndsBusy() {
        vm.openMembers()
        backend.fail = BackendError.Other("Already a member.")
        vm.inviteMember("sam@example.com", "member")
        val m = vm.state.value.membersScreen!!
        assertEquals("Already a member.", m.error)
        assertFalse(m.busy)
        assertEquals(0, m.sent)
    }

    @Test
    fun offlineSaysSo() {
        vm.openMembers()
        backend.fail = BackendError.Offline("down")
        vm.inviteMember("a@b.co", "member")
        assertEquals("You're offline.", vm.state.value.membersScreen!!.error)
    }

    @Test
    fun resendReplacesTheLinkAndRevokeDropsTheInvite() {
        vm.openMembers()
        vm.inviteMember("a@b.co", "member")
        vm.resendInvite("a@b.co")
        assertEquals("https://app.example/invite/new-a@b.co", vm.state.value.membersScreen!!.links["a@b.co"])
        assertEquals("Invite sent again to a@b.co", vm.state.value.notice)
        vm.revokeInvite("a@b.co")
        val m = vm.state.value.membersScreen!!
        assertTrue(m.people!!.invites.isEmpty())
        assertNull(m.links["a@b.co"])
        assertNull(m.linkFor)
    }

    @Test
    fun navigatingAwayClosesTheScreen() {
        vm.openMembers()
        vm.goTasks()
        assertNull(vm.state.value.membersScreen)
    }

    @Test
    fun invitePermissionsAndRoles() {
        assertTrue(MemberRules.canManage("owner"))
        assertTrue(MemberRules.canManage("admin"))
        assertFalse(MemberRules.canManage("member"))
        assertFalse(MemberRules.canManage("viewer"))
        assertEquals(listOf("member", "viewer", "admin", "owner"), MemberRules.rolesFor("owner"))
        assertEquals("Q7: only an owner gives admin or owner", listOf("member", "viewer"), MemberRules.rolesFor("admin"))
    }

    @Test
    fun emailCheck() {
        assertTrue(MemberRules.looksLikeEmail(" a@b.co "))
        assertFalse(MemberRules.looksLikeEmail("a@b"))
        assertFalse(MemberRules.looksLikeEmail("@b.co"))
        assertFalse(MemberRules.looksLikeEmail("a b@c.de"))
        assertFalse(MemberRules.looksLikeEmail("a@@b.co"))
    }
}
