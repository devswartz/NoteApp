package com.notivelo.app.ui.palette

import android.view.KeyEvent
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberUpdatedState
import com.notivelo.app.data.AppState
import com.notivelo.app.data.Phase
import com.notivelo.app.data.ShellActions

/** What a hardware chord asks of the shell. */
enum class ShellKey { Palette, Shortcuts, ToggleSidebar, ToggleRibbon, NextRegion, PreviousRegion }

/**
 * The shell's hardware-keyboard shortcuts (tablets, phones with a keyboard, ChromeOS), the web's global ones: Ctrl+K opens the palette (Ctrl+F too),
 * Ctrl+/ (Ctrl+?) the shortcuts overlay, Ctrl+\ hides the sidebar, Ctrl+F1 collapses the ribbon, F6 and Shift+F6 cycle the regions. Meta counts as Ctrl.
 * Bare letters (`?`, `g t`, `q`) are not taken: a soft keyboard types them into whatever field has focus.
 */
object ShellKeys {
    /** [editing]: a box is being edited, where Ctrl+K belongs to the link editor (the web's editor answers before the global keys). */
    fun resolve(keyCode: Int, ctrl: Boolean, shift: Boolean, alt: Boolean, editing: Boolean): ShellKey? {
        if (keyCode == KeyEvent.KEYCODE_F6 && !ctrl && !alt) return if (shift) ShellKey.PreviousRegion else ShellKey.NextRegion
        if (!ctrl || alt) return null
        return when (keyCode) {
            KeyEvent.KEYCODE_F1 -> if (shift) null else ShellKey.ToggleRibbon
            KeyEvent.KEYCODE_K -> if (editing || shift) null else ShellKey.Palette
            KeyEvent.KEYCODE_F -> if (shift) null else ShellKey.Palette
            KeyEvent.KEYCODE_SLASH -> ShellKey.Shortcuts
            KeyEvent.KEYCODE_BACKSLASH -> if (shift) null else ShellKey.ToggleSidebar
            else -> null
        }
    }
}

/** The activity hands every key to [handler] first (Compose's own key modifiers never see a key a native text view has focus for). */
object ShellKeyDispatcher {
    @Volatile var handler: ((KeyEvent) -> Boolean)? = null

    fun handle(event: KeyEvent): Boolean = handler?.invoke(event) ?: false
}

/** Region cycling for F6: moves to the next region that takes focus; [focusRegion] reports whether one did. */
object Regions {
    fun order(count: Int, from: Int, delta: Int): List<Int> =
        if (count <= 0) emptyList() else (1..count).map { ((from + delta * it) % count + count) % count }
}

/** What the shell can focus for F6: set by the tablet shell (ribbon, rail, sidebar, content), empty on phones. */
class RegionFocus {
    var count: Int = 0
    var current: Int = -1
    var focus: (Int) -> Boolean = { false }

    fun cycle(delta: Int) {
        for (i in Regions.order(count, current, delta)) {
            if (focus(i)) { current = i; return }
        }
    }
}

/** Installs the chords for a signed-in shell; Root calls it once. */
@Composable
fun ShellKeyHost(state: AppState, actions: ShellActions, ui: ShellUi) {
    val latest = rememberUpdatedState(state)
    DisposableEffect(ui, actions) {
        ShellKeyDispatcher.handler = handler@{ e ->
            val s = latest.value
            if (s.phase != Phase.SignedIn || e.action != KeyEvent.ACTION_DOWN) return@handler false
            val key = ShellKeys.resolve(e.keyCode, e.isCtrlPressed || e.isMetaPressed, e.isShiftPressed, e.isAltPressed, s.page?.editing != null) ?: return@handler false
            when (key) {
                ShellKey.Palette -> if (s.search != null) actions.closeSearch() else actions.openSearch()
                ShellKey.Shortcuts -> ui.shortcutsOpen = !ui.shortcutsOpen
                ShellKey.ToggleSidebar -> ui.toggleSidebar()
                ShellKey.ToggleRibbon -> ui.setRibbonCollapsed(!ui.ribbonCollapsed)
                ShellKey.NextRegion -> ui.regions.cycle(1)
                ShellKey.PreviousRegion -> ui.regions.cycle(-1)
            }
            true
        }
        onDispose { ShellKeyDispatcher.handler = null }
    }
}
