package com.notivelo.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.LocalPhone
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.core.PageMeta
import kotlinx.coroutines.delay

/** The toast's text for a workspace dropped from the device ([com.notivelo.app.data.AppState.removedWorkspaces]'s first), with the unsent changes discarded when any. */
@Composable
fun removedWorkspaceNotice(r: com.notivelo.app.data.RemovedWorkspace?): String? = when {
    r == null -> null
    r.droppedChanges > 0 -> androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.workspace_removedNoticeDropped, r.name, r.droppedChanges.toString())
    else -> androidx.compose.ui.res.stringResource(com.notivelo.app.R.string.workspace_removedNotice, r.name)
}

/**
 * A transient message at the bottom (the web's toast: `--bg-inverse`, radius 12, 13.5). Clears itself after 2.5 s. With [onUndo] it
 * has an Undo button and stays as long as the task toasts do (the web's toast with an action).
 */
@Composable
fun NotYetToast(message: String?, onDismiss: () -> Unit, modifier: Modifier = Modifier, onUndo: (() -> Unit)? = null) {
    if (message == null) return
    val p = pal()
    LaunchedEffect(message, onUndo != null) {
        delay(if (onUndo != null) com.notivelo.app.ui.tasks.UNDO_WINDOW_MS else 2500)
        onDismiss()
    }
    val shape = RoundedCornerShape(12.dp)
    if (onUndo != null) {
        Row(
            modifier
                .shadow(16.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
                .background(p.bgInverse, shape)
                .padding(start = 16.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Box(Modifier.weight(1f, fill = false).padding(vertical = 11.dp)) { WText(message, 13.5f, p.textInverse, lineHeight = 1.3f, maxLines = 2) }
            Box(Modifier.testTag("delete-undo").height(36.dp).tappable { onUndo() }.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                WText("Undo", 13.5f, p.accentInverse, weight = 600, lineHeight = 1f)
            }
        }
        return
    }
    Column(
        modifier
            .shadow(16.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgInverse, shape)
            .padding(start = 16.dp, end = 16.dp, top = 11.dp, bottom = 11.dp),
    ) {
        WText(message, 13.5f, p.textInverse, lineHeight = 1.3f, maxLines = 2)
    }
}
