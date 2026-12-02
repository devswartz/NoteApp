package com.notivelo.app.ui.tablet

import android.content.Context
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.focusable
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.runtime.mutableStateOf
import com.notivelo.app.look.pal

/** The sidebar's width as the web's `PanelResizer`: 217 by default, 180 to 420, Left and Right on the focused edge move it by 16. */
object SidebarWidth {
    const val DEFAULT = 217f
    const val MIN = 180f
    const val MAX = 420f
    const val KEY_STEP = 16f

    fun clamp(dp: Float): Float = dp.coerceIn(MIN, MAX)

    /** A width read back from storage: anything outside 180..420 (or not a number) is the default. */
    fun restore(stored: Float): Float = if (stored.isNaN() || stored < MIN || stored > MAX) DEFAULT else stored
}

/** The current sidebar width (the panels and the page area's width sum read it). */
val LocalSidebarWidth = compositionLocalOf { SidebarWidth.DEFAULT.dp }

/** The width kept per device (`shell` preferences). */
internal class SidebarWidthStore(private val context: Context) {
    private val prefs: android.content.SharedPreferences? by lazy { try { context.getSharedPreferences("shell", Context.MODE_PRIVATE) } catch (e: Throwable) { null } }
    fun read(): Float = try { SidebarWidth.restore(prefs?.getFloat("sidebarWidth", SidebarWidth.DEFAULT) ?: SidebarWidth.DEFAULT) } catch (e: Throwable) { SidebarWidth.DEFAULT }
    fun write(w: Float) { try { prefs?.edit()?.putFloat("sidebarWidth", w)?.apply() } catch (e: Throwable) { } }
}

/** The width state of a tablet shell: starts from the stored one; [set] clamps, [commit] stores. */
internal class SidebarWidthState(private val store: SidebarWidthStore?, initial: Float) {
    var value by mutableFloatStateOf(initial)
        private set

    fun set(w: Float) { value = SidebarWidth.clamp(w) }
    fun commit() { store?.write(value) }
    fun reset() { set(SidebarWidth.DEFAULT); commit() }
}

@Composable
internal fun rememberSidebarWidth(): SidebarWidthState {
    val context = LocalContext.current
    return remember {
        val store = SidebarWidthStore(context.applicationContext)
        SidebarWidthState(store, store.read())
    }
}

/**
 * The 8 dp strip on the sidebar's right edge: drag moves the width, a double tap resets it, Left and Right move it by 16 while it has focus.
 * Place it over the panel's edge (it draws nothing; the panel's own rule is the line).
 */
@Composable
internal fun SidebarResizer(state: SidebarWidthState, modifier: Modifier = Modifier) {
    val density = LocalDensity.current
    var focused by remember { mutableStateOf(false) }
    Box(
        modifier
            .width(8.dp)
            .fillMaxHeight()
            .testTag("sidebar-resizer")
            .pointerInput(Unit) { detectTapGestures(onDoubleTap = { state.reset() }) }
            .pointerInput(Unit) {
                detectHorizontalDragGestures(onDragEnd = { state.commit() }, onDragCancel = { state.commit() }) { change, delta ->
                    change.consume()
                    state.set(state.value + delta / density.density)
                }
            }
            .onKeyEvent { e ->
                if (e.type != KeyEventType.KeyDown) return@onKeyEvent false
                val step = when (e.key) { Key.DirectionLeft -> -SidebarWidth.KEY_STEP; Key.DirectionRight -> SidebarWidth.KEY_STEP; else -> return@onKeyEvent false }
                state.set(state.value + step); state.commit(); true
            }
            .focusable(),
    )
}
