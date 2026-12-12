package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.ui.workspace.ActivityRules
import com.notivelo.core.ActivityEntry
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
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Locale

fun activity(id: Long, at: String, type: String = "page", target: String = "p1", actor: String? = "u1") =
    ActivityEntry(id, "w1", actor, "edited", type, target, "edited page “A”", at)

class ActivityBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var all = (1L..5L).map { activity(it, "2026-12-01T1$it:00:00Z") }.reversed()
    val asked = mutableListOf<Pair<UInt?, Long?>>()

    override fun activity(workspaceId: String, limit: UInt?, before: Long?): List<ActivityEntry> {
        asked += limit to before
        return all.filter { before == null || it.id < before }.take(2)
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ActivityTest {
    private val dispatcher = UnconfinedTestDispatcher()

    @Before
    fun setUp() = Dispatchers.setMain(dispatcher)

    @After
    fun tearDown() = Dispatchers.resetMain()

    private val today = LocalDate.of(2026, 12, 1)

    @Test
    fun daysAreTodayYesterdayThenTheDate() {
        assertEquals("Today", ActivityRules.dayLabel("2026-12-01T09:00:00Z", today, ZoneOffset.UTC, Locale.UK))
        assertEquals("Yesterday", ActivityRules.dayLabel("2026-11-30T23:59:00Z", today, ZoneOffset.UTC, Locale.UK))
        assertEquals("Friday, 27 November", ActivityRules.dayLabel("2026-11-27T10:00:00Z", today, ZoneOffset.UTC, Locale.UK))
        assertEquals("", ActivityRules.dayLabel("garbage", today, ZoneOffset.UTC, Locale.UK))
        assertEquals("09:05", ActivityRules.time("2026-12-01T09:05:00Z", ZoneOffset.UTC))
    }

    @Test
    fun entriesGroupInRunsOfOneDay() {
        val list = listOf(
            activity(5, "2026-12-01T12:00:00Z"), activity(4, "2026-12-01T10:00:00Z"),
            activity(3, "2026-11-30T12:00:00Z"), activity(2, "2026-12-01T08:00:00Z"),
        )
        val groups = ActivityRules.byDay(list, today, ZoneOffset.UTC, Locale.UK)
        assertEquals(listOf("Today", "Yesterday", "Today"), groups.map { it.first })
        assertEquals(listOf(2, 1, 1), groups.map { it.second.size })
    }

    @Test
    fun onlyKnownPagesAndTasksOpen() {
        assertTrue(ActivityRules.clickable(activity(1, "x", "page", "p1"), setOf("p1")))
        assertFalse(ActivityRules.clickable(activity(1, "x", "page", "gone"), setOf("p1")))
        assertTrue(ActivityRules.clickable(activity(1, "x", "task", "t9"), emptySet()))
        assertFalse(ActivityRules.clickable(activity(1, "x", "member", "u2"), setOf("u2")))
    }

    @Test
    fun theFeedLoadsThenAppendsOlderByTheOldestId() {
        val backend = ActivityBackend()
        val m = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)
        m.account.loadActivity()
        var a = m.state.value.account.activity
        assertTrue(a.loaded)
        assertEquals(listOf(5L, 4L), a.entries.map { it.id })
        assertEquals("w1", a.workspaceId)
        m.account.loadOlderActivity()
        a = m.state.value.account.activity
        assertEquals(listOf(5L, 4L, 3L, 2L), a.entries.map { it.id })
        assertEquals(null to null, backend.asked.first().let { null to it.second })
        assertEquals(4L, backend.asked.last().second)
    }

    @Test
    fun olderEntriesAlreadyShownAreDropped() {
        val shown = listOf(activity(5, "a"), activity(4, "b"))
        assertEquals(listOf(5L, 4L, 3L), ActivityRules.append(shown, listOf(activity(4, "b"), activity(3, "c"))).map { it.id })
    }
}
