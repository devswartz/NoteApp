package com.notivelo.app.ui.page

import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.notivelo.app.data.PagePerson
import com.notivelo.app.data.Reveal
import com.notivelo.app.look.Palette
import com.notivelo.app.look.WText
import com.notivelo.app.look.parseHex
import com.notivelo.app.ui.tappable

/** What the canvases need to follow someone: the spot to bring into view, whether following is on, and how to end it. */
class FollowCtx(val reveal: Reveal? = null, val following: Boolean = false, val stop: () -> Unit = {})

val LocalFollow = compositionLocalOf { FollowCtx() }

/**
 * Keeps a followed caret in view: when the spot of [LocalFollow]'s reveal is out of the visible part of [scroll] it scrolls there;
 * a scroll by the person (not this one) ends following. [spotY] is the box's top in scroll pixels, null when it is not known.
 */
@Composable
internal fun FollowScroll(scroll: ScrollState, visiblePx: Int, spotY: (String) -> Int?) {
    val ctx by rememberUpdatedState(LocalFollow.current)
    val spotNow by rememberUpdatedState(spotY)
    val margin = with(LocalDensity.current) { 80.dp.roundToPx() }
    var programmatic by remember { mutableStateOf(false) }
    val reveal = LocalFollow.current.reveal
    LaunchedEffect(reveal) {
        val r = reveal ?: return@LaunchedEffect
        val y = spotNow(r.boxId) ?: return@LaunchedEffect
        if (y < scroll.value || y > scroll.value + visiblePx - margin) {
            programmatic = true
            try {
                scroll.animateScrollTo((y - margin).coerceAtLeast(0))
            } finally {
                programmatic = false
            }
        }
    }
    LaunchedEffect(scroll) {
        snapshotFlow { scroll.isScrollInProgress }.collect { moving -> if (moving && !programmatic && ctx.following) ctx.stop() }
    }
}

/** "Following Ann · Stop" over the top of the page while the canvas follows someone (the web's follow banner). */
@Composable
fun FollowChip(person: PagePerson, onStop: () -> Unit, modifier: Modifier = Modifier) {
    val color = parseHex(person.color)
    Row(
        modifier.testTag("follow-chip").height(28.dp)
            .shadow(4.dp, CircleShape)
            .background(color, CircleShape)
            .padding(start = 12.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        WText("Following ${person.name}", 12.5f, Color.White, weight = 500, lineHeight = 1f)
        Row(
            Modifier.testTag("follow-stop").height(22.dp).background(Color.White.copy(alpha = 0.22f), CircleShape).tappable(onStop).padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) { WText("Stop", 12.5f, Color.White, weight = 600, lineHeight = 1f) }
    }
}

/** The Follow / Following button in a person's row of "On this page now". */
@Composable
fun FollowButton(following: Boolean, p: Palette, onClick: () -> Unit) {
    Row(
        Modifier.testTag("follow-button").height(24.dp)
            .background(if (following) p.accentSoft else Color.Transparent, RoundedCornerShape(6.dp))
            .tappable(onClick).padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) { WText(if (following) "Following" else "Follow", 12f, if (following) p.accent else p.text2, weight = 500, lineHeight = 1f) }
}
