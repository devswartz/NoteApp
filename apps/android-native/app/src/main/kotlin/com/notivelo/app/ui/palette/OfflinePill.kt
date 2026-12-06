package com.notivelo.app.ui.palette

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable

/**
 * The offline notice (`OfflineBanner`, the web's quiet pill: elevated, hairline border, a warm dot, 12 dp muted text) for an app that opened
 * from what is saved on this device ([AppState.offlineStart]), or that found the server unreachable in a session ([AppState.syncOffline]: changes
 * wait on the device). It keeps trying the server on its own; Retry tries now.
 */
@Composable
fun OfflinePill(state: AppState, actions: ShellActions, modifier: Modifier = Modifier) {
    // A session that lost the server shows the pill only after OfflineSync.PILL_AFTER_MS of staying offline (one failed sync is no notice).
    var longOffline by androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(false) }
    androidx.compose.runtime.LaunchedEffect(state.syncOffline) {
        if (!state.syncOffline) { longOffline = false; return@LaunchedEffect }
        kotlinx.coroutines.delay(com.notivelo.app.data.OfflineSync.PILL_AFTER_MS)
        longOffline = true
    }
    if (!com.notivelo.app.data.OfflineSync.pillVisible(state.offlineStart, state.syncOffline, longOffline)) return
    // An offline start says the app shows what is stored; a session that lost the server says changes wait (the web's notice, with the count).
    val text = if (state.offlineStart) "Offline. Showing what is saved on this device." else com.notivelo.app.data.OfflineSync.pillText(state.waiting)
    val p = pal()
    Row(
        modifier
            .shadow(4.dp, CircleShape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgElevated, CircleShape)
            .border(1.dp, p.border, CircleShape)
            .height(30.dp)
            .padding(start = 12.dp, end = 4.dp)
            .testTag("offline-pill"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        androidx.compose.foundation.layout.Box(Modifier.size(7.dp).background(p.warn, CircleShape))
        WText(text, 12f, p.textMuted, lineHeight = 1.2f, maxLines = 1)
        WText("Retry", 12f, p.accent, Modifier.tappable { actions.retryConnection() }.padding(horizontal = 8.dp, vertical = 6.dp).testTag("offline-retry"), weight = 600, lineHeight = 1.2f)
    }
}
