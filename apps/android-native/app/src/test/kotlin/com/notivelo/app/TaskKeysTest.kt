package com.notivelo.app

import com.notivelo.app.ui.tasks.TaskKeyAction
import com.notivelo.app.ui.tasks.TaskKeys
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class TaskKeysTest {
    @Test fun keysMapToActions() {
        assertEquals(TaskKeyAction.Move(1), TaskKeys.action("j", false))
        assertEquals(TaskKeyAction.Move(-1), TaskKeys.action("up", false))
        assertEquals(TaskKeyAction.Complete, TaskKeys.action("space", false))
        assertEquals(TaskKeyAction.Complete, TaskKeys.action("x", false))
        assertEquals(TaskKeyAction.Due, TaskKeys.action("d", false))
        assertEquals(TaskKeyAction.Assign, TaskKeys.action("a", false))
        assertEquals(TaskKeyAction.Rename, TaskKeys.action("f2", false))
        assertEquals(TaskKeyAction.Select, TaskKeys.action("s", false))
        assertEquals(TaskKeyAction.Open, TaskKeys.action("enter", false))
        assertEquals(TaskKeyAction.Priority(3), TaskKeys.action("3", false))
        assertEquals(TaskKeyAction.SelectAll, TaskKeys.action("a", true))
        assertNull(TaskKeys.action("5", false))
        assertNull(TaskKeys.action("x", true))
    }

    @Test fun moveClampsAndStartsAtTheEnds() {
        val ids = listOf("a", "b", "c")
        assertEquals("a", TaskKeys.move(ids, null, 1))
        assertEquals("c", TaskKeys.move(ids, null, -1))
        assertEquals("b", TaskKeys.move(ids, "a", 1))
        assertEquals("c", TaskKeys.move(ids, "c", 1))
        assertEquals("a", TaskKeys.move(ids, "a", -1))
        assertNull(TaskKeys.move(emptyList(), "a", 1))
    }
}
