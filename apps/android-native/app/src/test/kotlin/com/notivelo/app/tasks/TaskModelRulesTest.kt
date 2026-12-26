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

    /** Tab on the list: under the nearest row above that is a task of its own, never a row's unlisted (finished) parent. */
    @Test
    fun tabGoesUnderTheNearestListedTaskAbove() {
        val tasks = listOf(
            TaskFixtures.task("a"), TaskFixtures.task("gone", done = true), sub("s", "gone", due = 0), TaskFixtures.task("b"), TaskFixtures.task("c"),
        )
        // "gone" is finished and not listed; its dated subtask "s" has a row of its own, right above "b".
        val rows = listOf("a", "s", "b", "c")
        assertEquals("a", TaskModelRules.parentAbove(rows, tasks, listOf("b")))
        assertEquals("a", TaskModelRules.parentAbove(rows, tasks, listOf("b", "c")))
        assertEquals("b", TaskModelRules.parentAbove(rows, tasks, listOf("c")))
        assertEquals("a", TaskModelRules.parentAbove(rows, tasks, listOf("s")))
        assertEquals(null, TaskModelRules.parentAbove(rows, tasks, listOf("a")))
        assertEquals(null, TaskModelRules.parentAbove(rows, tasks, listOf("nowhere")))
        assertEquals("Now a subtask of “Plan”", TaskModelRules.nowSubtasks(1, "Plan"))
        assertEquals("2 subtasks of “a task”", TaskModelRules.nowSubtasks(2, ""))
    }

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
        assertEquals("Pasted 2 copies", TaskModelRules.pasted(TaskPasteKind.DUPLICATED, 2, r))
        assertEquals("Pasted 1 copy", TaskModelRules.pasted(TaskPasteKind.DUPLICATED, 1, r))
        assertEquals("2 tasks taken off their pages", TaskModelRules.pasted(TaskPasteKind.DETACHED, 2, r))
        assertEquals("", TaskModelRules.pasted(TaskPasteKind.LINKED, 1, r))
        assertEquals("Pasted a new task (the originals aren’t in this account)", TaskModelRules.pasted(TaskPasteKind.RECREATED, 1, r))
        assertEquals("Pasted 3 new tasks (the originals aren’t in this account)", TaskModelRules.pasted(TaskPasteKind.RECREATED, 3, r))
        val queued = TaskChangeResult(emptyList(), listOf("Shared with Design"), true, TaskUndo.Nothing)
        assertEquals("Task moved · will sync when online · Shared with Design", TaskModelRules.pasted(TaskPasteKind.MOVED, 1, queued))
    }

    // ---- the select bar's More: Make subtask of…, Promote, Move to workspace (parity gap 34) ----

    private fun ws(id: String, role: String) = com.notivelo.core.Workspace(id = id, name = id.uppercase(), role = role, createdAt = "")

    private fun inWs(id: String, ws: String, parent: String? = null) = TaskFixtures.task(id).copy(workspaceId = ws, parentId = parent)

    @Test
    fun theMoreMenuActsOnTheTasksTheUserMayChange() {
        val tasks = listOf(inWs("a", "w"), inWs("v", "view"), TaskFixtures.task("l", locked = true))
        val spaces = listOf(ws("w", "member"), ws("view", "viewer"))
        assertEquals(listOf("a", "unknown"), TaskModelRules.changeable(listOf("a", "v", "l", "unknown"), tasks, spaces))
    }

    @Test
    fun makeSubtaskOfOffersOpenTopLevelTasksThatAreNotPicked() {
        val tasks = listOf(
            inWs("a", "w"), inWs("b", "w"), inWs("sub", "w", parent = "b"), TaskFixtures.task("done", done = true),
            TaskFixtures.task("locked", locked = true), inWs("v", "view"),
        )
        val spaces = listOf(ws("w", "owner"), ws("view", "viewer"))
        assertEquals(listOf("b"), TaskModelRules.parents(tasks, listOf("a"), spaces).map { it.id })
    }

    @Test
    fun makeSubtaskOfLeavesOutTheParentAndWhatIsAlreadyUnderIt() {
        val tasks = listOf(inWs("p", "w"), inWs("a", "w"), inWs("b", "w", parent = "p"), inWs("c", "w", parent = "q"))
        assertEquals(listOf("a", "c"), TaskModelRules.forParent(listOf("p", "a", "b", "c"), "p", tasks))
        assertEquals("Now a subtask of “Plan”", TaskModelRules.subtaskSaid(1, "Plan"))
        assertEquals("3 subtasks of “Plan”", TaskModelRules.subtaskSaid(3, "Plan"))
        assertEquals("Now a subtask of “a task”", TaskModelRules.subtaskSaid(1, ""))
    }

    @Test
    fun promoteIsOfferedWhenAPickedTaskIsASubtask() {
        val tasks = listOf(inWs("p", "w"), inWs("a", "w", parent = "p"), inWs("b", "w"))
        assertEquals(true, TaskModelRules.anySubtask(listOf("a", "b"), tasks))
        assertEquals(false, TaskModelRules.anySubtask(listOf("p", "b"), tasks))
    }

    @Test
    fun moveToWorkspaceListsTheWorkspacesTasksMayBeChangedInWhenThereIsMoreThanOne() {
        val a = ws("a", "owner"); val b = ws("b", "member"); val c = ws("c", "viewer")
        assertEquals(listOf("a", "b"), TaskModelRules.moveWorkspaces(listOf(a, b, c)).map { it.id })
        assertEquals(emptyList<String>(), TaskModelRules.moveWorkspaces(listOf(a, c)).map { it.id })
    }

    @Test
    fun aWorkspaceMoveTakesTopLevelPicksThatAreNotThereYet() {
        val tasks = listOf(inWs("a", "w1"), inWs("sub", "w1", parent = "a"), inWs("b", "w2"), inWs("c", "w1", parent = "elsewhere"))
        assertEquals(listOf("a", "c"), TaskModelRules.toWorkspace(listOf("a", "sub", "b", "c", "gone"), "w2", tasks))
        assertEquals("Moved 1 task to Beta", TaskModelRules.workspaceSaid(1, "Beta"))
        assertEquals("Moved 4 tasks to Beta", TaskModelRules.workspaceSaid(4, "Beta"))
    }
}
