package com.notivelo.app.tasks

import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.tasks.TaskFixtures.today
import com.notivelo.app.ui.tasks.TaskBlock
import com.notivelo.app.ui.tasks.TaskContext
import com.notivelo.app.ui.tasks.TaskPrint
import com.notivelo.core.TaskTag
import com.notivelo.core.WorkspaceMember
import org.junit.Assert.assertTrue
import org.junit.Test

class TaskPrintTest {
    private val ctx = TaskContext(
        "me", today, members = listOf(WorkspaceMember("me", "Dee", "d@x", "#000", "owner")), tags = listOf(TaskTag("x", "launch", "#000")),
    )

    @Test
    fun printsGroupsAndRowsAsText() {
        val blocks = listOf(
            TaskBlock("!overdue", "Overdue", true, null, false, listOf(task("a", -1, priority = 1, title = "Fix <it> & ship", tags = listOf("x")))),
            TaskBlock("empty", "Empty", false, null, true, emptyList()),
        )
        val html = TaskPrint.html("Today", blocks, ctx)
        assertTrue(html.contains("<h1>Today</h1>"))
        assertTrue(html.contains("Saturday 21 November 2026"))
        assertTrue(html.contains("<h2 class=\"overdue\">Overdue (1)</h2>"))
        assertTrue(html.contains("Fix &lt;it&gt; &amp; ship"))
        assertTrue(html.contains("Yesterday · P1 · Dee · #launch"))
        assertTrue(!html.contains("Empty"))
    }

    @Test
    fun saysSoWhenNothingIsOpen() {
        assertTrue(TaskPrint.html("All tasks", emptyList(), ctx).contains("No open tasks."))
    }
}
