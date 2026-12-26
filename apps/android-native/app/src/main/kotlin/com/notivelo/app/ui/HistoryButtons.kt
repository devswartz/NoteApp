package com.notivelo.app.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notivelo.app.R
import com.notivelo.app.data.AppState
import com.notivelo.app.data.ShellActions
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.pal

/**
 * Back and Forward (data/NavBack.kt), small: at the left of the tablet's ribbon and of its collapsed strip, and in the phone's
 * top bar after the menu button (the Apple app's `HistoryButtons`, same sizes). Off (0.4) with nowhere to go.
 */
@Composable
fun HistoryButtons(state: AppState, actions: ShellActions, width: Dp = 28.dp, height: Dp = 28.dp, icon: Dp = 16.dp) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        HistoryButton(Ic.arrowLeft, stringResource(R.string.history_back), "nav-back", state.canGoBack, width, height, icon) { actions.goHistory(true) }
        HistoryButton(Ic.arrowRight, stringResource(R.string.history_forward), "nav-forward", state.canGoForward, width, height, icon) { actions.goHistory(false) }
    }
}

@Composable
private fun HistoryButton(icon: Int, label: String, tag: String, enabled: Boolean, width: Dp, height: Dp, size: Dp, onClick: () -> Unit) {
    Box(
        Modifier
            .width(width)
            .height(height)
            .alpha(if (enabled) 1f else 0.4f)
            .clip(RoundedCornerShape(6.dp))
            // An off button still takes its tap: the collapsed strip under it opens the ribbon on a tap.
            .tappable { if (enabled) onClick() }
            .semantics {
                contentDescription = label
                if (!enabled) disabled()
            }
            .testTag(tag),
        contentAlignment = Alignment.Center,
    ) {
        LIcon(icon, size, pal().text2)
    }
}
