package com.notivelo.app.ui.tablet

import android.content.Context
import androidx.compose.foundation.focusable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.hoverable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.PointerIcon
import androidx.compose.ui.input.pointer.pointerHoverIcon
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.unit.dp
import com.notivelo.app.look.pal

/**
 * A resizable side panel's width (the web's `sidebarState.ts` and `PanelResizer`): a default, a range, Left and Right on the focused edge
 * move it by [keyStep]; [prefKey] is where the device keeps it (`shell` preferences).
 */
open class PanelWidth(val default: Float, val min: Float, val max: Float, internal val prefKey: String) {
    val keyStep: Float get() = 16f

    fun clamp(dp: Float): Float = dp.coerceIn(min, max)

    /** A width read back from storage: anything outside the range (or not a number) is the default. */
    fun restore(stored: Float): Float = if (stored.isNaN() || stored < min || stored > max) default else stored
}

/** The sections / notebooks sidebar: 217 by default (the web's 216 plus its 1 px rule, as the look shots measure it), 180 to 420. */
object SidebarWidth : PanelWidth(217f, 180f, 420f, "sidebarWidth") {
    const val DEFAULT = 217f
    const val MIN = 180f
    const val MAX = 420f
    const val KEY_STEP = 16f
}

/** The Notes view's pages panel (the web's `PAGES_DEFAULT`, `PAGES_MIN`, `PAGES_MAX`): 200 by default, 160 to 380. */
object PagesWidth : PanelWidth(200f, 160f, 380f, "pagesWidth")

/** The current sidebar width (the panels and the page area's width sum read it). */
val LocalSidebarWidth = compositionLocalOf { SidebarWidth.DEFAULT.dp }

/** A panel width kept per device (`shell` preferences). */
internal class PanelWidthStore(private val context: Context, private val spec: PanelWidth) {
    private val prefs: android.content.SharedPreferences? by lazy { try { context.getSharedPreferences("shell", Context.MODE_PRIVATE) } catch (e: Throwable) { null } }
    fun read(): Float = try { spec.restore(prefs?.getFloat(spec.prefKey, spec.default) ?: spec.default) } catch (e: Throwable) { spec.default }
    fun write(w: Float) { try { prefs?.edit()?.putFloat(spec.prefKey, w)?.apply() } catch (e: Throwable) { } }
}

/** The width state of a resizable panel: starts from the stored one; [set] clamps, [commit] stores. */
internal class PanelWidthState(val spec: PanelWidth, private val store: PanelWidthStore?, initial: Float) {
    var value by mutableFloatStateOf(initial)
        private set

    fun set(w: Float) { value = spec.clamp(w) }
    fun commit() { store?.write(value) }
    fun reset() { set(spec.default); commit() }
}

@Composable
internal fun rememberPanelWidth(spec: PanelWidth): PanelWidthState {
    val context = LocalContext.current
    return remember(spec) {
        val store = PanelWidthStore(context.applicationContext, spec)
        PanelWidthState(spec, store, store.read())
    }
}

@Composable
internal fun rememberSidebarWidth(): PanelWidthState = rememberPanelWidth(SidebarWidth)

@Composable
internal fun rememberPagesWidth(): PanelWidthState = rememberPanelWidth(PagesWidth)

/**
 * The grabber on a panel's right edge (the web's `PanelResizer`): a 12 dp strip over the panel's edge (wide enough for a finger) that
 * draws nothing until it is hovered, dragged or focused, then a 2 dp accent line on the panel's border. A mouse gets the left-right
 * resize pointer. Dragging moves the width, a double tap resets it, Left and Right move it by 16 while it has focus. [label]: what
 * TalkBack reads ("Resize sidebar" / "Resize pages panel"); TalkBack can also set the width as a slider.
 */
@Composable
internal fun PanelResizer(state: PanelWidthState, label: String, tag: String, modifier: Modifier = Modifier) {
    val p = pal()
    val context = LocalContext.current
    val hoverSource = remember { MutableInteractionSource() }
    val hovered by hoverSource.collectIsHoveredAsState()
    var dragging by remember { mutableStateOf(false) }
    var focused by remember { mutableStateOf(false) }
    val icon = remember(context) {
        try {
            PointerIcon(android.view.PointerIcon.getSystemIcon(context, android.view.PointerIcon.TYPE_HORIZONTAL_DOUBLE_ARROW))
        } catch (e: Throwable) {
            PointerIcon.Default
        }
    }
    val spec = state.spec
    val current = state.value
    Box(
        modifier
            .width(12.dp)
            .fillMaxHeight()
            .testTag(tag)
            .semantics {
                contentDescription = label
                progressBarRangeInfo = ProgressBarRangeInfo(current, spec.min..spec.max)
                setProgress { v ->
                    state.set(v)
                    state.commit()
                    true
                }
            }
            .hoverable(hoverSource)
            .pointerHoverIcon(icon, overrideDescendants = true)
            .pointerInput(state) { detectTapGestures(onDoubleTap = { state.reset() }) }
            .pointerInput(state) {
                detectHorizontalDragGestures(
                    onDragStart = { dragging = true },
                    onDragEnd = { dragging = false; state.commit() },
                    onDragCancel = { dragging = false; state.commit() },
                ) { change, delta ->
                    change.consume()
                    state.set(state.value + delta.toDp().value)
                }
            }
            .onFocusChanged { focused = it.isFocused }
            .onKeyEvent { e ->
                if (e.type != KeyEventType.KeyDown) return@onKeyEvent false
                val step = when (e.key) { Key.DirectionLeft -> -spec.keyStep; Key.DirectionRight -> spec.keyStep; else -> return@onKeyEvent false }
                state.set(state.value + step); state.commit(); true
            }
            .focusable()
            .drawBehind {
                if (hovered || dragging || focused) {
                    val w = 2.dp.toPx()
                    drawRect(p.accent, Offset(size.width - w, 0f), Size(w, size.height))
                }
            },
    )
}
