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
class ShellUi(private val prefs: ShellPrefs? = null) {
    var shortcutsOpen by mutableStateOf(false)

    /** The ribbon collapsed to its strip (Ctrl+F1, the chevron); kept on this device. */
    var ribbonCollapsed by mutableStateOf(prefs?.ribbonCollapsed ?: false)
        private set

    fun collapseRibbon(collapsed: Boolean) {
        ribbonCollapsed = collapsed
        prefs?.ribbonCollapsed = collapsed
    }

    /** Subsection headers folded away in a section's page list ("subpages:<section>:<subsection>", as the web keys them); kept on this device. */
    var collapsedSubPages by mutableStateOf(prefs?.collapsedSubPages ?: emptySet())
        private set

    fun toggleSubPages(key: String) {
        collapsedSubPages = if (key in collapsedSubPages) collapsedSubPages - key else collapsedSubPages + key
        prefs?.collapsedSubPages = collapsedSubPages
    }

    /** Pages whose "Show completed tasks" is off (the note's Task menu): their completed task lines are hidden; kept on this device. */
    var hideDoneTasks by mutableStateOf(prefs?.hideDoneTasks ?: emptySet())
        private set

    fun setHideDone(page: String, hide: Boolean) {
        hideDoneTasks = if (hide) hideDoneTasks + page else hideDoneTasks - page
        prefs?.hideDoneTasks = hideDoneTasks
    }

    /**
     * The Tasks page's manual orders kept on this device (ui/tasks/ManualOrder.kt): the built-in views by "workspace:base", and saved
     * views you may not change by "view:id". Each has the order (task ids) and whether the view opens sorted Manual.
     */
    var manualOrders by mutableStateOf(com.notivelo.app.ui.tasks.DeviceOrders.decode(prefs?.manualOrders))
        private set

    fun setManualOrder(key: String, on: Boolean, order: List<String>) {
        manualOrders = manualOrders + (key to com.notivelo.app.ui.tasks.DeviceOrder(on, order.take(com.notivelo.app.ui.tasks.ManualOrder.MAX)))
        prefs?.manualOrders = com.notivelo.app.ui.tasks.DeviceOrders.encode(manualOrders)
    }

    /** The optional app lock (palette: Lock app, Turn on / off app lock). */
    val appLock = AppLockState(prefs)

    /** The activity, for the device check (set by Root; null in screenshot tests). */
    var activity: androidx.fragment.app.FragmentActivity? = null

    /** The regions F6 cycles (the tablet shell fills it in). */
    val regions = RegionFocus()

    /** Settings > Appearance > "Show pages in a separate panel" (wide tablets; on by default, as the web's `pagesPanel`); kept on this device. */
    var pagesPanel by mutableStateOf(prefs?.pagesPanel ?: true)
        private set

    fun changePagesPanel(on: Boolean) {
        pagesPanel = on
        prefs?.pagesPanel = on
    }

    /** The pages panel's sort: "manual", "title" or "updated" (the web's `pageSort`); kept on this device. */
    var pageSort by mutableStateOf(prefs?.pageSort ?: "manual")
        private set

    fun changePageSort(sort: String) {
        pageSort = sort
        prefs?.pageSort = sort
    }

    /** Section id → the page last open in it while the app runs (navState.ts `lastPage`): a tap on the section opens it again. */
    val lastPageInSection = HashMap<String, String>()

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

/** What the shell keeps on this device (the `shell` preferences, with the sidebar width). A context that has no preferences (a screenshot test) keeps nothing. */
class ShellPrefs(private val context: android.content.Context) {
    private val prefs: android.content.SharedPreferences? by lazy {
        try { context.applicationContext.getSharedPreferences("shell", android.content.Context.MODE_PRIVATE) } catch (e: Throwable) { null }
    }

    var ribbonCollapsed: Boolean
        get() = try { prefs?.getBoolean("ribbonCollapsed", false) ?: false } catch (e: Throwable) { false }
        set(v) { try { prefs?.edit()?.putBoolean("ribbonCollapsed", v)?.apply() } catch (e: Throwable) { } }

    var collapsedSubPages: Set<String>
        get() = try { prefs?.getStringSet("collapsedSubPages", null)?.toSet() ?: emptySet() } catch (e: Throwable) { emptySet() }
        set(v) { try { prefs?.edit()?.putStringSet("collapsedSubPages", v.toSet())?.apply() } catch (e: Throwable) { } }

    var hideDoneTasks: Set<String>
        get() = try { prefs?.getStringSet("hideDoneTasks", null)?.toSet() ?: emptySet() } catch (e: Throwable) { emptySet() }
        set(v) { try { prefs?.edit()?.putStringSet("hideDoneTasks", v.toSet())?.apply() } catch (e: Throwable) { } }

    var manualOrders: String?
        get() = try { prefs?.getString("manualOrders", null) } catch (e: Throwable) { null }
        set(v) { try { prefs?.edit()?.putString("manualOrders", v)?.apply() } catch (e: Throwable) { } }

    var appLock: Boolean
        get() = try { prefs?.getBoolean("appLock", false) ?: false } catch (e: Throwable) { false }
        set(v) { try { prefs?.edit()?.putBoolean("appLock", v)?.apply() } catch (e: Throwable) { } }

    var pagesPanel: Boolean
        get() = try { prefs?.getBoolean("pagesPanel", true) ?: true } catch (e: Throwable) { true }
        set(v) { try { prefs?.edit()?.putBoolean("pagesPanel", v)?.apply() } catch (e: Throwable) { } }

    var pageSort: String
        get() = try { prefs?.getString("pageSort", null) ?: "manual" } catch (e: Throwable) { "manual" }
        set(v) { try { prefs?.edit()?.putString("pageSort", v)?.apply() } catch (e: Throwable) { } }
}
