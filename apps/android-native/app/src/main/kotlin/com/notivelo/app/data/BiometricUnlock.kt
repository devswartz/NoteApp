package com.notivelo.app.data

import java.util.UUID

/** The device's own check (fingerprint, face or the screen lock). The app uses [DeviceBiometrics]; tests pass a fake. */
interface BiometricCheck {
    val available: Boolean
    fun ask(reason: String, done: (ok: Boolean, message: String?) -> Unit)
}

/** The BiometricPrompt of the running activity, set by Root (it needs the activity); not available until then. */
object DeviceBiometrics : BiometricCheck {
    @Volatile var asker: ((String, (Boolean, String?) -> Unit) -> Unit)? = null
    @Volatile var isAvailable: Boolean = false
    override val available: Boolean get() = isAvailable && asker != null
    override fun ask(reason: String, done: (Boolean, String?) -> Unit) {
        val a = asker
        if (a == null) done(false, "Unavailable") else a(reason, done)
    }
}

/** What the device keeps to unlock locked notes without the password: the random install id, and the server's device id and secret (core.md, "Face ID / Touch ID"). */
data class UnlockKey(val installId: String, val deviceId: String, val secret: String) {
    fun encode(): String = listOf(installId, deviceId, secret).joinToString("\n")

    companion object {
        fun decode(text: String?): UnlockKey? {
            val p = text?.split('\n') ?: return null
            return if (p.size == 3 && p.all { it.isNotBlank() }) UnlockKey(p[0], p[1], p[2]) else null
        }
    }
}

/**
 * Fingerprint unlock of locked notes (Settings > Security, the lock screen). The secret the server hands out is kept in the encrypted session store and
 * only used after the device check says yes. Backend calls block: run them off the main thread; [check] answers on the main one.
 */
class BiometricUnlock(
    private val backend: Backend,
    private val store: SessionStore,
    val check: BiometricCheck,
    private val newInstallId: () -> String = { UUID.randomUUID().toString() },
) {
    /** The device can check, or it is on already (so it can be turned off). */
    val available: Boolean get() = check.available || enabled

    val enabled: Boolean get() = UnlockKey.decode(store.unlockDevice) != null

    /** Registers this device (needs this sign-in unlocked with the password) and keeps the secret. */
    fun register(label: String?) {
        val installId = UnlockKey.decode(store.unlockDevice)?.installId ?: newInstallId()
        val d = backend.registerUnlockDevice(installId, label)
        store.unlockDevice = UnlockKey(installId, d.id, d.secret).encode()
    }

    /** Unlocks with the kept secret. A secret the server no longer accepts is forgotten here and the error is passed on (ask for the password). */
    fun unlockWithDevice(): String {
        val k = UnlockKey.decode(store.unlockDevice) ?: throw BackendError.Other("Fingerprint unlock is not set up on this device.")
        try {
            return backend.unlockLockedNotesWithDevice(k.deviceId, k.secret, k.installId)
        } catch (e: BackendError.SignedOut) {
            throw e
        } catch (e: BackendError.Offline) {
            throw e
        } catch (e: BackendError) {
            if (e.message.orEmpty().contains("revoked", true)) store.unlockDevice = null
            throw e
        }
    }

    /** Turn it off: forget the device on the server (best effort) and here. */
    fun forget() {
        val k = UnlockKey.decode(store.unlockDevice)
        store.unlockDevice = null
        if (k != null) try { backend.removeUnlockDevice(k.deviceId) } catch (e: BackendError) { }
    }

    /** The password changed or was reset: the server dropped every device. */
    fun clearLocal() { store.unlockDevice = null }
}
