package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.workspace.LockText
import com.notivelo.app.ui.workspace.blockedMessage
import com.notivelo.core.LockKeepalive
import com.notivelo.core.LockedNotesStatus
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
import java.time.Instant
import java.time.ZoneId

class GateBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var unlocked = false
    var password = "secret1"
    var failures = 0u
    var blockedUntil: String? = null
    var lapsed = false
    val log = mutableListOf<String>()

    override fun lockedNotesStatus() = LockedNotesStatus(
        hasPassword = true, unlocked = unlocked, expiresAt = null, idleMs = 300000UL, lockedPages = 2u,
        failures = failures, blockedUntil = blockedUntil, triesBeforeLockout = 4u, devices = emptyList(),
    )

    override fun unlockLockedNotes(password: String): String {
        log += "unlock:$password"
        if (password != this.password) {
            failures++
            throw BackendError.Other("wrong_password")
        }
        unlocked = true
        return "2026-12-01T12:00:00Z"
    }

    override fun keepLockedNotesUnlocked(): LockKeepalive {
        log += "keepalive"
        if (lapsed) unlocked = false
        return LockKeepalive(unlocked, null)
    }

    override fun lockLockedNotes() {
        log += "lock"
        unlocked = false
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class LockedGateTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: GateBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = GateBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun theLockScreenReadsTheStatusAndAnUnlockedSignInOpensTheNextPage() {
        backend.unlocked = true
        val m = model()
        m.extras.checkLockStatus()
        assertTrue(m.state.value.extras.unlocked)
    }

    @Test
    fun theRightPasswordUnlocksAllLockedPages() {
        val m = model()
        m.extras.checkLockStatus()
        assertFalse(m.state.value.extras.unlocked)
        m.extras.unlockPages("secret1")
        assertTrue(m.state.value.extras.unlocked)
        assertNull(m.state.value.extras.gate.error)
        assertFalse(m.state.value.extras.gate.busy)
    }

    @Test
    fun aWrongPasswordSaysSoAndCountsTheTries() {
        val m = model()
        m.extras.unlockPages("nope")
        val g = m.state.value.extras.gate
        assertEquals("That password isn’t right.", g.error)
        assertEquals(1u, g.status?.failures)
        assertFalse(m.state.value.extras.unlocked)
        assertEquals("3 tries left before unlocking is paused for 15 minutes.", LockText.triesLeft(g.status!!.failures.toInt(), g.status!!.triesBeforeLockout.toInt() - 1))
    }

    @Test
    fun theKeepaliveKeepsItAndALapseLocksTheScreenAgain() {
        val m = model()
        m.extras.unlockPages("secret1")
        m.extras.lockKeepalive()
        assertTrue(m.state.value.extras.unlocked)
        backend.lapsed = true
        m.extras.lockKeepalive()
        assertFalse(m.state.value.extras.unlocked)
        assertEquals(listOf("unlock:secret1", "keepalive", "keepalive"), backend.log)
        m.extras.lockKeepalive()
        assertEquals("a lapsed unlock sends nothing more", 3, backend.log.size)
    }

    @Test
    fun goingToTheBackgroundLocksAgain() {
        val m = model()
        m.extras.unlockPages("secret1")
        m.extras.relock()
        assertFalse(m.state.value.extras.unlocked)
        assertTrue(backend.log.contains("lock"))
        m.extras.relock()
        assertEquals(1, backend.log.count { it == "lock" })
    }

    @Test
    fun thePauseAndTriesWordsMatchTheWeb() {
        val now = Instant.parse("2026-12-01T10:00:00Z")
        val zone = ZoneId.of("UTC")
        assertNull(LockText.blockedMessage(null, now, zone))
        assertNull(LockText.blockedMessage("2026-12-01T09:00:00Z", now, zone))
        assertTrue(LockText.blockedMessage("2026-12-01T10:15:00Z", now, zone)!!.startsWith("Too many wrong tries. You can try again at "))
        assertNull(LockText.triesLeft(0, 5))
        assertEquals("1 try left before unlocking is paused for 15 minutes.", LockText.triesLeft(4, 1))
        assertNull(LockText.triesLeft(5, 0))
    }
}
