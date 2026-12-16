package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.workspace.JoinText
import com.notivelo.app.ui.workspace.inviteToken
import com.notivelo.core.AcceptedInvite
import com.notivelo.core.InviteInfo
import com.notivelo.core.InvitedPage
import com.notivelo.core.PageShares
import com.notivelo.core.SharedPageEntry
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

class ExtrasBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var info = InviteInfo("w2", "Team Two", "Sam", "demo@example.com", "member", false, null)
    var lookupFailure: BackendError? = null
    var acceptFailure: BackendError? = null
    var shared = mutableListOf(
        SharedPageEntry("p9", "Plan", "📝", "w9", "Other", false, true, "Sam", "2026-12-01T10:00:00Z"),
    )
    val log = mutableListOf<String>()

    override fun inviteInfo(token: String): InviteInfo {
        log += "info:$token"
        lookupFailure?.let { throw it }
        return info
    }

    override fun acceptInvite(token: String): AcceptedInvite {
        log += "accept:$token"
        acceptFailure?.let { throw it }
        return AcceptedInvite(info.workspaceId, info.page?.id)
    }

    override fun sharedPages(): List<SharedPageEntry> = shared.toList()

    override fun removePageShare(pageId: String, userId: String): PageShares {
        log += "unshare:$pageId:$userId"
        shared.removeAll { it.id == pageId }
        return PageShares(emptyList(), emptyList())
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ExtrasTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: ExtrasBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = ExtrasBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun theTokenIsTakenFromALinkOrPlainText() {
        assertEquals("abc123", inviteToken("https://app.notiveloapp.com/invite/abc123"))
        assertEquals("abc123", inviteToken("  https://x.test/invites/abc123/?utm=1#top "))
        assertEquals("abc123", inviteToken("abc123"))
        assertEquals("abc123", inviteToken("https://x.test/join/abc123"))
        assertEquals("", inviteToken("   "))
    }

    @Test
    fun lookingUpALinkShowsWhatItIsFor() {
        val m = model()
        m.extras.openJoin(null)
        m.extras.setJoinText("https://x.test/invite/tok1")
        m.extras.lookUpInvite()
        val j = m.state.value.extras.join!!
        assertEquals(listOf("info:tok1"), backend.log)
        assertEquals("tok1", j.token)
        assertEquals("Sam invited you to “Team Two”", JoinText.headline(j.info!!))
        assertEquals("You join as member.", JoinText.detail(j.info!!))
        assertFalse(j.busy)
    }

    @Test
    fun aLinkThatWasOpenedIsLookedUpAtOnce() {
        val m = model()
        m.extras.openJoin("tok2")
        assertEquals(listOf("info:tok2"), backend.log)
        assertNotNull(m.state.value.extras.join?.info)
    }

    @Test
    fun acceptingJoinsTheWorkspaceAndClosesTheDialog() {
        val m = model()
        m.extras.openJoin("tok3")
        m.extras.acceptInvite()
        assertTrue(backend.log.contains("accept:tok3"))
        assertNull(m.state.value.extras.join)
        assertEquals("You joined “Team Two”", m.state.value.notice)
    }

    @Test
    fun aPageInviteNamesThePage() {
        backend.info = backend.info.copy(page = InvitedPage("p1", "", true))
        val m = model()
        m.extras.openJoin("tok4")
        val i = m.state.value.extras.join!!.info!!
        assertEquals("Sam shared “Untitled” with you", JoinText.headline(i))
        assertEquals("In “Team Two”. You can edit it.", JoinText.detail(i))
        assertEquals("Open the page", JoinText.confirmLabel(i, false))
        assertEquals("The page is shared with you", JoinText.joinedNotice(i))
    }

    @Test
    fun anExpiredInviteCannotBeAccepted() {
        backend.info = backend.info.copy(expired = true)
        val m = model()
        m.extras.openJoin("tok5")
        m.extras.acceptInvite()
        assertFalse(backend.log.any { it.startsWith("accept") })
        assertNotNull(m.state.value.extras.join)
    }

    @Test
    fun refusalsShowInTheDialog() {
        val m = model()
        backend.lookupFailure = BackendError.Other("This invite is no longer valid.")
        m.extras.openJoin("bad")
        assertEquals("This invite is no longer valid.", m.state.value.extras.join?.error)
        backend.lookupFailure = null
        m.extras.setJoinText("good")
        m.extras.lookUpInvite()
        backend.acceptFailure = BackendError.Other("Sign in with the invited address.")
        m.extras.acceptInvite()
        assertEquals("Sign in with the invited address.", m.state.value.extras.join?.error)
        assertFalse(m.state.value.extras.join!!.busy)
        m.extras.closeJoin()
        assertNull(m.state.value.extras.join)
    }

    @Test
    fun sharedWithMeLoadsAtSignInAndARemovalEndsYourShare() {
        val m = model()
        assertEquals(listOf("p9"), m.state.value.extras.shared.map { it.id })
        m.extras.removeShared("p9")
        assertTrue(backend.log.contains("unshare:p9:u1"))
        assertTrue(m.state.value.extras.shared.isEmpty())
        assertEquals("Removed from Shared with me", m.state.value.notice)
    }
}
