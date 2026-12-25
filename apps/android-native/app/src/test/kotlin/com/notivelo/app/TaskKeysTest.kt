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

    @Test fun shiftAndTheTrashAndMoveKeys() {
        assertEquals(TaskKeyAction.Extend(1), TaskKeys.action("down", false, true))
        assertEquals(TaskKeyAction.Extend(1), TaskKeys.action("j", false, true))
        assertEquals(TaskKeyAction.Extend(-1), TaskKeys.action("up", false, true))
        assertEquals(TaskKeyAction.Extend(-1), TaskKeys.action("k", false, true))
        assertEquals(TaskKeyAction.SelectGroup, TaskKeys.action("g", false, true))
        assertNull(TaskKeys.action("g", false, false))
        assertEquals(TaskKeyAction.Trash, TaskKeys.action("delete", false))
        assertEquals(TaskKeyAction.Trash, TaskKeys.action("backspace", false))
        assertEquals(TaskKeyAction.MoveToPage, TaskKeys.action("m", false))
        assertNull(TaskKeys.action("m", true))
        // Without Shift the arrows only move.
        assertEquals(TaskKeyAction.Move(1), TaskKeys.action("down", false, false))
    }

    @Test fun shiftArrowsPickTheRowAndTheNext() {
        val ids = listOf("a", "b", "c")
        assertEquals(setOf("a", "b") to "b", TaskKeys.extend(ids, emptySet(), "a", 1))
        assertEquals(setOf("a", "b", "c") to "c", TaskKeys.extend(ids, setOf("a", "b"), "b", 1))
        // At the end the focus stays; the row is still picked.
        assertEquals(setOf("c") to "c", TaskKeys.extend(ids, emptySet(), "c", 1))
        assertEquals(setOf("a", "b") to "a", TaskKeys.extend(ids, emptySet(), "b", -1))
    }

    @Test fun shiftGPicksTheGroupOrLetsItGo() {
        assertEquals(setOf("x", "a", "b"), TaskKeys.toggleMany(setOf("x", "a"), listOf("a", "b")))
        assertEquals(setOf("x"), TaskKeys.toggleMany(setOf("x", "a", "b"), listOf("a", "b")))
        assertEquals(setOf("x"), TaskKeys.toggleMany(setOf("x"), emptyList()))
    }

    @Test fun deleteAndMoveActOnThePicksElseTheFocusedRow() {
        val ids = listOf("a", "b", "c")
        assertEquals(listOf("a", "c"), TaskKeys.targets(ids, setOf("c", "a", "gone"), "b"))
        assertEquals(listOf("b"), TaskKeys.targets(ids, emptySet(), "b"))
        assertEquals(emptyList<String>(), TaskKeys.targets(ids, emptySet(), null))
        assertEquals(emptyList<String>(), TaskKeys.targets(ids, emptySet(), "gone"))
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
