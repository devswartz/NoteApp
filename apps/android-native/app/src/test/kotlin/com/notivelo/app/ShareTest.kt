package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.pages.PagesState
import com.notivelo.app.ui.pages.TreeDialog
import com.notivelo.app.ui.share.HistoryRules
import com.notivelo.app.ui.share.ShareRules
import com.notivelo.core.PageInviteEntry
import com.notivelo.core.PageShareEntry
import com.notivelo.core.PageShareResult
import com.notivelo.core.PageShares
import com.notivelo.core.PageVersion
import com.notivelo.core.WorkspaceMember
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

fun member(id: String, name: String, email: String = "$id@example.com", role: String = "member") =
    WorkspaceMember(id = id, name = name, email = email, color = "#6366f1", role = role)

fun shareEntry(id: String, name: String, canEdit: Boolean = true, member: Boolean = true) =
    PageShareEntry(userId = id, name = name, email = "$id@example.com", color = "#ec4899", canEdit = canEdit, member = member)

/** Keeps one page's shares, invites and link in memory. */
class ShareBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val calls = mutableListOf<String>()
    var shares = listOf(shareEntry("u2", "Ann"))
    var invites = listOf<PageInviteEntry>()
    var link: String? = null
    var versions = listOf<PageVersion>()
    var fail: BackendError? = null

    private fun lists() = PageShares(shares, invites)
    private fun check(call: String) {
        calls += call
        fail?.let { throw it }
    }

    override fun pageShares(pageId: String): PageShares {
        check("shares:$pageId")
        return lists()
    }

    override fun pageShareLink(pageId: String): String? = link

    override fun sharePageWithMember(pageId: String, userId: String, canEdit: Boolean): PageShareResult {
        check("member:$userId:$canEdit")
        shares = shares + shareEntry(userId, userId.uppercase(), canEdit)
        return PageShareResult("shared", false, null, lists())
    }

    override fun sharePageByEmail(pageId: String, email: String, canEdit: Boolean): PageShareResult {
        check("email:$email:$canEdit")
        invites = invites + PageInviteEntry(email, canEdit, null, "2026-12-01T10:00:00Z")
        return PageShareResult("invited", true, "https://x/invite", lists())
    }

    override fun setPageShareEdit(pageId: String, userId: String, canEdit: Boolean): PageShares {
        check("edit:$userId:$canEdit")
        shares = shares.map { if (it.userId == userId) it.copy(canEdit = canEdit) else it }
        return lists()
    }

    override fun removePageShare(pageId: String, userId: String): PageShares {
        check("remove:$userId")
        shares = shares.filter { it.userId != userId }
        return lists()
    }

    override fun revokePageInvite(pageId: String, email: String): PageShares {
        check("revoke:$email")
        invites = invites.filter { it.email != email }
        return lists()
    }

    override fun createPageShareLink(pageId: String): String {
        check("link-on")
        link = "https://app.example/s/abc"
        return link!!
    }

    override fun deletePageShareLink(pageId: String) {
        check("link-off")
        link = null
    }

    override fun pageVersions(pageId: String): List<PageVersion> {
        check("versions:$pageId")
        return versions
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ShareTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: ShareBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = ShareBackend()
        backend.base.trees = mapOf("w1" to com.notivelo.core.Tree(listOf(notebook("n1")), listOf(section("s1", "n1")), listOf(page("p1", "s1", "Hello"))))
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun anEmailLooksLikeOne() {
        assertTrue(ShareRules.emailOk("ann@example.com"))
        assertTrue(ShareRules.emailOk("  ann@example.com "))
        assertFalse(ShareRules.emailOk("ann@"))
        assertFalse(ShareRules.emailOk("ann example@x.io"))
    }

    @Test
    fun onlyOwnersAndAdminsInviteFromOutside() {
        assertTrue(ShareRules.canInviteOutside("owner"))
        assertTrue(ShareRules.canInviteOutside("admin"))
        assertFalse(ShareRules.canInviteOutside("member"))
        assertFalse(ShareRules.canInviteOutside(null))
    }

    @Test
    fun candidatesAreMembersMatchingWhoAreNotOnThePageOrMe() {
        val members = listOf(member("u1", "Me"), member("u2", "Ann Lee"), member("u3", "Anna Ray"), member("u4", "Bo", "annex@corp.io"))
        val shares = listOf(shareEntry("u2", "Ann Lee"))
        assertEquals(listOf("u3", "u4"), ShareRules.candidates(members, shares, "u1", "ann").map { it.id })
        assertTrue(ShareRules.candidates(members, shares, "u1", "  ").isEmpty())
        assertTrue(ShareRules.candidates(members, shares, "u1", "zzz").isEmpty())
    }

    @Test
    fun aViewerNeverEditsWhateverTheShareSays() {
        assertTrue(ShareRules.effectiveEdit(shareEntry("u2", "Ann"), "member"))
        assertFalse(ShareRules.effectiveEdit(shareEntry("u2", "Ann"), "viewer"))
        assertFalse(ShareRules.effectiveEdit(shareEntry("u2", "Ann", canEdit = false), "member"))
        assertEquals("u2@example.com", ShareRules.subline(shareEntry("u2", "Ann")))
        assertEquals("u2@example.com (not in the workspace)", ShareRules.subline(shareEntry("u2", "Ann", member = false)))
    }

    @Test
    fun theDialogLoadsPeopleInvitesAndTheLink() {
        backend.link = "https://app.example/s/zzz"
        val m = model()
        m.pages.open(TreeDialog.Share("p1"))
        m.pages.share.load("p1")
        val s = m.state.value.pages.share
        assertTrue(s.loaded)
        assertEquals(listOf("u2"), s.shares.map { it.userId })
        assertEquals("https://app.example/s/zzz", s.link)
    }

    @Test
    fun sharingAMemberOrAnEmailAddsThemAndSaysSo() {
        val m = model()
        m.pages.share.load("p1")
        m.pages.share.shareWithMember("p1", "u3", false)
        assertEquals("member:u3:false", backend.calls.last())
        assertEquals(listOf("u2", "u3"), m.state.value.pages.share.shares.map { it.userId })
        assertEquals("Shared", m.state.value.pages.share.message)
        m.pages.share.shareByEmail("p1", " new@example.com ", true)
        assertEquals("email:new@example.com:true", backend.calls.last())
        assertEquals(listOf("new@example.com"), m.state.value.pages.share.invites.map { it.email })
        assertEquals("Invite sent", m.state.value.pages.share.message)
    }

    @Test
    fun changingRemovingAndRevoking() {
        val m = model()
        m.pages.share.load("p1")
        m.pages.share.setEdit("p1", "u2", false)
        assertFalse(m.state.value.pages.share.shares.first().canEdit)
        m.pages.share.shareByEmail("p1", "new@example.com", true)
        m.pages.share.revokeInvite("p1", "new@example.com")
        assertTrue(m.state.value.pages.share.invites.isEmpty())
        m.pages.share.remove("p1", "u2")
        assertTrue(m.state.value.pages.share.shares.isEmpty())
        assertNull(m.state.value.pages.share.busy)
    }

    @Test
    fun theLinkTurnsOnAndOff() {
        val m = model()
        m.pages.share.load("p1")
        m.pages.share.setLink("p1", true)
        assertEquals("https://app.example/s/abc", m.state.value.pages.share.link)
        m.pages.share.setLink("p1", false)
        assertNull(m.state.value.pages.share.link)
        assertEquals(listOf("link-on", "link-off"), backend.calls.filter { it.startsWith("link") })
    }

    @Test
    fun aRefusedShareSaysWhyAndKeepsTheLists() {
        val m = model()
        m.pages.share.load("p1")
        backend.fail = BackendError.Other("Only owners and admins can invite people from outside.")
        m.pages.share.shareByEmail("p1", "x@example.com", true)
        assertEquals("Only owners and admins can invite people from outside.", m.state.value.pages.share.error)
        assertEquals(1, m.state.value.pages.share.shares.size)
        assertNull(m.state.value.pages.share.busy)
    }

    @Test
    fun historyListsVersionsAndLabelsThem() {
        backend.versions = listOf(
            PageVersion("v3", "Hello", "u2", "auto", "2026-12-01T10:00:00Z", "2026-12-01T10:00:05Z"),
            PageVersion("v2", "Hello", null, "restore", "2026-11-30T10:00:00Z", "2026-11-30T10:00:05Z"),
            PageVersion("v1", "Hello", "u1", "manual", "2026-11-29T10:00:00Z", "2026-11-29T10:00:05Z"),
        )
        val m = model()
        m.pages.history.load("p1")
        val h = m.state.value.pages.history
        assertTrue(h.loaded)
        assertEquals(listOf("v3", "v2", "v1"), h.versions.map { it.id })
        assertEquals(listOf("Auto-saved", "Before restore", "Saved"), h.versions.map { HistoryRules.reasonLabel(it) })
        assertFalse(HistoryRules.canRestore(0))
        assertTrue(HistoryRules.canRestore(1))
        assertEquals("you", HistoryRules.authorName(h.versions[2], mapOf("u1" to "Me"), "u1"))
        assertEquals("Ann", HistoryRules.authorName(h.versions[0], mapOf("u2" to "Ann"), "u1"))
        assertNull(HistoryRules.authorName(h.versions[1], emptyMap(), "u1"))
    }

    @Test
    fun closingKeepsTheFavourites() {
        val m = model()
        m.pages.toggleFavourite("p1")
        m.pages.open(TreeDialog.Share("p1"))
        m.pages.close()
        assertEquals(listOf("p1"), m.state.value.pages.favourites["w1"])
        assertEquals(PagesState(favourites = mapOf("w1" to listOf("p1"))), m.state.value.pages)
    }
}
