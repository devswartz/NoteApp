package com.notivelo.app.edit

import com.notivelo.core.Task
import org.junit.Assert.assertEquals
import org.junit.Test

class TaskLinesTest {
    private fun task(id: String, title: String) = Task(
        id = id, workspaceId = "w1", title = title, description = "", done = false, priority = 4.toUByte(),
        dueDate = null, dueTime = null, assigneeId = null, pageId = "p1", parentId = null, tagIds = emptyList(),
        checklistDone = null, checklistTotal = null, completedAt = null, createdAt = "", updatedAt = "", locked = false,
    )

    @Test fun theCircleTakesTheFirstThirtyDp() {
        assertEquals(TaskLines.Hit.Circle, TaskLines.hit(0f, 2f))
        assertEquals(TaskLines.Hit.Circle, TaskLines.hit(59f, 2f))
        assertEquals(TaskLines.Hit.Title, TaskLines.hit(60f, 2f))
        assertEquals(TaskLines.Hit.Title, TaskLines.hit(400f, 2f))
    }

    @Test fun typedTitleWinsUntilTheListCatchesUp() {
        assertEquals("Call Sam", TaskLines.title("Call Sam", task("t1", "Call")))
        assertEquals("Call", TaskLines.title(null, task("t1", "Call")))
        assertEquals("Call Sam", TaskLines.title("Call Sam", null))
        assertEquals("", TaskLines.title("", null))
        assertEquals("Task", TaskLines.title(null, null))
    }

    @Test fun settleDropsTitlesTheListAgreesWith() {
        val local = hashMapOf("t1" to "Call Sam", "t2" to "Buy milk", "t3" to "New")
        TaskLines.settle(local, mapOf("t1" to task("t1", "Call Sam"), "t2" to task("t2", "Buy")))
        assertEquals(mapOf("t2" to "Buy milk", "t3" to "New"), local)
    }

    @Test fun titleFieldCaretStartsWhereTappedElseAtTheEnd() {
        assertEquals(3, TaskLines.caret(3, "Buy milk"))
        assertEquals(0, TaskLines.caret(0, "Buy milk"))
        assertEquals(8, TaskLines.caret(-1, "Buy milk"))
        assertEquals(8, TaskLines.caret(40, "Buy milk"))
    }
}
