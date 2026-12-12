package com.notivelo.app.tasks

import com.notivelo.app.tasks.TaskFixtures.task
import com.notivelo.app.ui.tasks.QuickExtras
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class QuickExtrasTest {
    @Test
    fun nothingSetChangesNothing() {
        assertNull(QuickExtras().changesFor(task("a")))
        // A tag the line already put on is not sent again.
        assertNull(QuickExtras(tagIds = listOf("x")).changesFor(task("a", tags = listOf("x"))))
    }

    @Test
    fun chipsBecomeChanges() {
        val c = QuickExtras(description = " Notes ", priority = 2, assignee = "sam", teamId = "staff", tagIds = listOf("y")).changesFor(task("a", tags = listOf("x")))!!
        assertEquals("Notes", c.description)
        assertEquals(2, c.priority!!.toInt())
        assertEquals("sam", c.assigneeId)
        assertEquals("staff", c.teamId)
        assertEquals(listOf("x", "y"), c.tagIds)
        val unassigned = QuickExtras(assignee = null).changesFor(task("a"))!!
        assertTrue(unassigned.clearAssignee)
        assertNull(unassigned.assigneeId)
    }
}
