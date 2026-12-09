package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.settings.ConnectedAppRules
import com.notivelo.core.ConnectedApp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import java.time.ZoneOffset
import java.util.Locale

class AppsBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var apps = mutableListOf(
        ConnectedApp("c1", "ChatGPT", null, listOf("notes:read", "notes:write"), "2026-11-20T10:00:00Z", "2026-12-01T08:00:00Z"),
        ConnectedApp("c2", "Claude", null, listOf("notes:read"), "2026-11-25T10:00:00Z", null),
    )
    var failDisconnect: BackendError? = null

    override fun connectedApps(): List<ConnectedApp> = apps.toList()
    override fun disconnectApp(clientId: String) {
        failDisconnect?.let { throw it }
        apps.removeAll { it.clientId == clientId }
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class ConnectedAppsTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: AppsBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = AppsBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun theSectionListsTheApps() {
        val m = model()
        m.account.loadConnectedApps()
        val c = m.state.value.account.connected
        assertEquals(true, c.loaded)
        assertEquals(listOf("ChatGPT", "Claude"), c.apps.map { it.name })
    }

    @Test
    fun revokingDisconnectsAndRereadsTheList() {
        val m = model()
        m.account.loadConnectedApps()
        m.account.disconnectApp(m.state.value.account.connected.apps.first())
        val c = m.state.value.account.connected
        assertEquals(listOf("Claude"), c.apps.map { it.name })
        assertNull(c.busyId)
        assertEquals("ChatGPT disconnected", m.state.value.notice)
    }

    @Test
    fun aFailedRevokeKeepsTheAppAndSaysWhy() {
        backend.failDisconnect = BackendError.Other("Not connected")
        val m = model()
        m.account.loadConnectedApps()
        m.account.disconnectApp(m.state.value.account.connected.apps.first())
        assertEquals(2, m.state.value.account.connected.apps.size)
        assertNull(m.state.value.account.connected.busyId)
        assertEquals("Not connected", m.state.value.notice)
    }

    @Test
    fun scopesAndDatesReadAsTheWebsLines() {
        assertEquals("Read your notes, write to your notes", ConnectedAppRules.scopeText(listOf("notes:read", "notes:write")))
        assertEquals("Read your notes only", ConnectedAppRules.scopeText(listOf("notes:read")))
        assertEquals("3 Dec 2026", ConnectedAppRules.day("2026-12-03T10:00:00Z", ZoneOffset.UTC, Locale.UK))
        assertEquals("garbage", ConnectedAppRules.day("garbage"))
        val used = ConnectedApp("c", "A", null, emptyList(), "2026-11-20T10:00:00Z", null)
        assertEquals(true, ConnectedAppRules.line(used).endsWith("Not used yet"))
    }
}
