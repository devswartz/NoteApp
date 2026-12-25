package com.notivelo.app.ui.workspace

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.ui.settings.ButtonKind
import com.notivelo.app.ui.settings.SettingsButton
import com.notivelo.app.ui.settings.SettingsField
import com.notivelo.app.ui.tappable
import kotlinx.coroutines.delay
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * What a locked page shows until this sign-in is unlocked (`LockScreen`): the page's title, the password field, the tries left or
 * the pause. The page opens when [AppState.extras] says unlocked (the controller reads the server's status when this appears).
 */
@Composable
fun LockedPageGate(state: AppState, actions: ShellActions, title: String, p: Palette) {
    val g = state.extras.gate
    val st = g.status
    var password by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(Unit) { actions.extras.checkLockStatus() }
    // Fingerprint unlock is offered once when the screen appears, then by its button.
    var asked by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(g.biometric) { if (g.biometric && !asked) { asked = true; actions.extras.unlockWithBiometric() } }
    val blocked = LockText.blockedMessage(st?.blockedUntil, Instant.now(), ZoneId.systemDefault())
    val noPassword = st != null && !st.hasPassword
    val unlock = { if (!g.busy && blocked == null && password.isNotEmpty()) { actions.extras.unlockPages(password); password = "" } }
    Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
        Column(Modifier.widthIn(max = 340.dp).fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Box(Modifier.size(56.dp).background(p.accentSoft, CircleShape), contentAlignment = Alignment.Center) { LIcon(Ic.lock, 26.dp, p.accent) }
            WText(title.ifEmpty { "Untitled" }, 22f, p.text, weight = 700, lineHeight = 1.3f, tracking = -0.02f, align = TextAlign.Center, maxLines = 2)
            WText(
                if (noPassword) "You have not set a locked-notes password yet. Set one in Settings > Security." else LockText.INTRO,
                14f, p.textMuted, lineHeight = 1.5f, align = TextAlign.Center, maxLines = 4,
            )
            Column(Modifier.fillMaxWidth().padding(top = 6.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                SettingsField(
                    "Locked-notes password", password, { password = it }, secret = true, enabled = !noPassword && blocked == null && !g.busy,
                    error = g.error, ime = ImeAction.Go, onDone = unlock,
                )
                val note = blocked ?: st?.let { LockText.triesLeft(it.failures.toInt(), it.triesBeforeLockout.toInt()) }
                if (note != null) WText(note, 12.5f, if (blocked != null) p.danger else p.textMuted, lineHeight = 1.4f, maxLines = 3)
                SettingsButton(
                    if (g.busy) "Unlocking…" else "Unlock", unlock, Modifier.fillMaxWidth(), kind = ButtonKind.Primary,
                    enabled = !g.busy && !noPassword && blocked == null && password.isNotEmpty(),
                )
            }
                if (g.biometric) {
                    SettingsButton(
                        "Use fingerprint", actions.extras::unlockWithBiometric, Modifier.fillMaxWidth().testTag("lock-biometric"), icon = Ic.lock,
                        enabled = !g.busy && blocked == null,
                    )
                }
            // LockedNotes.tsx: what unlocking does, and the way to Settings > Security when the password is forgotten.
            WText(LockText.UNLOCK_NOTE, 12.5f, p.textMuted, Modifier.padding(top = 6.dp), lineHeight = 1.45f, align = TextAlign.Center, maxLines = 4)
            WText(
                "Forgot the password?", 12.5f, p.accent,
                Modifier.tappable {
                    actions.openSettings()
                    actions.openSettingsSection(com.notivelo.app.data.SettingsSection.Security)
                }.padding(vertical = 6.dp).testTag("lock-forgot"),
                weight = 500, lineHeight = 1.3f, align = TextAlign.Center,
            )
        }
    }
}

/**
 * While the locked pages are unlocked: the person's activity keeps them so (a keep-alive at most once a minute), and after the idle
 * time without any they lock again ([LockIdle], the web's rule). They also lock when the app goes to the background (the web's
 * `noteapp:background`). Draws nothing.
 */
@Composable
fun LockedPagesHost(state: AppState, actions: ShellActions) {
    val unlocked = state.extras.unlocked
    LaunchedEffect(unlocked) {
        if (unlocked) {
            LockIdle.note()   // unlocking is activity
            var lastKeepAlive = LockIdle.now()
            while (true) {
                delay(LockIdle.TICK_MS)
                val now = LockIdle.now()
                when (LockIdle.next(now, LockIdle.lastActivity, lastKeepAlive)) {
                    LockIdle.Step.Lock -> actions.extras.relock()
                    LockIdle.Step.KeepAlive -> { lastKeepAlive = now; actions.extras.lockKeepalive() }
                    LockIdle.Step.Wait -> {}
                }
            }
        }
    }
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val observer = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_STOP) actions.extras.relock()
        }
        lifecycle.addObserver(observer)
        onDispose { lifecycle.removeObserver(observer) }
    }
}

/** "Too many wrong tries. You can try again at 3:05 PM." while the pause lasts. */
fun LockText.blockedMessage(blockedUntil: String?, now: Instant, zone: ZoneId): String? {
    val until = try { blockedUntil?.let { Instant.parse(it) } } catch (e: Exception) { null } ?: return null
    if (!until.isAfter(now)) return null
    val time = DateTimeFormatter.ofPattern("h:mm a", Locale.getDefault()).withZone(zone).format(until)
    return "Too many wrong tries. You can try again at $time."
}
