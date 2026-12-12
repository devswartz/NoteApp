package com.notivelo.app.ui.tasks

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.LIcon
import com.notivelo.app.look.WText
import com.notivelo.app.look.pal
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

/** A swipe action: its words, icon, green (success) or the accent, and what it does. */
class SwipeAction(val label: String, val icon: Int, val success: Boolean, val run: () -> Unit)

/** Where a swipe lets go (pure, for the tests). */
object SwipeRules {
    /** Past this share of the row's width, letting go does the action. */
    const val THRESHOLD = 0.32f

    /** The row moves at most this share of its width. */
    const val MAXIMUM = 0.85f

    /** The offset for a drag of [dx] on a row [width] wide, with only the sides that have an action. */
    fun clamp(dx: Float, width: Float, hasRight: Boolean, hasLeft: Boolean): Float {
        var x = dx
        if (x > 0 && !hasRight) x = 0f
        if (x < 0 && !hasLeft) x = 0f
        return x.coerceIn(-width * MAXIMUM, width * MAXIMUM)
    }

    /** The action a release at [dx] does: right (swiped right), left, or none. */
    fun armed(dx: Float, width: Float): Int = when {
        dx > width * THRESHOLD -> 1
        dx < -width * THRESHOLD -> -1
        else -> 0
    }
}

/**
 * Swipe actions on a row (`SwipeRow.tsx`, the Apple app's `SwipeRow`): [right] is revealed by swiping right, [left] by swiping
 * left; past a third of the width, letting go slides the row out, does the action and springs back. A vertical drag is the
 * list's scroll. The actions are also reachable from the circle and the task sheet.
 */
@Composable
fun SwipeRow(right: SwipeAction?, left: SwipeAction?, disabled: Boolean, content: @Composable () -> Unit) {
    if (disabled || (right == null && left == null)) {
        content()
        return
    }
    val p = pal()
    val scope = rememberCoroutineScope()
    val dx = remember { Animatable(0f) }
    var width by remember { mutableIntStateOf(1) }
    val r by rememberUpdatedState(right)
    val l by rememberUpdatedState(left)
    val x = dx.value
    val action = if (x > 0) right else if (x < 0) left else null
    val armed = SwipeRules.armed(x, width.toFloat()) != 0
    Box(
        Modifier.clipToBounds().onSizeChanged { width = maxOf(it.width, 1) }.pointerInput(Unit) {
            detectHorizontalDragGestures(
                onDragEnd = {
                    val w = width.toFloat()
                    val side = SwipeRules.armed(dx.value, w)
                    val run = if (side > 0) r else if (side < 0) l else null
                    scope.launch {
                        if (run != null) {
                            dx.animateTo(if (side > 0) w else -w, tween(160))
                            run.run()
                        }
                        dx.animateTo(0f, tween(200))
                    }
                },
                onDragCancel = { scope.launch { dx.animateTo(0f, tween(200)) } },
            ) { change, amount ->
                change.consume()
                scope.launch { dx.snapTo(SwipeRules.clamp(dx.value + amount, width.toFloat(), r != null, l != null)) }
            }
        },
    ) {
        if (action != null) {
            val bg = (if (action.success) p.success else p.accentSolid).copy(alpha = if (armed) 1f else 0.8f)
            Row(
                Modifier.matchParentSize().background(bg).padding(horizontal = 18.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = if (x > 0) Arrangement.spacedBy(6.dp, Alignment.Start) else Arrangement.spacedBy(6.dp, Alignment.End),
            ) {
                LIcon(action.icon, 18.dp, Color.White)
                WText(action.label, 13f, Color.White, weight = 600, lineHeight = 1f)
            }
        }
        Box(Modifier.offset { IntOffset(x.roundToInt(), 0) }.background(if (abs(x) > 0f) p.bg else Color.Transparent)) { content() }
    }
}
