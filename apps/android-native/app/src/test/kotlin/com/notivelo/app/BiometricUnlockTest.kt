package com.notivelo.app

import com.notivelo.app.data.Backend
import com.notivelo.app.data.BackendError
import com.notivelo.app.data.BiometricCheck
import com.notivelo.app.data.BiometricUnlock
import com.notivelo.app.data.MemorySessionStore
import com.notivelo.app.data.UnlockKey
import com.notivelo.core.NewUnlockDevice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** A device check that answers as told and remembers what it was asked. */
class FakeCheck(var answer: Boolean = true, override var available: Boolean = true, var message: String? = null) : BiometricCheck {
    val asked = mutableListOf<String>()
    override fun ask(reason: String, done: (Boolean, String?) -> Unit) { asked += reason; done(answer, message) }
}

private class DeviceBackend(val base: FakeBackend = FakeBackend()) : Backend by base {
    val log = mutableListOf<String>()
    var refuse = false

    override fun registerUnlockDevice(installId: String, label: String?): NewUnlockDevice {
        log += "register:$installId"
        return NewUnlockDevice(id = "dev1", secret = "s3cret", expiresAt = "2027-01-01T00:00:00Z")
    }

    override fun removeUnlockDevice(deviceId: String) { log += "remove:$deviceId" }

    override fun unlockLockedNotesWithDevice(deviceId: String, secret: String, installId: String): String {
        log += "unlock:$deviceId:$secret:$installId"
        if (refuse) throw BackendError.Other("device_revoked")
        return "2026-12-01T12:00:00Z"
    }
}

/** Fingerprint unlock of locked notes with a fake device check and backend. */
class BiometricUnlockTest {
    private val store = MemorySessionStore()
    private val backend = DeviceBackend()
    private val check = FakeCheck()
    private val unlock = BiometricUnlock(backend, store, check) { "install-0123456789abcdef" }

    @Test fun `the key round trips and rejects damaged text`() {
        val k = UnlockKey("i", "d", "s")
        assertEquals(k, UnlockKey.decode(k.encode()))
        assertNull(UnlockKey.decode(null))
        assertNull(UnlockKey.decode("a\nb"))
        assertNull(UnlockKey.decode("a\n\nc"))
    }

    @Test fun `registering keeps the secret and turns it on`() {
        assertFalse(unlock.enabled)
        unlock.register("Android")
        assertTrue(unlock.enabled)
        assertEquals(listOf("register:install-0123456789abcdef"), backend.log)
        assertEquals(UnlockKey("install-0123456789abcdef", "dev1", "s3cret"), UnlockKey.decode(store.unlockDevice))
    }

    @Test fun `unlocking sends the kept secret and install id`() {
        unlock.register(null)
        unlock.unlockWithDevice()
        assertEquals("unlock:dev1:s3cret:install-0123456789abcdef", backend.log.last())
    }

    @Test fun `a refused secret is forgotten and the error passed on`() {
        unlock.register(null)
        backend.refuse = true
        try { unlock.unlockWithDevice(); throw AssertionError("should refuse") } catch (e: BackendError) { assertEquals("device_revoked", e.message) }
        assertFalse(unlock.enabled)
    }

    @Test fun `turning it off forgets the device on the server and here`() {
        unlock.register(null)
        unlock.forget()
        assertFalse(unlock.enabled)
        assertEquals("remove:dev1", backend.log.last())
    }

    @Test fun `it is available when the device can check or it is on already`() {
        check.available = false
        assertFalse(unlock.available)
        store.unlockDevice = UnlockKey("i", "d", "s").encode()
        assertTrue(unlock.available)
    }
}
