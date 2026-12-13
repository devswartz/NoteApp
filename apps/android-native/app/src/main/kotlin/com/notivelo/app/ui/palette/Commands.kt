package com.notivelo.app.ui.palette

import com.notivelo.app.data.SettingsSection
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskList
import com.notivelo.app.look.Ic

/**
 * The shell's own handles for the commands that are not core or tree calls: the shortcuts overlay and the sidebar. [ShellUi] holds them
 * (Root fills it in); a look scene or test passes a plain one.
 */
class PaletteContext(val actions: ShellActions, val ui: ShellUi)

/** One palette command, as the web's `Command` in `shell/commands.tsx`: [keys] is the chord shown at the right (null shows the group). */
class PaletteCommand(
    val id: String,
    val title: String,
    val group: String,
    val keys: String?,
    val keywords: String,
    val icon: Int,
    val run: (PaletteContext) -> Unit,
) {
    /** What typing is matched against: title, group and keywords, lower case (the web's `match`). */
    val match: String = "$title $group $keywords".lowercase()
}

/** The commands the web palette lists under "Actions" (those with `run` and not `palette: false`), in the web's order. */
object PaletteCommands {
    private fun go(list: TaskList): (PaletteContext) -> Unit = { it.actions.goTasks(); it.actions.selectTaskList(list) }

    val all: List<PaletteCommand> = listOf(
        PaletteCommand("app.shortcuts", "Keyboard shortcuts", "General", "Ctrl+/", "", Ic.keyboard) { it.ui.shortcutsOpen = true },
        PaletteCommand("app.feedback", "Send feedback", "General", null, "bug idea suggestion report problem help contact", Ic.messageSquare) { it.actions.account.openFeedback() },
        PaletteCommand("app.sidebar", "Toggle sidebar", "General", "Ctrl+\\", "", Ic.panelLeftClose) { it.ui.toggleSidebar() },
        PaletteCommand("app.theme", "Switch theme (light / dark / hybrid / system)", "General", null, "dark mode appearance", Ic.contrast) { it.ui.cycleTheme(it.actions) },
        PaletteCommand("tasks.new", "New task", "Create", "Q", "add todo quick", Ic.plus) { it.actions.newTask() },
        PaletteCommand("nav.today", "Go to Today", "Navigation", "G T", "", Ic.sun, go(TaskList.Today)),
        PaletteCommand("nav.my", "Go to My Tasks", "Navigation", "G M", "", Ic.inbox, go(TaskList.My)),
        PaletteCommand("nav.upcoming", "Go to Upcoming", "Navigation", "G U", "", Ic.calendarRange, go(TaskList.Upcoming)),
        PaletteCommand("nav.team", "Go to Team", "Navigation", "G E", "", Ic.users, go(TaskList.Team)),
        PaletteCommand("nav.all", "Go to All tasks", "Navigation", "G A", "", Ic.listChecks, go(TaskList.All)),
        // Calendar lives inside Tasks: G C shows Tasks as a calendar, or back as a list.
        PaletteCommand("nav.calendar", "Show tasks as calendar or list", "Navigation", "G C", "calendar", Ic.calendarDays) {
            it.actions.toggleTasksCalendar()
        },
        PaletteCommand("nav.notes", "Go to Notes", "Navigation", "G N", "", Ic.bookOpen) { it.actions.goNotes() },
        PaletteCommand("nav.activity", "Go to Activity", "Navigation", "G V", "", Ic.activity) { it.actions.account.openWorkspaceSettings(SettingsSection.Activity) },
        PaletteCommand("nav.trash", "Go to Trash", "Navigation", "G R", "", Ic.trash) { it.actions.account.openWorkspaceSettings(SettingsSection.Trash) },
        PaletteCommand("nav.settings", "Go to Settings", "Navigation", "G S", "", Ic.settings) { it.actions.openSettings() },
        PaletteCommand("nav.workspaceSettings", "Go to Workspace settings", "Navigation", null, "members teams tags general invite", Ic.settings) {
            it.actions.account.openWorkspaceSettings(SettingsSection.General)
        },
    )

    /** The commands for this device: [all], plus the app lock's when the device can check (Lock app when it is on; Turn it on or off). */
    fun forDevice(lock: AppLockState): List<PaletteCommand> {
        if (!lock.available) return all
        val words = "biometric fingerprint face security"
        val lockCommands = if (lock.enabled) listOf(
            PaletteCommand("app.lock", "Lock app", "General", null, words, Ic.lock) { it.ui.appLock.lockNow() },
            PaletteCommand("app.lockOff", "Turn off app lock", "General", null, words, Ic.lock) { it.ui.appLock.turn(false) },
        ) else listOf(
            PaletteCommand("app.lockOn", "Turn on app lock", "General", null, words, Ic.lock) { it.ui.appLock.turn(true) },
        )
        return all + lockCommands
    }

    /** The commands a typed [query] keeps: every word of it must occur in the command's match text (`needle.split(/\s+/).every`). Empty: all. */
    fun filter(query: String, commands: List<PaletteCommand> = all): List<PaletteCommand> {
        val needle = query.trim().lowercase()
        if (needle.isEmpty()) return commands
        val words = needle.split(Regex("""\s+"""))
        return commands.filter { c -> words.all { it in c.match } }
    }
}
