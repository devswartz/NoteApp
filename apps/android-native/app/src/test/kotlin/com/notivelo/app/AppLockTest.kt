package com.notivelo.app

import com.notivelo.app.ui.palette.AppLockRules
import com.notivelo.app.ui.palette.AppLockState
import com.notivelo.app.ui.palette.PaletteCommands
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The optional app lock: when it comes back, and the unlock / turn-on flow with a fake device check. */
class AppLockTest {
    private fun lock(answer: Boolean, message: String? = null): Pair<AppLockState, MutableList<String>> {
        val asked = mutableListOf<String>()
        val state = AppLockState(null) { reason, done -> asked += reason; done(answer, message) }
        return state to asked
    }

    @Test fun `comes back after more than a minute in the background`() {
        assertFalse(AppLockRules.shouldLock(true, 0L, 60_000L))
        assertTrue(AppLockRules.shouldLock(true, 0L, 60_001L))
        assertFalse(AppLockRules.shouldLock(false, 0L, 120_000L))
        assertFalse(AppLockRules.shouldLock(true, null, 120_000L))
    }

    @Test fun `turning it on asks once and keeps it off when the check fails`() {
        val (denied, askedDenied) = lock(false, "Cancelled")
        denied.turn(true)
        assertFalse(denied.enabled)
        assertEquals("Cancelled", denied.error)
        assertEquals(listOf("Turn on the app lock"), askedDenied)
        val (ok, _) = lock(true)
        ok.turn(true)
        assertTrue(ok.enabled)
        assertFalse(ok.locked)
        assertNull(ok.error)
    }

    @Test fun `locks on return, unlocks on a good check, stays locked on a bad one`() {
        val (state, asked) = lock(true)
        state.turn(true)
        state.onStop(1_000L)
        state.onStart(30_000L)
        assertFalse(state.locked)
        state.onStop(1_000L)
        state.onStart(100_000L)
        assertTrue(state.locked)
        state.unlock()
        assertFalse(state.locked)
        assertEquals(listOf("Turn on the app lock", "Unlock Notivelo"), asked)
        val (bad, _) = lock(false, "Too many tries")
        bad.turn(false)
        assertFalse(bad.enabled)
    }

    @Test fun `lock now needs the lock to be on and turning it off unlocks`() {
        val (state, _) = lock(true)
        state.lockNow()
        assertFalse(state.locked)
        state.turn(true)
        state.lockNow()
        assertTrue(state.locked)
        state.turn(false)
        assertFalse(state.locked)
        assertFalse(state.enabled)
    }

    @Test fun `palette offers the lock commands only when the device can check`() {
        val (state, _) = lock(true)
        assertEquals(PaletteCommands.all.size, PaletteCommands.forDevice(state).size)
        state.available = true
        assertEquals(listOf("app.lockOn"), PaletteCommands.forDevice(state).drop(PaletteCommands.all.size).map { it.id })
        state.turn(true)
        assertEquals(listOf("app.lock", "app.lockOff"), PaletteCommands.forDevice(state).drop(PaletteCommands.all.size).map { it.id })
    }
}
