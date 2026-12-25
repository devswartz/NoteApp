package com.notivelo.app.edit

import com.notivelo.core.ViewLine
import org.junit.Assert.assertEquals
import org.junit.Test

class HiddenLinesTest {
    private fun line(kind: String = "paragraph", task: String? = null, depth: Int = 0) = ViewLine(
        offset = 0u, len = 0u, pos = 0u, isText = kind != "taskRef", kind = kind, level = 0.toUByte(),
        containers = List(depth) { "taskRef" }, marker = null, checked = null, taskId = task, runs = emptyList(), atoms = emptyList(), attrsJson = null,
    )

    private fun task(id: String, depth: Int = 0) = line("taskRef", id, depth)

    private fun of(lines: List<ViewLine>, done: Map<String, Boolean>) = HiddenLines.of(lines) { done[it] }

    @Test fun aCompletedTaskGoesWithItsNotes() {
        val r = of(listOf(line(), task("a"), line(depth = 1), task("b", 1), line(depth = 2), task("c"), line()), mapOf("a" to true, "b" to true, "c" to false))
        assertEquals(listOf(false, true, true, true, true, false, false), r.hidden.toList())
        assertEquals(listOf("a"), r.tasks)
    }

    @Test fun anOpenTaskUnderItKeepsItShown() {
        val r = of(listOf(task("a"), task("b", 1), task("c", 2), task("d", 1)), mapOf("a" to true, "b" to true, "c" to false, "d" to true))
        assertEquals(listOf(false, false, false, true), r.hidden.toList())
        assertEquals(listOf("d"), r.tasks)
    }

    @Test fun anUnknownTaskIsNeitherHiddenNorKeepsOneShown() {
        val r = of(listOf(task("x"), task("a"), task("y", 1)), mapOf("a" to true))
        assertEquals(listOf(false, true, true), r.hidden.toList())
        assertEquals(listOf("a"), r.tasks)
    }

    @Test fun nothingIsHiddenWithoutCompletedTasks() {
        val r = of(listOf(line(), task("a"), line(depth = 1)), mapOf("a" to false))
        assertEquals(listOf(false, false, false), r.hidden.toList())
        assertEquals(emptyList<String>(), r.tasks)
    }
}
