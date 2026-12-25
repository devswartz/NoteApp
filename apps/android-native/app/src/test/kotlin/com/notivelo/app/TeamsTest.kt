package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.ui.workspace.TeamRules
import com.notivelo.core.TaskTag
import com.notivelo.core.TaskTeam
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

fun team(id: String, name: String, parent: String? = null, members: List<String> = emptyList()) = TaskTeam(id, name, "#6366f1", parent, members)

class TeamsBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var teamList = mutableListOf(team("t1", "Staff", members = listOf("u1", "u2")), team("t2", "Elders"), team("t3", "Kitchen", parent = "t1"))
    var tagList = mutableListOf(TaskTag("g1", "waiting", "#ef4444"))
    val calls = mutableListOf<String>()

    /** Tag id to how many tasks carry it, as the server would count; null: the server can't be reached. */
    var usage: Map<String, Int>? = mapOf("g1" to 3)

    override fun tagUsage(workspaceId: String): List<com.notivelo.core.TagUsage> {
        val counts = usage ?: throw com.notivelo.app.data.BackendError.Offline("Network error")
        return tagList.map { com.notivelo.core.TagUsage(it.id, counts[it.id]?.toUInt()) }
    }

    override fun teams(workspaceId: String): List<TaskTeam> = teamList.toList()
    override fun tags(workspaceId: String): List<TaskTag> = tagList.toList()

    override fun createTeam(workspaceId: String, name: String, color: String?, parentId: String?, memberIds: List<String>): TaskTeam {
        calls += "create:$name:$parentId"
        return team("t9", name, parentId).also { teamList.add(it) }
    }

    override fun renameTeam(teamId: String, name: String): TaskTeam {
        calls += "rename:$teamId:$name"
        teamList = teamList.map { if (it.id == teamId) it.copy(name = name) else it }.toMutableList()
        return teamList.first { it.id == teamId }
    }

    override fun setTeamMembers(teamId: String, userIds: List<String>): TaskTeam {
        calls += "members:$teamId:${userIds.joinToString(",")}"
        teamList = teamList.map { if (it.id == teamId) it.copy(memberIds = userIds) else it }.toMutableList()
        return teamList.first { it.id == teamId }
    }

    override fun deleteTeam(teamId: String) {
        calls += "delete:$teamId"
        teamList.removeAll { it.id == teamId || it.parentId == teamId }
    }

    override fun createTag(workspaceId: String, name: String, color: String): TaskTag {
        calls += "newtag:$workspaceId:$name:$color"
        return TaskTag("g9", name, color).also { tagList.add(it) }
    }

    override fun renameTag(tagId: String, name: String): TaskTag {
        calls += "tag:$tagId:$name"
        tagList = tagList.map { if (it.id == tagId) it.copy(name = name) else it }.toMutableList()
        return tagList.first { it.id == tagId }
    }

    override fun deleteTag(tagId: String) {
        calls += "deltag:$tagId"
        tagList.removeAll { it.id == tagId }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class TeamsTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: TeamsBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        // One workspace: the fake answers the same teams for every workspace id.
        backend = TeamsBackend(FakeBackend().apply { workspaces = listOf(workspace("w1", "First")) })
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun theListShowsEachTeamWithItsSubteamsUnderIt() {
        val rows = TeamRules.rows(listOf(team("a", "A"), team("c", "C", parent = "b"), team("b", "B"), team("a1", "A1", parent = "a")))
        assertEquals(listOf("A", "A1", "B", "C"), rows.map { it.team.name })
        assertEquals(listOf(0, 1, 0, 1), rows.map { it.depth })
        // A subteam whose parent is gone shows at the top.
        assertEquals(listOf(0), TeamRules.rows(listOf(team("x", "X", parent = "missing"))).map { it.depth })
    }

    @Test
    fun namesAndMembersFollowTheServersRules() {
        assertFalse(TeamRules.teamNameOk(" "))
        assertTrue(TeamRules.teamNameOk("x".repeat(60)))
        assertFalse(TeamRules.teamNameOk("x".repeat(61)))
        assertEquals("waiting", TeamRules.tagName(" #waiting "))
        assertFalse(TeamRules.tagNameOk("#"))
        assertFalse(TeamRules.tagNameOk("x".repeat(41)))
        assertEquals("No members", TeamRules.membersText(0))
        assertEquals("1 member", TeamRules.membersText(1))
        assertEquals("2 members", TeamRules.membersText(2))
        assertEquals(1, TeamRules.memberCount(team("a", "A", members = listOf("u1", "gone")), setOf("u1")))
        assertEquals(listOf("a", "b"), TeamRules.toggle(listOf("a"), "b"))
        assertEquals(listOf("a"), TeamRules.toggle(listOf("a", "b"), "b"))
    }

    @Test
    fun aChangeReadsTheListsAgain() {
        val m = model()
        assertEquals(3, m.state.value.teams.size)
        m.account.createTeam("  Band ", "t1")
        assertEquals(listOf("create:Band:t1"), backend.calls)
        assertEquals(4, m.state.value.teams.size)
        assertEquals("Team created", m.state.value.notice)
        m.account.renameTeam("t2", "Deacons")
        assertEquals("Deacons", m.state.value.teams.first { it.id == "t2" }.name)
        m.account.setTeamMembers("t2", listOf("u1"))
        assertEquals(listOf("u1"), m.state.value.teams.first { it.id == "t2" }.memberIds)
        m.account.deleteTeam("t1")
        // Deleting a team takes its subteams with it (t3 and the new t9 were under t1).
        assertEquals(listOf("t2"), m.state.value.teams.map { it.id })
    }

    @Test
    fun aBlankNameIsNeverSent() {
        val m = model()
        m.account.createTeam("  ", null)
        m.account.renameTeam("t1", "")
        m.account.renameTag("g1", "#")
        assertTrue(backend.calls.isEmpty())
    }

    @Test
    fun aTagIsAddedFromSettingsWithTheNextColour() {
        val m = model()
        m.account.createTag(" #Blocked ")
        // One tag is there already, so the new one takes the wheel's second colour.
        assertEquals(listOf("newtag:w1:Blocked:#0ea5e9"), backend.calls)
        assertEquals(listOf("waiting", "Blocked"), m.state.value.tags.map { it.name })
        assertEquals("Tag added", m.state.value.notice)
    }

    @Test
    fun aTakenOrTooLongTagNameIsNeverSent() {
        val m = model()
        m.account.createTag("WAITING")
        m.account.createTag("#")
        m.account.createTag("x".repeat(41))
        assertTrue(backend.calls.isEmpty())
    }

    @Test
    fun tagsRenameWithoutTheHashAndDelete() {
        val m = model()
        m.account.renameTag("g1", "#blocked")
        assertEquals(listOf("tag:g1:blocked"), backend.calls)
        assertEquals("blocked", m.state.value.tags.single().name)
        m.account.deleteTag("g1")
        assertTrue(m.state.value.tags.isEmpty())
        assertEquals("Tag deleted", m.state.value.notice)
    }

    @Test
    fun aTagIsAddedFromSettingsWithTheColourPickedThere() {
        val m = model()
        m.account.createTagColored(" #Blocked ", "#ec4899")
        assertEquals(listOf("newtag:w1:Blocked:#ec4899"), backend.calls)
        assertEquals("Tag added", m.state.value.notice)
        // A name that is taken (any case), empty or too long is never sent.
        backend.calls.clear()
        m.account.createTagColored("WAITING", "#ec4899")
        m.account.createTagColored("#", "#ec4899")
        m.account.createTagColored("x".repeat(41), "#ec4899")
        assertTrue(backend.calls.isEmpty())
    }

    @Test
    fun aRenameToAnotherTagsNameIsNeverSentButItsOwnNameInAnotherCaseIs() {
        backend.tagList.add(TaskTag("g2", "Home", "#10b981"))
        val m = model()
        m.account.renameTag("g2", "#Waiting")
        assertTrue(backend.calls.isEmpty())
        m.account.renameTag("g2", "HOME")
        assertEquals(listOf("tag:g2:HOME"), backend.calls)
    }

    @Test
    fun theTaskCountsOfTheTagsAreAskedFromTheServer() {
        backend.tagList.add(TaskTag("g2", "Home", "#10b981"))
        val m = model()
        var got: Map<String, Int>? = null
        m.account.loadTagUsage { got = it }
        // A tag the server gave no count for is left out: the screen reads that as none.
        assertEquals(mapOf("g1" to 3), got)
        // The server can't be asked: the answer is null, and what the screen showed stays.
        backend.usage = null
        var asked = false
        m.account.loadTagUsage { asked = true; got = it }
        assertTrue(asked)
        assertEquals(null, got)
    }
}
