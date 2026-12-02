package com.notivelo.app.ui.palette

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import com.notivelo.app.data.ShellActions

/**
 * The shell's own state that is not part of [com.notivelo.app.data.AppState]: the shortcuts overlay, and a handle on the sidebar (the tablet's
 * panel, the phone's drawer) that Root keeps up to date. Palette commands and hardware shortcuts use it.
 */
class ShellUi {
    var shortcutsOpen by mutableStateOf(false)

    /** The regions F6 cycles (the tablet shell fills it in). */
    val regions = RegionFocus()

    /** Toggles the tablet sidebar or the phone drawer (set by Root). */
    var toggleSidebar: () -> Unit = {}

    /** Cycles Light, Dark, Hybrid, System (what Settings > Appearance offers); [ThemeCycle.next] has the order. */
    var theme: String = "hybrid"
    fun cycleTheme(actions: ShellActions) = actions.account.setTheme(ThemeCycle.next(theme))
}

/** Switch theme: the web's `cycleTheme` goes light, dark, hybrid, system, light. */
object ThemeCycle {
    private val order = listOf("light", "dark", "hybrid", "system")
    fun next(current: String): String = order[(order.indexOf(current) + 1) % order.size]
}

val LocalShellUi = staticCompositionLocalOf { ShellUi() }
