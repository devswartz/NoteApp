package com.notivelo.app

import com.notivelo.app.data.AppViewModel
import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.ui.settings.LockedRules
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

class LockBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    var has = true
    var unlocked = true
    var fail: BackendError? = null
    val sent = mutableListOf<String>()

    private fun status() = LockedNotesStatus(
        hasPassword = has, unlocked = unlocked, expiresAt = null, idleMs = 300000UL, lockedPages = 2u,
        failures = 0u, blockedUntil = null, triesBeforeLockout = 5u, devices = emptyList(),
    )

    override fun lockedNotesStatus(): LockedNotesStatus = status()
    override fun setLockedNotesPassword(password: String, currentPassword: String?): String? {
        fail?.let { throw it }
        sent += "set:$password:$currentPassword"
        has = true
        unlocked = true
        return null
    }
    override fun lockLockedNotes() {
        unlocked = false
    }
    override fun startLockedNotesReset(accountPassword: String) {
        fail?.let { throw it }
        sent += "start:$accountPassword"
    }
    override fun finishLockedNotesReset(code: String, newPassword: String) {
        fail?.let { throw it }
        sent += "finish:$code:$newPassword"
        unlocked = false
    }
}

@OptIn(ExperimentalCoroutinesApi::class)
class LockedNotesTest {
    private val dispatcher = UnconfinedTestDispatcher()
    private lateinit var backend: LockBackend

    @Before
    fun setUp() {
        Dispatchers.setMain(dispatcher)
        backend = LockBackend()
    }

    @After
    fun tearDown() = Dispatchers.resetMain()

    private fun model() = AppViewModel(backend, MemoryStore(refreshToken = "t"), dispatcher)

    @Test
    fun theStatusLoads() {
        val m = model()
        m.account.loadLockedNotes()
        val l = m.state.value.account.locked
        assertTrue(l.loaded)
        assertEquals(true, l.status?.hasPassword)
    }

    @Test
    fun changingSendsTheCurrentPasswordAndClosesTheDialog() {
        val m = model()
        m.account.loadLockedNotes()
        m.account.saveLockedPassword("newsecret", "oldsecret")
        assertEquals(listOf("set:newsecret:oldsecret"), backend.sent)
        val l = m.state.value.account.locked
        assertEquals(1, l.done)
        assertFalse(l.busy)
        assertEquals("Locked-notes password changed. Biometric unlock was turned off on every device.", m.state.value.notice)
    }

    @Test
    fun creatingSendsNoCurrentPassword() {
        backend.has = false
        val m = model()
        m.account.loadLockedNotes()
        m.account.saveLockedPassword("newsecret", "ignored")
        assertEquals(listOf("set:newsecret:null"), backend.sent)
        assertEquals("Locked-notes password set", m.state.value.notice)
    }

    @Test
    fun aWrongCurrentPasswordShowsUnderTheForm() {
        backend.fail = BackendError.Other("Incorrect password")
        val m = model()
        m.account.loadLockedNotes()
        m.account.saveLockedPassword("newsecret", "wrong")
        val l = m.state.value.account.locked
        assertEquals("Incorrect password", l.error)
        assertEquals(0, l.done)
        assertFalse(l.busy)
    }

    @Test
    fun lockNowLocksAndReadsAgain() {
        val m = model()
        m.account.loadLockedNotes()
        m.account.lockNotesNow()
        assertEquals(false, m.state.value.account.locked.status?.unlocked)
    }

    @Test
    fun resetAsksForTheCodeThenSetsTheNewPassword() {
        val m = model()
        m.account.loadLockedNotes()
        m.account.startLockedReset("signin")
        assertTrue(m.state.value.account.locked.codeSent)
        m.account.finishLockedReset(" 123456 ", "brandnew")
        assertEquals(listOf("start:signin", "finish:123456:brandnew"), backend.sent)
        val l = m.state.value.account.locked
        assertFalse(l.codeSent)
        assertEquals(1, l.done)
        assertNull(l.error)
    }

    @Test
    fun aRefusedSignInPasswordKeepsTheFirstStep() {
        backend.fail = BackendError.Other("Incorrect account password")
        val m = model()
        m.account.startLockedReset("nope")
        val l = m.state.value.account.locked
        assertFalse(l.codeSent)
        assertEquals("Incorrect account password", l.error)
    }

    @Test
    fun thePasswordRulesMatchTheWeb() {
        assertNull(LockedRules.error("", ""))
        assertEquals("Use at least 6 characters", LockedRules.error("abc", ""))
        assertEquals("The passwords didn’t match", LockedRules.error("abcdef", "abcdeg"))
        assertTrue(LockedRules.canSave("abcdef", "abcdef"))
        assertFalse(LockedRules.canSave("abcde", "abcde"))
        assertEquals("Set · 1 locked page", LockedRules.passwordLine(true, 1))
        assertEquals("Set · 3 locked pages", LockedRules.passwordLine(true, 3))
    }
}
