package com.notivelo.app.ui.notifications

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.Ic
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import com.notivelo.app.ui.tappable
import kotlinx.coroutines.delay

/**
 * The return toast (the app's toast, as UpdateToast): "2 mentions · 14 changes in 3 notebooks" (or today's mention notice alone),
 * Open, "Don't show again" when it counts Catch up changes ([onNeverAgain]: the summary setting off), close; gone after
 * [MentionRules.SHOW_MS].
 */
@Composable
fun MentionToast(notice: MentionNotice?, onOpen: () -> Unit, onClose: () -> Unit, modifier: Modifier = Modifier, onNeverAgain: () -> Unit = {}) {
    if (notice == null) return
    val p = pal()
    LaunchedEffect(notice) {
        delay(MentionRules.SHOW_MS)
        onClose()
    }
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier
            .widthIn(max = 520.dp)
            .shadow(16.dp, shape, clip = false, ambientColor = p.shadowLg, spotColor = p.shadowLg)
            .background(p.bgInverse, shape)
            .padding(start = 16.dp, end = 6.dp, top = 4.dp, bottom = 4.dp)
            .testTag("mention-toast"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        WText(notice.text, 13.5f, p.textInverse, Modifier.weight(1f, fill = false), lineHeight = 1.3f, maxLines = 2)
        WText("Open", 13.5f, p.accentInverse, Modifier.tappable(onOpen).padding(horizontal = 8.dp, vertical = 10.dp).testTag("mention-open"), weight = 600, lineHeight = 1.3f)
        if (notice.hasCatchUp) {
            WText("Don’t show again", 13.5f, p.textInverse.copy(alpha = 0.75f), Modifier.tappable(onNeverAgain).padding(horizontal = 6.dp, vertical = 10.dp).testTag("return-never"), weight = 500, lineHeight = 1.3f)
        }
        Box(Modifier.size(36.dp).tappable(onClose).testTag("mention-close"), contentAlignment = Alignment.Center) {
            LIcon(Ic.x, 16.dp, p.textInverse)
        }
    }
}
