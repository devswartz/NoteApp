package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.SessionStore
import com.notivelo.app.ui.notifications.CatchUpRules
import com.notivelo.app.ui.notifications.InboxTab
import com.notivelo.app.ui.notifications.MentionNotice
import com.notivelo.app.ui.notifications.ReturnRules
import com.notivelo.core.BellTab
import com.notivelo.core.CatchUpCounts
import com.notivelo.core.CatchUpFeed
import com.notivelo.core.CatchUpGroup
import com.notivelo.core.CatchUpPageRow
import com.notivelo.core.CatchUpSettings
import com.notivelo.core.CatchUpSettingsChange
import com.notivelo.core.CatchUpTabCount
import com.notivelo.core.FollowEntry
import com.notivelo.core.FollowLevel
import com.notivelo.core.FollowLevels
import com.notivelo.core.MentionCatchUp
import com.notivelo.core.ReturnSummary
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
import java.time.Instant

private val noCounts = CatchUpCounts(0u, 0u, 0u, 0u, 0u, 0u, 0u)

fun cuRow(id: String, title: String = "Page $id", who: String = "Ann, Sam", at: String = "2026-12-09T13:00:00Z", snippet: String? = "Ship it") =
    CatchUpPageRow(id, title, who, listOf("u2"), at, noCounts.copy(comments = 3u, edits = 1u), "3 comments · edited", snippet, false)

fun cuFeed(vararg groups: CatchUpGroup, total: Int? = null, next: String? = null, offline: Boolean = false) = CatchUpFeed(
    supported = true, enabled = true, offline = offline, generatedAt = "2026-12-09T15:31:29.797Z", groups = groups.toList(),
    totalPages = (total ?: groups.sumOf { it.pages.size }).toUInt(), nextCursor = next,
)

fun cuGroup(nb: String?, title: String, vararg rows: CatchUpPageRow) = CatchUpGroup(nb, title, "w1", rows.toList())

fun cuCount(supported: Boolean = true, enabled: Boolean = true, pages: Int = 3, toast: Boolean = true) =
    CatchUpTabCount(supported, enabled, toast && enabled, pages.toUInt(), 14u, 2u)

class CatchUpRulesTest {
    @Test fun theTabShowsOnlyWhenSupportedAndOn() {
        assertFalse(CatchUpRules.tabShown(null))
        assertFalse(CatchUpRules.tabShown(cuCount(supported = false, enabled = false)))
        assertFalse(CatchUpRules.tabShown(cuCount(enabled = false)))
        assertTrue(CatchUpRules.tabShown(cuCount()))
        assertEquals(InboxTab.ForYou, CatchUpRules.tab(InboxTab.CatchUp, cuCount(enabled = false)))
        assertEquals(InboxTab.CatchUp, CatchUpRules.tab(InboxTab.CatchUp, cuCount()))
        assertEquals(InboxTab.ForYou, CatchUpRules.tab(InboxTab.ForYou, cuCount()))
    }

    @Test fun theQuietCountIsPagesAndHiddenForNone() {
        assertNull(CatchUpRules.tabCount(cuCount(pages = 0)))
        assertEquals("3", CatchUpRules.tabCount(cuCount(pages = 3)))
        assertEquals("99+", CatchUpRules.tabCount(cuCount(pages = 120)))
        assertNull(CatchUpRules.tabCount(cuCount(enabled = false, pages = 3)))
    }

    @Test fun whoAndWhenReadAsOneLine() {
        val now = Instant.parse("2026-12-09T15:00:00Z")
        assertEquals("Ann, Sam · 2h ago", CatchUpRules.whoLine("Ann, Sam", "2026-12-09T13:00:00Z", now))
        assertEquals("5m ago", CatchUpRules.whoLine("", "2026-12-09T14:55:00Z", now))
        assertEquals("Ann", CatchUpRules.whoLine("Ann", "not a time", now))
        assertEquals("just now", CatchUpRules.whoLine(" ", "2026-12-09T15:00:00Z", now))
    }

    @Test fun seenNeedsAVisiblePageTheForegroundAndCatchUpOn() {
        assertTrue(CatchUpRules.seenAllowed("p1", true, true, cuCount()))
        assertFalse(CatchUpRules.seenAllowed(null, true, true, cuCount()))
        assertFalse(CatchUpRules.seenAllowed("p1", false, true, cuCount()))
        assertFalse(CatchUpRules.seenAllowed("p1", true, false, cuCount()))
        assertFalse(CatchUpRules.seenAllowed("p1", true, true, cuCount(enabled = false)))
        assertFalse(CatchUpRules.seenAllowed("p1", true, true, null))
        assertEquals(3_000L, CatchUpRules.SEEN_MS)
    }

    @Test fun markReadTakesPagesNotebooksOrAllOffTheList() {
        val f = cuFeed(cuGroup("nb1", "Projects", cuRow("p1"), cuRow("p2")), cuGroup(null, "Shared with me", cuRow("p3")), total = 5, next = "c")
        val page = CatchUpRules.drop(f, "p1")
        assertEquals(listOf("p2"), page.groups[0].pages.map { it.pageId })
        assertEquals(4u, page.totalPages)
        val nb = CatchUpRules.drop(f, "nb1")
        assertEquals(listOf("Shared with me"), nb.groups.map { it.title })
        assertEquals(3u, nb.totalPages)
        val last = CatchUpRules.drop(f, "p3")
        assertEquals(1, last.groups.size)
        assertTrue(CatchUpRules.drop(f, "all").groups.isEmpty())
        assertFalse(CatchUpRules.canMarkAll(CatchUpRules.drop(f, "all")))
        assertTrue(CatchUpRules.canMarkAll(f))
    }

    @Test fun moreSaysHowManyAreLeft() {
        val one = cuFeed(cuGroup("nb1", "Projects", cuRow("p1")), total = 2, next = "c")
        assertEquals("+1 more page", CatchUpRules.moreText(one))
        assertEquals("+4 more pages", CatchUpRules.moreText(one.copy(totalPages = 5u)))
        assertEquals("More pages", CatchUpRules.moreText(one.copy(totalPages = 1u)))
        assertNull(CatchUpRules.moreText(one.copy(nextCursor = null)))
    }

    @Test fun morePagesJoinTheirNotebookWithoutRepeats() {
        val a = cuFeed(cuGroup("nb1", "Projects", cuRow("p1")), total = 3, next = "c")
        val b = cuFeed(cuGroup("nb1", "Projects", cuRow("p1"), cuRow("p2")), cuGroup("nb2", "Home", cuRow("p3")), total = 3, next = null)
        val all = CatchUpRules.append(a, b)
        assertEquals(listOf("Projects", "Home"), all.groups.map { it.title })
        assertEquals(listOf("p1", "p2"), all.groups[0].pages.map { it.pageId })
        assertNull(all.nextCursor)
    }

    @Test fun followShowsOnlyForASharedNotebookWithCatchUpOn() {
        val levels = FollowLevels(true, listOf(FollowEntry("nb1", false, "Projects", "w1", FollowLevel.ALL), FollowEntry("pg", true, "Doc", null, FollowLevel.CATCH_UP)))
        assertEquals(FollowLevel.ALL, CatchUpRules.followLevel(cuCount(), levels, "nb1"))
        assertNull(CatchUpRules.followLevel(cuCount(), levels, "nb-private"))
        assertNull(CatchUpRules.followLevel(cuCount(), levels, "pg"))
        assertNull(CatchUpRules.followLevel(cuCount(enabled = false), levels, "nb1"))
        assertNull(CatchUpRules.followLevel(cuCount(supported = false, enabled = false), FollowLevels(false, emptyList()), "nb1"))
        assertEquals("Changes collect quietly in Catch up", CatchUpRules.levelNote(FollowLevel.CATCH_UP))
        assertEquals(FollowLevel.MUTED, CatchUpRules.withLevel(levels, "nb1", FollowLevel.MUTED)!!.items[0].level)
    }
}

class ReturnRulesTest {
    private fun mention(count: Int = 1) = MentionCatchUp(count.toUInt(), "n1", "Ann mentioned you in “Roadmap”", "Roadmap", "/w/w1/p/pg", "pg", "2026-12-09T10:00:00.000Z", 4u)

    @Test fun awayIsMeasuredFromLeaving() {
        assertEquals(0uL, ReturnRules.awaySecs(null, 1_000_000))
        assertEquals(0uL, ReturnRules.awaySecs(2_000_000, 1_000_000))
        assertEquals(9uL * 3600uL, ReturnRules.awaySecs(0, 9L * 3600 * 1000))
    }

    @Test fun noSummaryOrAnOpenPanelShowsNoToast() {
        assertNull(ReturnRules.notice(null, false))
        val s = ReturnSummary("14 changes in 3 notebooks", null, 14u, 3u, 5u, BellTab.CATCH_UP)
        assertNull(ReturnRules.notice(s, true))
        assertNotNull(ReturnRules.notice(s, false))
    }

    @Test fun catchUpOnlyOpensTheCatchUpTabAndOffersDontShowAgain() {
        val n = ReturnRules.notice(ReturnSummary("14 changes in 3 notebooks", null, 14u, 3u, 5u, BellTab.CATCH_UP), false)!!
        assertEquals("14 changes in 3 notebooks", n.text)
        assertTrue(n.openCatchUp)
        assertTrue(n.hasCatchUp)
        assertEquals(ReturnRules.Open.Panel(InboxTab.CatchUp), ReturnRules.open(n))
    }

    @Test fun oneMentionAloneIsTodaysNotice() {
        val n = ReturnRules.notice(ReturnSummary("You were mentioned in “Roadmap”", mention(), 0u, 0u, 0u, BellTab.FOR_YOU), false)!!
        assertFalse(n.hasCatchUp)
        assertFalse(n.openCatchUp)
        assertEquals(ReturnRules.Open.Mention("n1", "/w/w1/p/pg"), ReturnRules.open(n))
    }

    @Test fun mentionsAndChangesOpenForYou() {
        val n = ReturnRules.notice(ReturnSummary("2 mentions · 14 changes in 3 notebooks", mention(2), 14u, 3u, 5u, BellTab.FOR_YOU), false)!!
        assertTrue(n.hasCatchUp)
        assertEquals(ReturnRules.Open.Panel(InboxTab.ForYou), ReturnRules.open(n))
        assertEquals(ReturnRules.Open.Panel(InboxTab.ForYou), ReturnRules.open(MentionNotice("x", 1, "n1", null)))
    }
}

/** A server with Catch up: answers and records. */
class CatchUpBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var count = cuCount()
    var feed = cuFeed(cuGroup("nb1", "Projects", cuRow("p1"), cuRow("p2")), cuGroup(null, "Shared with me", cuRow("p3")))
    var summary: ReturnSummary? = null
    var follow = FollowLevels(true, listOf(FollowEntry("nb1", false, "Projects", "w1", FollowLevel.CATCH_UP)))
    var settings = CatchUpSettings(true, true, true, true, true)
    val reads = mutableListOf<Pair<String, String>>()
    val seen = mutableListOf<String>()
    val aways = mutableListOf<ULong>()
    val changes = mutableListOf<CatchUpSettingsChange>()
    val scopes = mutableListOf<String?>()

    override fun catchUpCount() = count
    override fun catchUpFeed(cursor: String?, scope: String?): CatchUpFeed {
        scopes += scope
        return feed
    }
    override fun catchUpMarkRead(scope: String, upTo: String) {
        reads += scope to upTo
    }
    override fun catchUpPageSeen(pageId: String) {
        seen += pageId
    }
    override fun followLevels() = follow
    override fun setFollowLevel(id: String, level: FollowLevel): FollowEntry = follow.items.first { it.id == id }.copy(level = level)
    override fun catchUpSettings() = settings
    override fun updateCatchUpSettings(change: CatchUpSettingsChange): CatchUpSettings {
        changes += change
        settings = settings.copy(toast = change.toast ?: settings.toast, catchUp = change.catchUp ?: settings.catchUp)
        return settings
    }
    override fun catchUpReturnSummary(awaySecs: ULong, mentionsSeenAfter: String?): ReturnSummary? {
        aways += awaySecs
        return summary
    }
}

/** A store that keeps the time the app left. */
class LeftStore(var left: Long? = null) : SessionStore by MemoryStore(refreshToken = "t") {
    override var leftAt: Long?
        get() = left
        set(value) {
            left = value
        }
}

@OptIn(ExperimentalCoroutinesApi::class)
class CatchUpFlowTest {
    private val dispatcher = UnconfinedTestDispatcher()

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    @Test
    fun todaysServerShowsNothingNew() {
        val m = AppViewModel(InboxBackend(), MemoryStore(refreshToken = "t"), dispatcher)
        m.account.refreshCatchUpCount()
        val cu = m.state.value.account.inbox.catchUp
        assertFalse(CatchUpRules.tabShown(cu.count))
        // Asked for Catch up, the panel stays on For you.
        m.account.openCatchUp(null)
        assertEquals(InboxTab.ForYou, m.state.value.account.inbox.tab)
        m.account.loadFollowLevels()
        assertNull(CatchUpRules.followLevel(m.state.value.account.inbox.catchUp.count, m.state.value.account.inbox.catchUp.follow, "nb1"))
        m.account.loadCatchUpSettings()
        assertFalse(m.state.value.account.inbox.catchUp.settings!!.supported)
    }

    @Test
    fun theTabListsMarksReadAndReportsSeen() {
        val b = CatchUpBackend()
        val m = AppViewModel(b, MemoryStore(refreshToken = "t"), dispatcher)
        m.account.openCatchUp(null)
        var i = m.state.value.account.inbox
        assertTrue(i.open)
        assertEquals(InboxTab.CatchUp, i.tab)
        assertEquals(3, CatchUpRules.shownPages(i.catchUp.feed))
        m.account.markCatchUpRead("p1")
        assertEquals(listOf("p1" to "2026-12-09T15:31:29.797Z"), b.reads)
        m.account.markCatchUpRead("nb1")
        i = m.state.value.account.inbox
        assertEquals(listOf("Shared with me"), i.catchUp.feed!!.groups.map { it.title })
        m.account.catchUpPageSeen("p3")
        assertEquals(listOf("p3"), b.seen)
        assertTrue(m.state.value.account.inbox.catchUp.feed!!.groups.isEmpty())
        // Catch up turned off: the tab goes, no more seen calls.
        b.count = cuCount(enabled = false)
        m.account.refreshCatchUpCount()
        assertEquals(InboxTab.ForYou, m.state.value.account.inbox.tab)
        m.account.catchUpPageSeen("p2")
        assertEquals(listOf("p3"), b.seen)
    }

    @Test
    fun catchUpOnThisNotebookScopesTheList() {
        val b = CatchUpBackend()
        val m = AppViewModel(b, MemoryStore(refreshToken = "t"), dispatcher)
        m.account.openCatchUp("nb1")
        assertEquals("nb1", b.scopes.last())
        assertEquals("Projects", m.state.value.account.inbox.catchUp.scopeName)
        m.account.loadFollowLevels()
        m.account.setFollowLevel("nb1", FollowLevel.ALL)
        assertEquals(FollowLevel.ALL, CatchUpRules.followLevel(m.state.value.account.inbox.catchUp.count, m.state.value.account.inbox.catchUp.follow, "nb1"))
    }

    @Test
    fun theReturnToastIsOnePerReturnAndCanBeTurnedOff() {
        val b = CatchUpBackend()
        b.summary = ReturnSummary("14 changes in 2 notebooks", null, 14u, 2u, 5u, BellTab.CATCH_UP)
        val store = LeftStore(left = System.currentTimeMillis() - 9L * 3600 * 1000)
        val m = AppViewModel(b, store, dispatcher)
        // Sign-in asked once, with the time away, and used it up.
        assertEquals(1, b.aways.size)
        assertTrue(b.aways[0] >= 9uL * 3600uL - 5uL)
        assertNull(store.left)
        val n = m.state.value.account.inbox.mention!!
        assertEquals("14 changes in 2 notebooks", n.text)
        assertTrue(n.hasCatchUp)
        m.account.catchUpToastOff()
        assertNull(m.state.value.account.inbox.mention)
        assertEquals(false, b.changes.single().toast)
        // Leaving sets the time again.
        m.onBackground()
        assertNotNull(store.left)
    }

    @Test
    fun theToastOpensTheCatchUpTab() {
        val b = CatchUpBackend()
        b.summary = ReturnSummary("14 changes in 2 notebooks", null, 14u, 2u, 5u, BellTab.CATCH_UP)
        val m = AppViewModel(b, LeftStore(), dispatcher)
        m.account.openMention()
        val i = m.state.value.account.inbox
        assertTrue(i.open)
        assertEquals(InboxTab.CatchUp, i.tab)
        assertNull(i.mention)
    }
}
