package com.notivelo.app

import com.notivelo.app.data.SearchGroup
import com.notivelo.app.data.SearchKind
import com.notivelo.app.data.SearchRow
import com.notivelo.app.data.ShellActions
import com.notivelo.app.data.TaskList
import com.notivelo.app.ui.palette.PaletteCommands
import com.notivelo.app.ui.palette.PaletteContext
import com.notivelo.app.ui.palette.PaletteModel
import com.notivelo.app.ui.palette.ShellUi
import com.notivelo.app.ui.palette.ThemeCycle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

private class Recorder : ShellActions {
    val calls = mutableListOf<String>()
    override fun goTasks() { calls += "tasks" }
    override fun selectTaskList(list: TaskList) { calls += "list:${list.name}" }
    override fun toggleTasksCalendar() { calls += "calendar" }
    override fun goNotes() { calls += "notes" }
    override fun newTask(dueDate: String?) { calls += "newTask" }
    override fun openSettings() { calls += "settings" }
}

/** The command palette's commands and list model (the web's CommandPalette + shell/commands.tsx). */
class PaletteTest {
    @Test fun `filter needs every word and looks at title group and keywords`() {
        assertEquals(PaletteCommands.all.size, PaletteCommands.filter("  ").size)
        assertEquals(listOf("app.theme"), PaletteCommands.filter("dark mode").map { it.id })
        assertEquals(listOf("nav.settings", "nav.workspaceSettings"), PaletteCommands.filter("settings").map { it.id })
        assertEquals(listOf("nav.workspaceSettings"), PaletteCommands.filter("go invite").map { it.id })
        assertTrue(PaletteCommands.filter("zzz").isEmpty())
    }

    @Test fun `navigation commands call the shell`() {
        val rec = Recorder()
        val ctx = PaletteContext(rec, ShellUi())
        fun run(id: String) = PaletteCommands.all.first { it.id == id }.run(ctx)
        run("nav.today"); run("nav.team"); run("nav.calendar"); run("nav.notes"); run("tasks.new"); run("nav.settings")
        assertEquals(listOf("tasks", "list:Today", "tasks", "list:Team", "calendar", "notes", "newTask", "settings"), rec.calls)
    }

    @Test fun `shortcuts and sidebar commands use the shell ui`() {
        val ui = ShellUi()
        var toggled = 0
        ui.toggleSidebar = { toggled++ }
        val ctx = PaletteContext(Recorder(), ui)
        PaletteCommands.all.first { it.id == "app.shortcuts" }.run(ctx)
        PaletteCommands.all.first { it.id == "app.sidebar" }.run(ctx)
        assertTrue(ui.shortcutsOpen)
        assertEquals(1, toggled)
    }

    @Test fun `theme cycles light dark hybrid system`() {
        assertEquals("dark", ThemeCycle.next("light"))
        assertEquals("hybrid", ThemeCycle.next("dark"))
        assertEquals("system", ThemeCycle.next("hybrid"))
        assertEquals("light", ThemeCycle.next("system"))
    }

    private fun page(id: String) = SearchRow(SearchKind.Page, id, id)

    @Test fun `actions come after the results and before Create task`() {
        val found = listOf(SearchGroup("Pages", listOf(page("a"))), SearchGroup("", listOf(SearchRow(SearchKind.Create, "create", "go"))))
        val sections = PaletteModel.sections(found, "go")
        assertEquals(listOf("Pages", "Actions", ""), sections.map { it.title })
        assertTrue(sections[1].items.all { it.command != null })
    }

    @Test fun `empty query lists recent pages then all actions and a miss drops the actions`() {
        val recent = listOf(SearchGroup("Recent pages", listOf(page("a"))))
        val sections = PaletteModel.sections(recent, "")
        assertEquals(listOf("Recent pages", "Actions"), sections.map { it.title })
        assertEquals(PaletteCommands.all.size, sections[1].items.size)
        assertEquals(listOf("Recent pages"), PaletteModel.sections(recent, "zzz").map { it.title })
    }

    @Test fun `ctrl enter completes only a task line`() {
        val task = com.notivelo.app.ui.palette.PaletteItem(com.notivelo.app.data.SearchRow(com.notivelo.app.data.SearchKind.Task, "t1", "Call"), null)
        val page = com.notivelo.app.ui.palette.PaletteItem(com.notivelo.app.data.SearchRow(com.notivelo.app.data.SearchKind.Page, "p1", "Plan"), null)
        val create = com.notivelo.app.ui.palette.PaletteItem(com.notivelo.app.data.SearchRow(com.notivelo.app.data.SearchKind.Create, "create", "x"), null)
        assertEquals("t1", PaletteModel.altTask(task))
        assertEquals(null, PaletteModel.altTask(page))
        assertEquals(null, PaletteModel.altTask(create))
        assertEquals(null, PaletteModel.altTask(PaletteModel.sections(emptyList(), "").firstOrNull()?.items?.firstOrNull()))
        assertEquals(null, PaletteModel.altTask(null))
    }

    @Test fun `highlight wraps at both ends`() {
        assertEquals(1, PaletteModel.move(0, 1, 3))
        assertEquals(0, PaletteModel.move(2, 1, 3))
        assertEquals(2, PaletteModel.move(0, -1, 3))
        assertEquals(0, PaletteModel.move(0, 1, 0))
    }
}
