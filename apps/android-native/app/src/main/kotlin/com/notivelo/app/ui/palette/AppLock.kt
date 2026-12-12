package com.notivelo.app.ui.palette

import android.content.Context
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable

/** When the lock comes back: as the Apple app and the web's Capacitor shell, after more than a minute in the background (and at launch). */
object AppLockRules {
    const val RELOCK_AFTER_MS = 60_000L

    /** [leftAt]: when the app went to the background (null: it did not). */
    fun shouldLock(enabled: Boolean, leftAt: Long?, now: Long): Boolean = enabled && leftAt != null && now - leftAt > RELOCK_AFTER_MS
}

/**
 * The optional app lock (`AppLockSettings.tsx`, Apple's `AppLock`): when on, a cover asks for the device's own check (fingerprint, face or the
 * screen lock) at launch and after [AppLockRules.RELOCK_AFTER_MS] in the background. [asker] is the device check (the activity's BiometricPrompt);
 * tests pass a fake. Turning it on asks for one successful unlock first.
 */
class AppLockState(
    private val prefs: ShellPrefs?,
    var asker: (reason: String, done: (Boolean, String?) -> Unit) -> Unit = { _, done -> done(false, "Unavailable") },
) {
    /** The device can check (something is set up). Root sets it. */
    var available by mutableStateOf(false)
    var enabled by mutableStateOf(prefs?.appLock ?: false)
        private set
    var locked by mutableStateOf(enabled)
        private set
    var error by mutableStateOf<String?>(null)
        private set
    private var leftAt: Long? = null
    private var asking = false

    fun onStop(now: Long) { leftAt = now }

    fun onStart(now: Long) {
        if (AppLockRules.shouldLock(enabled, leftAt, now)) locked = true
        leftAt = null
    }

    /** Lock now (the palette's "Lock app"). */
    fun lockNow() { if (enabled) locked = true }

    /** Ask the device to unlock; the cover goes when it says yes. */
    fun unlock() {
        if (!locked || asking) return
        asking = true
        asker("Unlock Notivelo") { ok, message ->
            asking = false
            if (ok) { locked = false; error = null } else error = message
        }
    }

    /** Turn the lock on (after one successful check) or off. */
    fun turn(on: Boolean) {
        if (!on) { enabled = false; locked = false; prefs?.appLock = false; return }
        if (asking) return
        asking = true
        asker("Turn on the app lock") { ok, message ->
            asking = false
            if (ok) { enabled = true; prefs?.appLock = true; error = null } else error = message
        }
    }
}

/** The device check through the system's BiometricPrompt: biometrics, else the screen lock. */
object DeviceCheck {
    private const val AUTH = BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL

    fun available(context: Context): Boolean =
        try { BiometricManager.from(context).canAuthenticate(AUTH) == BiometricManager.BIOMETRIC_SUCCESS } catch (e: Throwable) { false }

    fun ask(activity: FragmentActivity, reason: String, done: (Boolean, String?) -> Unit) {
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = done(true, null)
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) = done(false, errString.toString())
        }
        val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback)
        val info = BiometricPrompt.PromptInfo.Builder().setTitle(reason).setAllowedAuthenticators(AUTH).build()
        try { prompt.authenticate(info) } catch (e: Throwable) { done(false, "Could not ask the device.") }
    }
}

/** The cover over everything while locked: the app's name, why, and Unlock. It asks at once when it appears. */
@Composable
fun AppLockCover(lock: AppLockState) {
    if (!lock.locked) return
    val p = pal()
    LaunchedEffect(Unit) { lock.unlock() }
    Box(Modifier.fillMaxSize().background(p.bg).tappable { }.testTag("app-lock-cover"), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            LIcon(Ic.lock, 28.dp, p.text2)
            WText("Notivelo is locked", 18f, p.text, weight = 650, lineHeight = 1.3f)
            WText(lock.error ?: "Unlock with your fingerprint, face or screen lock.", 14f, p.textMuted, Modifier.width(280.dp), lineHeight = 1.4f, maxLines = 3, align = TextAlign.Center)
            Box(Modifier.height(4.dp))
            Box(
                Modifier.background(p.accentSolid, RoundedCornerShape(8.dp)).tappable { lock.unlock() }.padding(horizontal = 20.dp, vertical = 10.dp).testTag("app-lock-unlock"),
            ) { WText("Unlock", 14f, Color.White, weight = 600, lineHeight = 1.2f) }
        }
    }
}
