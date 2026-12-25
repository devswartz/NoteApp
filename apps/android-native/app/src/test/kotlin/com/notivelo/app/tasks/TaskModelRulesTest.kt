package com.notivelo.app.tasks

import com.notivelo.app.data.TaskModelRules
import com.notivelo.app.data.TaskModelState
import com.notivelo.core.TaskChangeResult
import com.notivelo.core.TaskPasteKind
import com.notivelo.core.TaskUndo
import org.junit.Assert.assertEquals
import org.junit.Test

class TaskModelRulesTest {
    /** The delete toast (it carries Undo) says where the task went, as the web, Windows and Apple do (parity gap 10). */
    @Test
    fun theDeleteToastSaysTrash() {
        assertEquals("Task moved to Trash", TaskModelRules.trashed(1))
        assertEquals("3 tasks moved to Trash", TaskModelRules.trashed(3))
    }

    private fun sub(id: String, parent: String, due: Int? = null) = TaskFixtures.task(id, due = due).copy(parentId = parent)

    @Test
    fun undatedSubtasksFoldUnderAListedParent() {
        val parent = TaskFixtures.task("p", due = 0)
        val rows = listOf(parent, sub("a", "p"), sub("b", "p", due = 0), sub("c", "gone"))
        val shown = rows.map { it.id }.toSet()
        assertEquals(listOf("p", "b", "c"), TaskModelRules.visible(rows, shown).map { it.id })
        assertEquals(listOf("b", "a"), TaskModelRules.subtasksUnder(rows, "p").map { it.id })
    }

    @Test
    fun finishedSubtasksStayListedLast() {
        val rows = listOf(
            TaskFixtures.task("d", done = true).copy(parentId = "p"),
            sub("u", "p"),
            sub("late", "p", due = 3),
            sub("soon", "p", due = 1),
            TaskFixtures.task("x", locked = true).copy(parentId = "p"),
        )
        assertEquals(listOf("soon", "late", "u", "x", "d"), TaskModelRules.subtasksUnder(rows, "p").map { it.id })
    }

    @Test
    fun picksBelongToOnePage() {
        var s = TaskModelState()
        s = TaskModelRules.toggle(s, "t1", "page1")
        s = TaskModelRules.toggle(s, "t2", "page1")
        assertEquals(listOf("t1", "t2"), s.picks("page1"))
        s = TaskModelRules.toggle(s, "t1", "page1")
        assertEquals(listOf("t2"), s.picks("page1"))
        s = TaskModelRules.toggle(s, "t9", "page2")
        assertEquals(emptyList<String>(), s.picks("page1"))
        assertEquals(listOf("t9"), s.picks("page2"))
    }

    @Test
    fun pasteToastsSayWhatHappened() {
        val r = TaskChangeResult(emptyList(), emptyList(), false, TaskUndo.Nothing)
        assertEquals("Task moved", TaskModelRules.pasted(TaskPasteKind.MOVED, 1, r))
        assertEquals("2 tasks copied", TaskModelRules.pasted(TaskPasteKind.DUPLICATED, 2, r))
        assertEquals("2 tasks taken off their pages", TaskModelRules.pasted(TaskPasteKind.DETACHED, 2, r))
        assertEquals("", TaskModelRules.pasted(TaskPasteKind.LINKED, 1, r))
        assertEquals("Pasted a new task (the originals aren’t in this account)", TaskModelRules.pasted(TaskPasteKind.RECREATED, 1, r))
        assertEquals("Pasted 3 new tasks (the originals aren’t in this account)", TaskModelRules.pasted(TaskPasteKind.RECREATED, 3, r))
        val queued = TaskChangeResult(emptyList(), listOf("Shared with Design"), true, TaskUndo.Nothing)
        assertEquals("Task moved · will sync when online · Shared with Design", TaskModelRules.pasted(TaskPasteKind.MOVED, 1, queued))
    }
}
