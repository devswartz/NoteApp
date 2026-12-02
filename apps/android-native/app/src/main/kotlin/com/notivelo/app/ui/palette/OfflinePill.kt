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
 * from what is saved on this device. It keeps trying the server on its own; Retry tries now. Shown only for that cold start: [AppState.offlineStart].
 */
@Composable
fun OfflinePill(state: AppState, actions: ShellActions, modifier: Modifier = Modifier) {
    if (!state.offlineStart) return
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
        WText("Offline. Showing what is saved on this device.", 12f, p.textMuted, lineHeight = 1.2f, maxLines = 1)
        WText("Retry", 12f, p.accent, Modifier.tappable { actions.retryConnection() }.padding(horizontal = 8.dp, vertical = 6.dp).testTag("offline-retry"), weight = 600, lineHeight = 1.2f)
    }
}
