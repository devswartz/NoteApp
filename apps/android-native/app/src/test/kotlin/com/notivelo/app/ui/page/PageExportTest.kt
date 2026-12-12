package com.notivelo.app.ui.page

import com.notivelo.core.Task
import com.notivelo.core.TaskLineInput
import org.junit.Assert.assertEquals
import org.junit.Test

class PageExportTest {
    @Test fun fileNamesAreSafe() {
        assertEquals("Q4 plan.md", PageExport.fileName("Q4 plan"))
        assertEquals("a b c.md", PageExport.fileName("a/b:c"))
        assertEquals("Untitled.md", PageExport.fileName("  "))
        assertEquals(83, PageExport.fileName("x".repeat(200)).length)
    }

    @Test fun tasksShowWithTitleDoneAndDue() {
        val t = Task(
            id = "t1", workspaceId = "w1", title = "Call Sam", description = "", done = true, priority = 4.toUByte(),
            dueDate = "2026-12-02", dueTime = null, assigneeId = null, pageId = "p1", parentId = null, tagIds = emptyList(),
            checklistDone = null, checklistTotal = null, completedAt = null, createdAt = "", updatedAt = "", locked = false,
        )
        assertEquals(mapOf("t1" to TaskLineInput.Shown("Call Sam", true, "2026-12-02")), PageExport.taskLines(listOf(t)))
    }
}
