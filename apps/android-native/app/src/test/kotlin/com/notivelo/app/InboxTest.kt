package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.notifications.InboxRules
import com.notivelo.app.ui.notifications.InboxTarget
import com.notivelo.core.AppNotification
import com.notivelo.core.NotificationPage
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

fun notification(id: String, read: Boolean = false, page: String? = null, task: String? = null, at: String = "2026-12-01T10:00:00Z") = AppNotification(
    id = id, kind = "mention", workspaceId = "w1", actorId = "u2", title = "Ann mentioned you", body = "in Weekly sync", link = null,
    pageId = page, taskId = task, createdAt = at, readAt = if (read) at else null, isRead = read,
)

class InboxBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var all = mutableListOf(
        notification("n3", page = "p1", at = "2026-12-01T12:00:00Z"),
        notification("n2", read = true, task = "t1", at = "2026-12-01T11:00:00Z"),
        notification("n1", at = "2026-12-01T10:00:00Z"),
    )
    var pageSize = 30
    var failMark: BackendError? = null
    val marked = mutableListOf<String>()
    var markedAll = 0

    private fun unread() = all.count { !it.isRead }

    override fun notifications(limit: UInt?, before: String?): NotificationPage {
        val older = all.filter { before == null || it.createdAt < before }
        val items = older.take(pageSize)
        return NotificationPage(items, unread().toUInt(), if (items.size >= pageSize) items.last().createdAt else null)
    }

    override fun unreadNotificationCount(): Int = unread()

    override fun markNotificationRead(id: String) {
        failMark?.let { throw it }
        marked += id
        all = all.map { if (it.id == id) notification(it.id, read = true, page = it.pageId, task = it.taskId, at = it.createdAt) else it }.toMutableList()
    }

    override fun markAllNotificationsRead() {
        markedAll++
        all = all.map { notification(it.id, read = true, page = it.pageId, task = it.taskId, at = it.createdAt) }.toMutableList()
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class InboxTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: InboxBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = InboxBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun theBadgeShowsTheUnreadCountOf99Plus() {
        assertNull(InboxRules.badge(0))
        assertEquals("3", InboxRules.badge(3))
        assertEquals("99", InboxRules.badge(99))
        assertEquals("99+", InboxRules.badge(100))
        assertEquals("Notifications", InboxRules.label(0))
        assertEquals("Notifications, 2 unread", InboxRules.label(2))
    }

    @Test
    fun theUnreadCountComesFromTheServer() {
        val m = model()
        m.account.refreshUnread()
        assertEquals(2, m.state.value.account.inbox.unread)
    }

    @Test
    fun openingLoadsTheNewestFirst() {
        val m = model()
        m.account.openInbox()
        val i = m.state.value.account.inbox
        assertTrue(i.open)
        assertFalse(i.loading)
        assertEquals(listOf("n3", "n2", "n1"), i.items.map { it.id })
        assertEquals(2, i.unread)
        assertNull(i.nextBefore)
        m.account.closeInbox()
        assertFalse(m.state.value.account.inbox.open)
    }

    @Test
    fun readingOneDropsTheBadgeAtOnceAndTellsTheServer() {
        val m = model()
        m.account.openInbox()
        m.account.markNotificationRead("n3")
        val i = m.state.value.account.inbox
        assertTrue(i.items.first { it.id == "n3" }.isRead)
        assertEquals(1, i.unread)
        assertEquals(listOf("n3"), backend.marked)
        // Reading what is read again changes nothing and asks nothing.
        m.account.markNotificationRead("n2")
        assertEquals(listOf("n3"), backend.marked)
        assertEquals(1, m.state.value.account.inbox.unread)
    }

    @Test
    fun aRefusedMarkPutsTheBadgeBack() {
        backend.failMark = BackendError.Other("Nope")
        val m = model()
        m.account.openInbox()
        m.account.markNotificationRead("n1")
        val i = m.state.value.account.inbox
        assertFalse(i.items.first { it.id == "n1" }.isRead)
        assertEquals(2, i.unread)
        assertEquals("Nope", m.state.value.notice)
    }

    @Test
    fun markAllReadClearsEverything() {
        val m = model()
        m.account.openInbox()
        m.account.markAllNotificationsRead()
        val i = m.state.value.account.inbox
        assertEquals(0, i.unread)
        assertTrue(i.items.all { it.isRead })
        assertEquals(1, backend.markedAll)
        m.account.markAllNotificationsRead()
        assertEquals(1, backend.markedAll)
    }

    @Test
    fun forYouHidesReadOnesUntilShown() {
        val items = listOf(notification("a"), notification("b", read = true), notification("c"))
        assertEquals(listOf("a", "c"), InboxRules.visible(items, showRead = false).map { it.id })
        assertEquals(listOf("a", "b", "c"), InboxRules.visible(items, showRead = true).map { it.id })
        assertEquals(1, InboxRules.readCount(items))
        assertTrue(InboxRules.showReadButton(items, showRead = false))
        // Nothing read loaded: no "Show read (0)"; once on, "Hide read" stays.
        val unread = listOf(notification("a"))
        assertFalse(InboxRules.showReadButton(unread, showRead = false))
        assertTrue(InboxRules.showReadButton(unread, showRead = true))
    }

    @Test
    fun clearingOneMarksItReadSoItLeavesTheList() {
        val m = model()
        m.account.openInbox()
        assertFalse(m.state.value.account.inbox.showRead)
        assertEquals(listOf("n3", "n1"), InboxRules.visible(m.state.value.account.inbox.items, false).map { it.id })
        m.account.markNotificationRead("n1")
        var i = m.state.value.account.inbox
        assertEquals(listOf("n3"), InboxRules.visible(i.items, i.showRead).map { it.id })
        assertEquals(2, InboxRules.readCount(i.items))
        assertEquals(listOf("n1"), backend.marked)
        m.account.showReadNotifications(true)
        i = m.state.value.account.inbox
        assertTrue(i.showRead)
        assertEquals(listOf("n3", "n2", "n1"), InboxRules.visible(i.items, i.showRead).map { it.id })
        // Session state: closing and reopening the panel keeps it.
        m.account.closeInbox()
        m.account.openInbox()
        assertTrue(m.state.value.account.inbox.showRead)
        m.account.showReadNotifications(false)
        // All read: nothing listed (the "all caught up" line and Show read (3)).
        m.account.markAllNotificationsRead()
        i = m.state.value.account.inbox
        assertTrue(InboxRules.visible(i.items, i.showRead).isEmpty())
        assertEquals(3, InboxRules.readCount(i.items))
    }

    @Test
    fun olderNotificationsAreAppendedWithoutRepeats() {
        backend.pageSize = 2
        val m = model()
        m.account.openInbox()
        assertEquals(listOf("n3", "n2"), m.state.value.account.inbox.items.map { it.id })
        assertEquals("2026-12-01T11:00:00Z", m.state.value.account.inbox.nextBefore)
        m.account.loadMoreNotifications()
        assertEquals(listOf("n3", "n2", "n1"), m.state.value.account.inbox.items.map { it.id })
        assertNull(m.state.value.account.inbox.nextBefore)
    }

    @Test
    fun aNotificationOpensItsPageThenItsTask() {
        assertEquals("p1", (InboxRules.target(notification("a", page = "p1", task = "t1")) as InboxTarget.Page).id)
        assertEquals("t1", (InboxRules.target(notification("b", task = "t1")) as InboxTarget.Task).id)
        assertTrue(InboxRules.target(notification("c")) === InboxTarget.None)
    }

    @Test
    fun signingOutDropsTheInbox() {
        val m = model()
        m.account.openInbox()
        m.account.showReadNotifications(true)
        m.signOut()
        assertFalse(m.state.value.account.inbox.showRead)
        assertEquals(0, m.state.value.account.inbox.items.size)
        assertFalse(m.state.value.account.inbox.open)
    }
}
