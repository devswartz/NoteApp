package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.settings.NotificationRules
import com.notivelo.core.NotificationSettings
import com.notivelo.core.NotificationSettingsChange
import com.notivelo.core.QuietHours
import com.notivelo.core.TestNotificationResult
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

class NotifBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var settings = NotificationSettings("Europe/London", true, "09:00", false, "08:00")
    var quiet = listOf(QuietHours("w1", "22:00", "07:00"))
    var feed = false
    var failUpdate: BackendError? = null
    var sent = 2u
    val calls = mutableListOf<String>()

    override fun notificationSettings() = settings
    override fun updateNotificationSettings(change: NotificationSettingsChange): NotificationSettings {
        calls += "update"
        failUpdate?.let { throw it }
        settings = NotificationRules.merge(settings, change)
        return settings
    }

    override fun quietHours() = quiet
    override fun setQuietHours(workspaceId: String, start: String, end: String): QuietHours {
        calls += "quiet:$workspaceId:$start-$end"
        return QuietHours(workspaceId, start, end)
    }

    override fun clearQuietHours(workspaceId: String) {
        calls += "clear:$workspaceId"
    }

    override fun calendarFeedEnabled() = feed
    override fun resetCalendarFeed(): String {
        calls += "reset"
        feed = true
        return "https://app.example/calendar/abc.ics"
    }

    override fun disableCalendarFeed() {
        calls += "disable"
        feed = false
    }

    override fun sendTestNotification() = TestNotificationResult(sent, 0u, 0u)
}

@OptIn(ExperimentalCoroutinesApi::class)
class NotificationsSettingsTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: NotifBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = NotifBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    private fun change(email: Boolean? = null, tz: String? = null, digest: Boolean? = null) = NotificationSettingsChange(tz, email, null, digest, null)

    @Test
    fun theSectionLoadsSettingsQuietHoursAndTheFeed() {
        val m = model()
        m.account.loadNotifications()
        val n = m.state.value.account.notifications
        assertTrue(n.loaded)
        assertEquals("Europe/London", n.settings?.timeZone)
        assertEquals(1, n.quiet.size)
        assertEquals(false, n.feedEnabled)
    }

    @Test
    fun aSettingShowsAtOnceAndTheAnswerReplacesIt() {
        val m = model()
        m.account.loadNotifications()
        m.account.saveNotificationSettings(change(email = false, tz = "Asia/Tokyo"))
        val s = m.state.value.account.notifications.settings!!
        assertEquals(false, s.emailEnabled)
        assertEquals("Asia/Tokyo", s.timeZone)
        assertEquals("09:00", s.defaultReminderTime)
    }

    @Test
    fun aRefusedSettingIsPutBackWithAToast() {
        backend.failUpdate = BackendError.Other("Unknown time zone")
        val m = model()
        m.account.loadNotifications()
        m.account.saveNotificationSettings(change(tz = "Mars/Olympus"))
        assertEquals("Europe/London", m.state.value.account.notifications.settings?.timeZone)
        assertEquals("Unknown time zone", m.state.value.notice)
    }

    @Test
    fun quietHoursTurnOnWithTheDefaultWindowAndOff() {
        val m = model()
        m.account.loadNotifications()
        m.account.setQuietHours("w2", NotificationRules.QUIET_START, NotificationRules.QUIET_END)
        assertEquals(listOf("w1", "w2"), m.state.value.account.notifications.quiet.map { it.workspaceId }.sorted())
        m.account.setQuietHours("w2", "23:00", "06:30")
        assertEquals("23:00", m.state.value.account.notifications.quiet.first { it.workspaceId == "w2" }.start)
        assertEquals(2, m.state.value.account.notifications.quiet.size)
        m.account.clearQuietHours("w1")
        assertEquals(listOf("w2"), m.state.value.account.notifications.quiet.map { it.workspaceId })
        assertTrue("clear:w1" in backend.calls)
    }

    @Test
    fun theCalendarFeedLinkIsShownOnceThenGone() {
        val m = model()
        m.account.loadNotifications()
        m.account.resetCalendarFeed()
        var n = m.state.value.account.notifications
        assertEquals(true, n.feedEnabled)
        assertEquals("https://app.example/calendar/abc.ics", n.feedUrl)
        m.account.dismissCalendarFeedUrl()
        assertNull(m.state.value.account.notifications.feedUrl)
        m.account.disableCalendarFeed()
        n = m.state.value.account.notifications
        assertEquals(false, n.feedEnabled)
        assertNull(n.feedUrl)
    }

    @Test
    fun theTestToastSaysWhereItWent() {
        val m = model()
        m.account.sendTestNotification()
        assertEquals("Test sent to 2 destinations", m.state.value.notice)
        assertEquals("Test sent to 1 destination", NotificationRules.testMessage(1))
        assertTrue(NotificationRules.testMessage(0).startsWith("Nothing to send to"))
    }

    @Test
    fun timesParseAndFormat() {
        assertEquals("07:05", NotificationRules.time(7, 5))
        assertEquals(22 to 30, NotificationRules.parse("22:30"))
        assertEquals(0 to 0, NotificationRules.parse("garbage"))
        assertEquals(9 to 0, NotificationRules.parse("9"))
    }

    @Test
    fun theZoneListIsRegionZonesPlusTheCurrentAndDeviceOnes() {
        val zones = NotificationRules.zones(listOf("Europe/Paris", "Etc/GMT+1", "UTC", "America/New_York", "SystemV/AST4"), "Pacific/Fiji", "Europe/Paris")
        assertEquals(listOf("America/New_York", "Europe/Paris", "Pacific/Fiji", "UTC"), zones)
        assertFalse("Etc/GMT+1" in zones)
    }
}
